#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, join, matchesGlob, relative, resolve } from 'node:path'
import {
  createScanner,
  isJsxExpression,
  SyntaxKind as K,
  LanguageVariant,
  ScriptTarget,
} from 'typescript/ast'
import { API } from 'typescript/sync'

const JS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
const OTHER = new Set(['.rs', '.swift', '.kt', '.kts', '.java', '.css'])
const api = new API()
const JS_ALLOW =
  /biome-ignore(?:-all|-start|-end)?\b|@ts-(?:expect-error|ignore|nocheck|check)\b|^\/\/\/\s*<(?:reference|amd-module)\b|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|@jsx(?:ImportSource|Runtime|Frag)?\b|(?:istanbul|c8|v8)\s+ignore\b|@?vite-ignore\b|webpack[A-Z]\w*\s*:|eslint-disable[\w-]*|prettier-ignore\b|^\/\*\s*(?:GraphQL|graphql|gql|sql|SQL|html|css)\s*\*\/$|@(?:vitest|jest)-environment\b|@(?:license|preserve)\b|^\/\*!/
const RUST_DOC_ALLOW =
  /```|(?:^|\n)[\t ]*(?:\/\/[!/]|\*)?[\t ]*#[\t ]+(?:Safety|Panics|Errors)[\t ]*(?:#+[\t ]*)?(?:\*\/)?\r?$/m

function parseJS(path, text) {
  return api.createSourceFile(resolve(path), text).sourceFile
}

function countParseErrors(path, text) {
  const emittablePath = path.replace(/\.d(?:\.[^./]+)?(\.[cm]?ts)$/, '$1')
  const options = {
    fileName: resolve(emittablePath),
    compilerOptions: { target: ScriptTarget.ESNext },
    reportDiagnostics: true,
  }
  return api.transpileModule(text, options).diagnostics?.length ?? 0
}

function scanJS(path, text) {
  const source = parseJS(path, text)
  const specials = new Map()
  const containers = []
  function visit(node) {
    if (
      [
        K.RegularExpressionLiteral,
        K.TemplateMiddle,
        K.TemplateTail,
        K.JsxText,
        K.JsxTextAllWhiteSpaces,
      ].includes(node.kind)
    ) {
      specials.set(
        node.kind === K.JsxText || node.kind === K.JsxTextAllWhiteSpaces
          ? node.pos
          : node.getStart(source),
        node,
      )
    }
    if (isJsxExpression(node) && !node.expression)
      containers.push({ start: node.getStart(source), end: node.end })
    for (const child of node.getChildren(source)) visit(child)
  }
  visit(source)
  const scanner = createScanner(
    false,
    /\.[jt]sx$/.test(path) ? LanguageVariant.JSX : LanguageVariant.Standard,
    text,
  )
  const comments = []
  while (scanner.getTokenEnd() < text.length) {
    const before = scanner.getTokenEnd()
    const special = specials.get(before)
    if (special?.kind === K.JsxText || special?.kind === K.JsxTextAllWhiteSpaces) {
      scanner.resetTokenState(special.end)
      continue
    }
    let token = scanner.scan()
    const start = scanner.getTokenStart()
    const node = specials.get(start)
    if (node?.kind === K.RegularExpressionLiteral) token = scanner.reScanSlashToken()
    if (node?.kind === K.TemplateMiddle || node?.kind === K.TemplateTail)
      token = scanner.reScanTemplateToken(false)
    if (token === K.SingleLineCommentTrivia || token === K.MultiLineCommentTrivia) {
      comments.push({ start, end: scanner.getTokenEnd() })
    }
    if (scanner.getTokenEnd() <= before) throw new Error(`${path}: scanner made no progress`)
  }
  return { comments, containers }
}

function scanOther(extension, text) {
  const comments = []
  const rust = extension === '.rs'
  const nested = rust || ['.swift', '.kt', '.kts'].includes(extension)
  let i = 0
  while (i < text.length) {
    const start = i
    if (extension !== '.css' && text.startsWith('//', i)) {
      i = text.indexOf('\n', i)
      if (i < 0) i = text.length
      comments.push({ start, end: i })
    } else if (text.startsWith('/*', i)) {
      i += 2
      let depth = 1
      while (i < text.length && depth > 0) {
        if (nested && text.startsWith('/*', i)) {
          depth++
          i += 2
        } else if (text.startsWith('*/', i)) {
          depth--
          i += 2
        } else i++
      }
      if (depth) throw new Error('Unterminated block comment')
      comments.push({ start, end: i })
    } else if (rust && /^(?:br|cr|r)#+"|^(?:br|cr|r)"/.test(text.slice(i))) {
      const prefix = text.slice(i).match(/^(?:br|cr|r)(#*)"/)[0]
      const hashes = prefix.match(/#/g)?.length ?? 0
      const end = text.indexOf(`"${'#'.repeat(hashes)}`, i + prefix.length)
      if (end < 0) throw new Error('Unterminated raw string')
      i = end + 1 + hashes
    } else if (text[i] === '"' || text[i] === "'" || (extension === '.kt' && text[i] === '`')) {
      const quote = text[i]
      if (
        rust &&
        quote === "'" &&
        !/^'(?:[^'\\\r\n]|\\(?:u\{[\da-fA-F]+\}|x[\da-fA-F]{2}|[^\r\n]))'/u.test(text.slice(i))
      ) {
        i++
        continue
      }
      const delimiter = !rust && quote === '"' && text.startsWith('"""', i) ? '"""' : quote
      i += delimiter.length
      while (i < text.length) {
        if (text[i] === '\\' && !(delimiter === '"""' && ['.kt', '.kts'].includes(extension)))
          i += 2
        else if (text.startsWith(delimiter, i)) {
          i += delimiter.length
          break
        } else i++
      }
    } else i++
  }
  if (rust) {
    for (let index = 0; index < comments.length; index++) {
      const first = comments[index]
      const value = text.slice(first.start, first.end)
      const safety = /^\/\/\s*SAFETY:/.test(value)
      if (!safety && !/^\/\/[!/]/.test(value)) continue
      let last = index
      while (
        last + 1 < comments.length &&
        /^[\t \r]*\n[\t ]*$/.test(text.slice(comments[last].end, comments[last + 1].start)) &&
        (safety ? /^\/\/(?![!/])/ : /^\/\/[!/]/).test(
          text.slice(comments[last + 1].start, comments[last + 1].end),
        )
      )
        last++
      if (safety || RUST_DOC_ALLOW.test(text.slice(first.start, comments[last].end))) {
        for (let n = index; n <= last; n++) comments[n].rustAllowed = true
      }
      index = last
    }
  }
  return { comments, containers: [] }
}

function scan(path, text, extraAllow) {
  const extension = extname(path)
  const result = JS.has(extension) ? scanJS(path, text) : scanOther(extension, text)
  for (const comment of result.comments) {
    const value = text.slice(comment.start, comment.end)
    if (JS.has(extension) && value.startsWith('/**')) {
      const content = value
        .slice(3, -2)
        .replace(/^[\t ]*\*/gm, '')
        .trim()
      if (content === '@internal') {
        comment.allowed = true
        continue
      }
      if (/(?:^|\s)@internal\b/.test(content)) {
        comment.replacement = '/** @internal */'
        comment.allowed = false
        continue
      }
    }
    comment.allowed =
      extraAllow.some((regex) => regex.test(value)) ||
      (JS.has(extension)
        ? JS_ALLOW.test(value)
        : extension === '.rs'
          ? comment.rustAllowed ||
            /^\/\/\s*(?:SAFETY:|rustfmt::)/.test(value) ||
            (/^\/\*[*!]/.test(value) && RUST_DOC_ALLOW.test(value.slice(3)))
          : ['.swift', '.kt', '.kts'].includes(extension) &&
            /^\/\/\s*(?:swiftlint:|swift-format-ignore\b|ktlint-disable\b)/.test(value))
  }
  return result
}

function lineCount(text) {
  return (text.match(/\n/g)?.length ?? 0) + (text.length && !text.endsWith('\n') ? 1 : 0)
}

function needsSpace(left, right) {
  if (!left || !right || /\s/.test(left) || /\s/.test(right)) return false
  return (
    (/[\p{ID_Continue}$]/u.test(left) && /[\p{ID_Continue}$]/u.test(right)) ||
    /^(?:\+\+|--|\/[/*]|\*\/|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\*\*|<<|>>|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\.\d|\d\.)$/.test(
      left + right,
    )
  )
}

function stripped(text, result) {
  const removable = result.comments.filter((comment) => !comment.allowed)
  if (!removable.length) return text
  const containers = result.containers.filter((container) => {
    const inside = result.comments.filter(
      (comment) => comment.start >= container.start && comment.end <= container.end,
    )
    return (
      inside.length &&
      inside.every((comment) => !comment.allowed && !comment.replacement) &&
      /^\s*$/.test(
        inside.reduceRight(
          (value, comment) =>
            value.slice(0, comment.start - container.start - 1) +
            value.slice(comment.end - container.start - 1),
          text.slice(container.start + 1, container.end - 1),
        ),
      )
    )
  })
  const spans = [
    ...containers,
    ...removable.filter(
      (comment) =>
        !containers.some(
          (container) => comment.start >= container.start && comment.end <= container.end,
        ),
    ),
  ]
  const edits = spans
    .map(({ start, end, replacement }) => {
      const lineStart = text.lastIndexOf('\n', start - 1) + 1
      const next = text.indexOf('\n', end)
      const lineEnd = next < 0 ? text.length : next
      const before = text.slice(lineStart, start)
      const after = text.slice(end, lineEnd)
      if (replacement) {
        const indentation = before.match(/^[\t ]*/)[0]
        const newline = text.match(/\r?\n/)?.[0] ?? '\n'
        if (before.trim()) replacement = `${newline}${indentation}${replacement}`
        if (after.trim()) {
          end += after.match(/^[\t ]*/)[0].length
          replacement += `${newline}${indentation}`
        }
        return { start, end, replacement }
      }
      if (/^[\t \r]*$/.test(before) && /^[\t \r]*$/.test(after))
        return { start: lineStart, end: next < 0 ? lineEnd : lineEnd + 1, replacement: '' }
      if (/^[\t \r]*$/.test(after)) {
        while (start > lineStart && /[\t ]/.test(text[start - 1])) start--
      }
      const newline = /^[\t \r]*$/.test(after)
        ? ''
        : (text.slice(start, end).match(/\r?\n/)?.[0] ?? '')
      return {
        start,
        end,
        replacement: newline || (needsSpace(text[start - 1], text[end]) ? ' ' : ''),
      }
    })
    .sort((a, b) => a.start - b.start)
  const merged = []
  for (const edit of edits) {
    const previous = merged.at(-1)
    if (previous && edit.start < previous.end) previous.end = Math.max(previous.end, edit.end)
    else merged.push(edit)
  }
  const originalLines = text.split('\n')
  const output = []
  let cursor = 0
  let originalLine = 0
  let current = { text: '', origin: 0 }
  function append(value, startLine) {
    let line = startLine
    for (const char of value) {
      if (char === '\n') {
        output.push(current)
        line++
        current = { text: '', origin: line }
      } else {
        if (!current.text) current.origin = line
        current.text += char
      }
    }
  }
  for (const edit of merged) {
    const unchanged = text.slice(cursor, edit.start)
    append(unchanged, originalLine)
    originalLine += unchanged.split('\n').length - 1
    append(edit.replacement, originalLine)
    originalLine += text.slice(edit.start, edit.end).split('\n').length - 1
    cursor = edit.end
  }
  append(text.slice(cursor), originalLine)
  output.push(current)
  const kept = []
  for (let i = 0; i < output.length; ) {
    if (output[i].text.trim()) {
      kept.push(output[i++])
      continue
    }
    let end = i + 1
    while (end < output.length && !output[end].text.trim()) end++
    const run = output.slice(i, end)
    const previous = kept.at(-1)
    const next = output[end]
    const afterOpen =
      previous?.text.trimEnd().endsWith('{') && originalLines[previous.origin + 1]?.trim() !== ''
    const beforeClose =
      next?.text.trimStart().startsWith('}') && originalLines[next.origin - 1]?.trim() !== ''
    const existing = run.every(
      (line, n) =>
        originalLines[line.origin]?.trim() === '' && (!n || line.origin === run[n - 1].origin + 1),
    )
    if (previous && !afterOpen && !beforeClose) kept.push(...(existing ? run : run.slice(0, 1)))
    i = end
  }
  return kept.map((line) => line.text).join('\n')
}

function options(argv) {
  const command = argv.shift()
  if (!['count', 'list', 'check', 'baseline', 'strip'].includes(command))
    throw new Error(
      'Usage: kigu-check-comments <count|list|check|baseline|strip> [paths...] [--root dir] [--json|--dry-run|--init]',
    )
  const value = { command, root: process.cwd(), paths: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--root') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--'))
        throw new Error('--root requires a directory')
      value.root = resolve(argv[++i])
    } else if (arg === '--json' && ['count', 'list'].includes(command)) value.json = true
    else if (arg === '--dry-run' && command === 'strip') value.dryRun = true
    else if (arg === '--init' && command === 'baseline') value.init = true
    else if (arg.startsWith('-') || !['count', 'list', 'strip'].includes(command))
      throw new Error(`Unexpected argument: ${arg}`)
    else value.paths.push(arg)
  }
  value.paths = value.paths.map((path) => {
    const scoped = relative(value.root, resolve(value.root, path)).replaceAll('\\', '/')
    if (scoped === '..' || scoped.startsWith('../') || isAbsolute(scoped))
      throw new Error(`Path outside root: ${path}`)
    return scoped
  })
  return value
}

function main() {
  const args = options(process.argv.slice(2))
  const baselinePath = join(args.root, 'comments-baseline.json')
  const exists = existsSync(baselinePath)
  const config = exists ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {}
  for (const key of ['ignore', 'allow']) {
    if (
      config[key] !== undefined &&
      (!Array.isArray(config[key]) || config[key].some((item) => typeof item !== 'string'))
    )
      throw new Error(`${key} must be an array of strings`)
  }
  if (
    config.files !== undefined &&
    (!config.files ||
      Array.isArray(config.files) ||
      typeof config.files !== 'object' ||
      Object.values(config.files).some((n) => !Number.isInteger(n) || n < 0))
  )
    throw new Error('files must map paths to non-negative integer counts')
  const extraAllow = (config.allow ?? []).map((pattern) => new RegExp(pattern))
  const paths = [
    ...new Set(
      execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        cwd: args.root,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
        .split('\0')
        .filter(Boolean),
    ),
  ].sort()
  const files = {}
  const listed = []
  const pending = []
  for (const path of paths) {
    if (!JS.has(extname(path)) && !OTHER.has(extname(path))) continue
    if (
      /(?:^|\/)__generated__\//.test(path) ||
      /\.gen\./.test(path) ||
      /(?:^|\/)(?:lib|dist)\/.*\.d\.ts$/.test(path)
    )
      continue
    if ((config.ignore ?? []).some((pattern) => matchesGlob(path, pattern))) continue
    if (
      args.paths.length &&
      !args.paths.some((scope) => !scope || path === scope || path.startsWith(`${scope}/`))
    )
      continue
    const absolute = join(args.root, path)
    if (!existsSync(absolute) || !lstatSync(absolute).isFile()) continue
    const text = readFileSync(absolute, 'utf8')
    const result = scan(path, text, extraAllow)
    if (args.command === 'list') {
      const source = parseJS(path, text)
      for (const comment of result.comments) {
        if (comment.allowed) continue
        listed.push({
          file: path,
          line: source.getLineAndCharacterOfPosition(comment.start).line + 1,
          endLine: source.getLineAndCharacterOfPosition(comment.end - 1).line + 1,
          text: text.slice(comment.start, comment.end),
        })
      }
      continue
    }
    const comments = result.comments.filter((comment) => !comment.allowed).length
    if (!comments) continue
    const output = stripped(text, result)
    files[path] = { comments, lines: Math.max(0, lineCount(text) - lineCount(output)) }
    if (args.command === 'strip') {
      const rescanned = scan(path, output, extraAllow)
      if (JS.has(extname(path))) {
        const errorsBefore = countParseErrors(path, text)
        const errorsAfter = countParseErrors(path, output)
        if (errorsAfter > errorsBefore)
          throw new Error(
            `${path}: stripping increases TypeScript parse diagnostics (${errorsBefore} to ${errorsAfter}); file unchanged`,
          )
      }
      if (rescanned.comments.some((comment) => !comment.allowed))
        throw new Error(`${path}: comments remain after stripping; file unchanged`)
      pending.push({ absolute, output })
    }
  }
  if (args.command === 'list') {
    if (args.json) console.log(JSON.stringify({ comments: listed }, null, 2))
    else
      for (const comment of listed)
        console.log(`${comment.file}:${comment.line}:${comment.endLine}: ${comment.text}`)
    return
  }
  const total = { comments: 0, lines: 0, files: Object.keys(files).length }
  for (const value of Object.values(files)) {
    total.comments += value.comments
    total.lines += value.lines
  }
  if (args.command === 'count' || args.command === 'strip') {
    if (args.json) console.log(JSON.stringify({ files, total }, null, 2))
    else {
      for (const [path, value] of Object.entries(files))
        console.log(`${path}: ${value.comments} comments, ${value.lines} lines`)
      console.log(
        `Total: ${total.comments} comments, ${total.lines} lines, ${total.files} files${args.dryRun ? ' (dry run)' : ''}`,
      )
    }
    if (args.command === 'strip' && !args.dryRun)
      for (const { absolute, output } of pending) writeFileSync(absolute, output)
    return
  }
  const previous = config.files ?? {}
  const initializing = args.command === 'baseline' && (!exists || args.init)
  const failures = Object.entries(files).filter(
    ([path, value]) => value.comments > (previous[path] ?? 0),
  )
  if (!initializing && failures.length) {
    for (const [path, value] of failures)
      console.error(`${path}: ${value.comments} comments, allowed ${previous[path] ?? 0}`)
    console.error('Remove the added comments to satisfy the ratchet.')
    process.exitCode = 1
    return
  }
  if (args.command === 'baseline') {
    const counts = Object.fromEntries(
      Object.entries(files)
        .map(([path, value]) => [
          path,
          initializing ? value.comments : Math.min(value.comments, previous[path] ?? 0),
        ])
        .filter(([, count]) => count > 0),
    )
    writeFileSync(baselinePath, `${JSON.stringify({ ...config, files: counts }, null, 2)}\n`)
    console.log(`Wrote comments-baseline.json: ${Object.keys(counts).length} files`)
  } else {
    console.log(`PASS: ${total.comments} comments within baseline`)
    if (Object.entries(previous).some(([path, count]) => (files[path]?.comments ?? 0) < count))
      console.log('Counts decreased; run kigu-check-comments baseline to tighten the ratchet.')
  }
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  api.close()
}
