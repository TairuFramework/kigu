#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import ts from 'typescript'

const CONFIG = 'error-codes.json'
const NAMESPACES = ['SZ', 'HZ', 'KK', 'EK', 'TK', 'TJ', 'KM', 'MK', 'KB', 'YS']
const PREFIX = `(?:${NAMESPACES.join('|')})[0-9]{2}`
const CODE = `${PREFIX}(?::[A-Z0-9_]+)?`
const LITERAL = new RegExp(`^${CODE}$`)
const HEAD = new RegExp(`^${PREFIX}(?=:|$)`)
const RUST_CODE = new RegExp(`"(${CODE})"`, 'g')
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
  if (ts.isStringLiteralLike(value)) return false

  const entries = literalProperties(value)
  if (!entries) return

  const fields = new Map(entries)
  if (fields.size !== entries.length) return
  if (!fields.has('category') || !ts.isStringLiteralLike(fields.get('category'))) return
  if (fields.size > (fields.has('public') ? 2 : 1)) return

  const flag = fields.get('public')
  if (!flag || flag.kind === ts.SyntaxKind.FalseKeyword) return false
  if (flag.kind === ts.SyntaxKind.TrueKeyword) return true
}

function checkRegistry({ call, namespace, reasons, report }) {
  const [prefix, definitions] = call.arguments
  if (call.arguments.length !== 2 || !ts.isStringLiteralLike(prefix)) {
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

function scanTypeScript({ path, text, namespace, reasons }) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest)
  const registry = basename(path) === 'error-registry.ts'

  function report(node, message) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    fail(`${path}:${line + 1}`, message)
  }

  function checkLiteral(node) {
    if (ts.isTemplateHead(node)) {
      const match = HEAD.exec(node.text)
      if (match) report(node, `literal error code ${match[0]}`)
      return
    }

    if (ts.isStringLiteralLike(node) && LITERAL.test(node.text)) {
      report(node, `literal error code ${node.text}`)
      return
    }

    const property =
      ts.isPropertyAccessExpression(node) ||
      ts.isObjectLiteralElementLike(node) ||
      ts.isClassElement(node) ||
      ts.isTypeElement(node) ||
      ts.isEnumMember(node)
    if (property && node.name && ts.isIdentifier(node.name) && LITERAL.test(node.name.text)) {
      report(node.name, `literal error code ${node.name.text}`)
    }
  }

  function visit(node) {
    if (!registry) checkLiteral(node)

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
        if (registry) checkRegistry({ call: node, namespace, reasons, report })
        else report(node, 'defineErrors outside error-registry.ts')
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(source)
}

function scanRust(path, text) {
  if (basename(path) === 'error_registry.rs') return

  for (const [index, line] of text.split('\n').entries()) {
    for (const [, value] of line.matchAll(RUST_CODE)) {
      fail(`${path}:${index + 1}`, `literal error code ${value}`)
    }
  }
}

function formatConfig(config, list) {
  const json = JSON.stringify({ ...config, public: list }, null, 2)
  const inline = `  "public": [${list.map((reason) => JSON.stringify(reason)).join(', ')}]`
  return json.replace(/^ {2}"public": \[[^\]]*\],?/m, (block) => {
    const line = block.endsWith(',') ? `${inline},` : inline
    return line.length <= 100 ? line : block
  })
}

function run(command, root) {
  const path = join(root, CONFIG)
  const config = readConfig(path)
  if (!config) return

  const reasons = new Map()
  const files = execFileSync('git', ['ls-files', '-z', '--', 'packages', 'apps', 'crates'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })

  for (const file of files.split('\0')) {
    if (!SOURCE.test(file)) continue

    const fullPath = join(root, file)
    if (!lstatSync(fullPath, { throwIfNoEntry: false })?.isFile()) continue

    const text = readFileSync(fullPath, 'utf8')
    if (file.endsWith('.rs')) scanRust(file, text)
    else scanTypeScript({ path: file, text, namespace: config.namespace, reasons })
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
