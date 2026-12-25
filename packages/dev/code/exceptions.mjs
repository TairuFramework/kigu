import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

import { closeAfter, IncompleteError } from './failures.mjs'
import { relativePath } from './findings.mjs'
import { closeCompiler, scanJS } from './js-comments.mjs'

const RULE = 'exception'
const IGNORED = 'ignored-result'
const UNCHECKED = 'unchecked-input'
const ALLOWED = [IGNORED, UNCHECKED].join('|')
const UNNEEDED = 'no longer needed, remove it'
const NO_REASON = 'add a reason after --'
const NO_NAME = 'name the rule'
const ALLOW_FORM = `write // kigu-allow <${ALLOWED}>: <reason>`
const MAY_HOLD = /-disable|kigu-allow/
const DIRECTIVE = /^(?:(?:oxlint|eslint)-disable(?:-next-line|-line)?|kigu-allow)/
const ALLOW = new RegExp(`^// kigu-allow (?<rule>${ALLOWED}): (?<reason>.*)`)
const VISIBLE = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u
const END_OF_NAMES = /--|(?<!\S)-(?=\s)/
const LINE_BREAKS = [
  ['a carriage return without a line feed', /\r(?!\n)/],
  ['U+2028', /\u2028/],
  ['U+2029', /\u2029/],
]
const ACCEPTED =
  /^\/\/\s*oxlint-disable-next-line\s+typescript\/([\w-]+)(?:\s+--(?:\s+(?<reason>.*))?)?\s*$/

const CONFIG = JSON.parse(readFileSync(join(import.meta.dirname, '../oxlint.json'), 'utf8'))
const OUR_RULES = new Set(Object.keys(CONFIG.rules).map(lastName))

function lastName(rule) {
  return rule.split('/').at(-1)
}

function lineAt(text, offset) {
  return text.slice(0, offset).split('\n').length
}

function ruleNames(text) {
  return text
    .split(END_OF_NAMES, 1)[0]
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(lastName)
}

function readDirective(text, { start, end }) {
  const value = text.slice(start, end).replaceAll('\u0085', ' ')
  const body = value.startsWith('//') ? value.slice(2) : value.slice(2, -2)
  const content = body.replace(/^[/*]*/, '').trimStart()
  const keyword = content.match(DIRECTIVE)?.[0]
  if (keyword === undefined) return

  const before = text.slice(text.lastIndexOf('\n', start - 1) + 1, start)
  const next = text.indexOf('\n', end)
  const after = text.slice(end, next < 0 ? text.length : next)
  return {
    value,
    keyword,
    names: ruleNames(content.slice(keyword.length)),
    line: lineAt(text, start),
    endLine: lineAt(text, end),
    alone: !before.trim() && !after.trim(),
  }
}

function isOurs({ keyword, names }) {
  return keyword === 'kigu-allow' || names.length === 0 || names.some((name) => OUR_RULES.has(name))
}

function lineBreakProblems(text) {
  return LINE_BREAKS.flatMap(([name, pattern]) => {
    const offset = text.search(pattern)
    if (offset < 0) return []
    return [
      {
        line: lineAt(text, offset),
        message: `remove ${name} from this file, it shifts the line numbers`,
      },
    ]
  })
}

function readComments(path) {
  const text = readFileSync(path, 'utf8')
  if (!MAY_HOLD.test(text)) return { directives: [], broken: [] }

  const directives = scanJS(path, text)
    .comments.map((comment) => readDirective(text, comment))
    .filter(Boolean)
  return { directives, broken: directives.some(isOurs) ? lineBreakProblems(text) : [] }
}

function oxlintProblem({ value, names, line, endLine }, unusedLines) {
  if (names.length === 0) return NO_NAME

  const ours = names.find((name) => OUR_RULES.has(name))
  if (ours === undefined) return

  const accepted = value.match(ACCEPTED)
  if (!OUR_RULES.has(accepted?.[1])) {
    return `write // oxlint-disable-next-line typescript/${ours} -- <reason>`
  }
  if (!VISIBLE.test(accepted.groups.reason ?? '')) return NO_REASON
  if (unusedLines.some((unused) => unused >= line && unused <= endLine)) return UNNEEDED
}

function linesOfDirectives(directives) {
  const lines = new Set()
  for (const { alone, line, endLine } of directives) {
    if (!alone) continue
    for (let each = line; each <= endLine; each++) lines.add(each)
  }
  return lines
}

function checkFile({ directives, broken, findings, unusedLines, removed, isChecked, rules }) {
  if (broken.length > 0) return broken

  const taken = linesOfDirectives(directives)
  const problems = []
  for (const directive of directives) {
    const { keyword, value, line, endLine } = directive
    if (keyword !== 'kigu-allow') {
      const message = oxlintProblem(directive, unusedLines)
      if (message) problems.push({ line, message })
    } else {
      const { rule, reason = '' } = value.match(ALLOW)?.groups ?? {}
      if (!VISIBLE.test(reason)) {
        problems.push({ line, message: ALLOW_FORM })
        continue
      }
      let target = endLine + 1
      while (taken.has(target)) target++
      const allowed = findings.filter(
        (finding) => finding.line === target && finding.rule === rule && !removed.has(finding),
      )
      for (const finding of allowed) removed.add(finding)
      if (allowed.length === 0 && isChecked && rules.includes(rule)) {
        problems.push({ line, message: UNNEEDED })
      }
    }
  }

  const covered = (unused) =>
    directives.some(
      ({ keyword, line, endLine }) =>
        keyword !== 'kigu-allow' && unused >= line && unused <= endLine,
    )
  for (const line of new Set(unusedLines)) {
    if (!covered(line)) problems.push({ line, message: UNNEEDED })
  }
  return problems.sort((a, b) => a.line - b.line)
}

function judge({ root, files, checked = files, findings, unused, rules = [IGNORED] }) {
  const known = new Set(checked)
  const realRoot = realpathSync(root)
  const removed = new Set()
  const added = []
  const paths = files.map((path) => ({ path, file: relativePath(realRoot, path) }))
  for (const { path, file } of paths.sort((a, b) => a.file.localeCompare(b.file))) {
    const isChecked = known.has(path)
    const unusedHere = unused.filter((entry) => entry.file === file)
    const problems = checkFile({
      ...readComments(path),
      findings: findings.filter((finding) => finding.file === file),
      unusedLines: isChecked ? unusedHere.map(({ line }) => line) : [],
      removed,
      isChecked,
      rules,
    })
    for (const { line, message } of problems) added.push({ file, line, rule: RULE, message })
  }
  const given = new Set(paths.map(({ file }) => file))
  const others = unused.filter(({ file }) => !given.has(file))
  const places = new Map(others.map((entry) => [`${entry.file}:${entry.line}`, entry]))
  for (const { file, line } of places.values()) {
    added.push({ file, line, rule: RULE, message: UNNEEDED })
  }
  return [...findings.filter((finding) => !removed.has(finding)), ...added]
}

export function applyExceptions(input) {
  let judged
  try {
    closeAfter(() => {
      judged = judge(input)
    }, closeCompiler)
  } catch (cause) {
    if (!judged) throw cause
    throw new IncompleteError(judged, { cause })
  }
  return judged
}
