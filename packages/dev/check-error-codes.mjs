#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, matchesGlob, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'

const CONFIG = 'error-codes.json'
const NAMESPACES = ['SZ', 'HZ', 'KK', 'EK', 'TK', 'TJ', 'KM', 'MK', 'KB', 'YS']
const PREFIX = `(?:${NAMESPACES.join('|')})[0-9]{2}`
const LITERAL = new RegExp(`^${PREFIX}$`)
const EMBEDDED = new RegExp(`(?<![\\p{L}\\p{N}])${PREFIX}(?![\\p{L}\\p{N}])`, 'gu')
const RUST_TOKEN =
  /\/\/[^\n]*|\/\*|'(?:\\(?:x[\da-fA-F]{2}|u\{[\da-fA-F_]+\}|.)|[^'\\\r\n])'|r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"/gu
const SOURCE = /^(?:(?:packages|apps)\/[^/]+\/src\/.+\.tsx?|crates\/[^/]+\/src\/.+\.rs)$/

function validReason(reason) {
  return typeof reason === 'string' && /^[A-Z][A-Z0-9_]{0,58}$/.test(reason)
}

function fail(location, message) {
  console.error(`${location} ${message}`)
  process.exitCode = 1
}

function readConfig(path) {
  let config
  try {
    config = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    const message = error instanceof SyntaxError ? 'invalid JSON' : error.message
    return fail(`${CONFIG}:1`, error.code === 'ENOENT' ? 'missing error-codes.json' : message)
  }

  if (!NAMESPACES.includes(config?.namespace)) {
    return fail(`${CONFIG}:1`, 'expected a known namespace')
  }

  if (!Array.isArray(config.public) || !config.public.every(validReason)) {
    return fail(`${CONFIG}:1`, 'expected public to be an array of UPPER_SNAKE reasons')
  }

  if (
    config.extraSources !== undefined &&
    (!Array.isArray(config.extraSources) ||
      !config.extraSources.every((glob) => typeof glob === 'string'))
  ) {
    return fail(`${CONFIG}:1`, 'expected extraSources to be an array of globs')
  }

  return config
}

function literalProperties(object) {
  if (!ts.isObjectLiteralExpression(object)) return

  const properties = []
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) return

    const { name, initializer } = property
    if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) return

    properties.push([name.text, initializer])
  }

  return properties
}

function visibility(value) {
  if (ts.isStringLiteralLikeNode(value)) return false

  const entries = literalProperties(value)
  if (!entries) return

  const fields = new Map(entries)
  if (fields.size !== entries.length) return
  if (!fields.has('category') || !ts.isStringLiteralLikeNode(fields.get('category'))) return
  if (fields.size > (fields.has('public') ? 2 : 1)) return

  const flag = fields.get('public')
  if (!flag || flag.kind === ts.SyntaxKind.FalseKeyword) return false
  if (flag.kind === ts.SyntaxKind.TrueKeyword) return true
}

function checkRegistry({ call, namespace, reasons, report }) {
  const [prefix, definitions] = call.arguments
  if (call.arguments.length !== 2 || !ts.isStringLiteralLikeNode(prefix)) {
    return report(call, 'defineErrors arguments must be literal')
  }

  if (prefix.text !== namespace) {
    return report(prefix, `expected namespace ${namespace}`)
  }

  const properties = literalProperties(definitions)
  if (!properties) return report(definitions, 'error definitions must be literal')

  for (const [reason, value] of properties) {
    const isPublic = visibility(value)
    if (!validReason(reason)) {
      report(value, 'reason must be UPPER_SNAKE with at most 59 characters')
    } else if (isPublic === undefined) {
      report(value, 'category and public must be literal')
    } else if (reasons.has(reason)) {
      report(value, `duplicate reason ${reason}`)
    } else {
      reasons.set(reason, isPublic)
    }
  }
}

function embeddedCodes(text) {
  return text.replace(/\\[^\r\n]/g, '  ').matchAll(EMBEDDED)
}

function scanTypeScript({ path, source, namespace, reasons }) {
  const registry = basename(path) === 'error-registry.ts'

  function report(node, message) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    fail(`${path}:${line + 1}`, message)
  }

  function checkLiteral(node) {
    if (ts.isIdentifier(node) && LITERAL.test(node.text)) {
      report(node, `literal error code ${node.text}`)
    }

    if (
      ts.isStringLiteralLikeNode(node) ||
      ts.isTemplateLiteralToken(node) ||
      ts.isRegularExpressionLiteral(node)
    ) {
      for (const [code] of embeddedCodes(node.text)) {
        report(node, `literal error code ${code}`)
      }
    }
  }

  function visit(node) {
    checkLiteral(node)

    if (
      ts.isImportSpecifier(node) &&
      node.propertyName?.text === 'defineErrors' &&
      node.name.text !== 'defineErrors'
    ) {
      report(node, 'do not rename defineErrors')
    }

    if (ts.isCallExpression(node)) {
      const target = node.expression
      const name = ts.isPropertyAccessExpression(target) ? target.name : target
      if (ts.isIdentifier(name) && name.text === 'defineErrors') {
        if (registry) {
          checkRegistry({ call: node, namespace, reasons, report })
          visit(target)
          node.typeArguments?.forEach(visit)
          return
        }
        report(node, 'defineErrors outside error-registry.ts')
      }
    }

    node.forEachChild(visit)
  }

  visit(source)
}

function scanRust(path, text) {
  if (basename(path) === 'error_registry.rs') return

  const tokens = new RegExp(RUST_TOKEN)
  const delimiters = /\/\*|\*\//g
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    if (token[0] === '/*') {
      delimiters.lastIndex = tokens.lastIndex
      let depth = 1
      while (depth > 0) {
        const delimiter = delimiters.exec(text)
        if (!delimiter) return
        depth += delimiter[0] === '/*' ? 1 : -1
      }
      tokens.lastIndex = delimiters.lastIndex
      continue
    }

    if (token[0].startsWith('/') || token[0].startsWith("'")) continue

    for (const match of embeddedCodes(token[0])) {
      const line = text.slice(0, token.index + match.index).split('\n').length
      fail(`${path}:${line}`, `literal error code ${match[0]}`)
    }
  }
}

function formatConfig(config, list) {
  const updated = { ...config, public: list }
  const json = JSON.stringify(updated, null, 2)
  return json.replace(
    /^ {2}"(public|extraSources)": \[\n(?: {4}.*\n)+ {2}\](,?)/gm,
    (block, key, comma) => {
      const values = updated[key].map((value) => JSON.stringify(value)).join(', ')
      const line = `  "${key}": [${values}]${comma}`
      return line.length <= 100 ? line : block
    },
  )
}

function run(command, root) {
  const path = join(root, CONFIG)
  const config = readConfig(path)
  if (!config) return

  const reasons = new Map()
  const files = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })

  let api
  try {
    for (const file of files.split('\0')) {
      if (!SOURCE.test(file) && !config.extraSources?.some((glob) => matchesGlob(file, glob)))
        continue

      const fullPath = join(root, file)
      if (!lstatSync(fullPath, { throwIfNoEntry: false })?.isFile()) continue

      const text = readFileSync(fullPath, 'utf8')
      if (file.endsWith('.rs')) scanRust(file, text)
      else {
        api ??= new API()
        const { sourceFile } = api.createSourceFile(resolve(fullPath), text)
        scanTypeScript({ path: file, source: sourceFile, namespace: config.namespace, reasons })
      }
    }
  } finally {
    api?.close()
  }

  if (process.exitCode) return

  const list = [...reasons.keys()].filter((reason) => reasons.get(reason)).sort()
  if (command === 'update') {
    writeFileSync(path, `${formatConfig(config, list)}\n`)
  } else if (JSON.stringify(list) !== JSON.stringify(config.public)) {
    fail(`${CONFIG}:1`, 'public reasons changed. Run kigu-check-error-codes update')
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { root: { type: 'string', default: process.cwd() } },
})

if (positionals.length !== 1 || !['check', 'update'].includes(positionals[0])) {
  fail('usage:', 'kigu-check-error-codes check|update [--root dir]')
} else {
  run(positionals[0], values.root)
}
