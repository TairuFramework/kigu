import { readFileSync, realpathSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import { closeAfter } from './failures.mjs'
import { closeCompiler, scanJS } from './js-comments.mjs'

const RULE = 'exception'
const IGNORED = 'ignored-result'
const UNNEEDED = 'no longer needed, remove it'
const NO_REASON = 'add a reason after --'
const NO_NAME = 'name the rule'
const ALLOW_FORM = `write // kigu-allow ${IGNORED}: <reason>`
const MAY_HOLD = /-disable|kigu-allow/
const DIRECTIVE = /^(?:(?:oxlint|eslint)-disable(?:-next-line|-line)?|kigu-allow)/
const ALLOW = /^\/\/ kigu-allow ignored-result: \S/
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

function readDirective(text, { start, end }) {
  const value = text.slice(start, end).replaceAll('\u0085', ' ')
  const body = value.startsWith('//') ? value.slice(2) : value.slice(2, -2)
  const content = body.replace(/^[/*]*/, '').trim()
  const keyword = content.match(DIRECTIVE)?.[0]
  if (keyword === undefined) return

  const before = text.slice(text.lastIndexOf('\n', start - 1) + 1, start)
  const next = text.indexOf('\n', end)
  const after = text.slice(end, next < 0 ? text.length : next)
  return {
    value,
    keyword,
    rest: content.slice(keyword.length),
    line: lineAt(text, start),
    endLine: lineAt(text, end),
    alone: !before.trim() && !after.trim(),
  }
}

function readDirectives(path) {
  const text = readFileSync(path, 'utf8')
  if (!MAY_HOLD.test(text)) return []

  return scanJS(path, text)
    .comments.map((comment) => readDirective(text, comment))
    .filter(Boolean)
}

function oxlintProblem({ value, rest, line, endLine }, unusedLines) {
  const names = rest
    .split('--')[0]
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(lastName)
  if (names.length === 0) return NO_NAME

  const ours = names.find((name) => OUR_RULES.has(name))
  if (ours === undefined) return

  const accepted = value.match(ACCEPTED)
  if (!OUR_RULES.has(accepted?.[1])) {
    return `write // oxlint-disable-next-line typescript/${ours} -- <reason>`
  }
  if (!accepted.groups.reason) return NO_REASON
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

function checkFile({ directives, findings, unusedLines, removed, isChecked }) {
  const taken = linesOfDirectives(directives)
  const problems = []
  for (const directive of directives) {
    const { keyword, value, line, endLine } = directive
    if (keyword !== 'kigu-allow') {
      const message = oxlintProblem(directive, unusedLines)
      if (message) problems.push({ line, message })
    } else if (!ALLOW.test(value)) {
      problems.push({ line, message: ALLOW_FORM })
    } else {
      let target = endLine + 1
      while (taken.has(target)) target++
      const allowed = findings.filter(
        (finding) => finding.line === target && finding.rule === IGNORED && !removed.has(finding),
      )
      for (const finding of allowed) removed.add(finding)
      if (allowed.length === 0 && isChecked) problems.push({ line, message: UNNEEDED })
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

function judge({ root, files, checked = files, findings, unused }) {
  const known = new Set(checked)
  const realRoot = realpathSync(root)
  const removed = new Set()
  const added = []
  const paths = files.map((path) => ({
    path,
    file: relative(realRoot, path).split(sep).join('/'),
  }))
  for (const { path, file } of paths.sort((a, b) => a.file.localeCompare(b.file))) {
    const isChecked = known.has(path)
    const unusedHere = unused.filter((entry) => entry.file === file)
    const problems = checkFile({
      directives: readDirectives(path),
      findings: findings.filter((finding) => finding.file === file),
      unusedLines: isChecked ? unusedHere.map(({ line }) => line) : [],
      removed,
      isChecked,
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
  return closeAfter(() => judge(input), closeCompiler)
}
