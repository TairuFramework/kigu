import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path'

import { lintBackend, toolPath } from '../toolchain.mjs'

const CONFIG = join(import.meta.dirname, '../oxlint.json')
const OPTIONS = [
  '--type-aware',
  '--type-check',
  '--no-ignore',
  '--disable-nested-config',
  '--report-unused-disable-directives-severity=error',
  '-c',
  CONFIG,
  '-f',
  'json',
]
const UNUSED = /^Unused (?:oxlint|eslint)-disable directive/
const TYPESCRIPT = /^typescript\((.+)\)$/
const TYPE_ERROR = /^TS\d+$/
const MINIFIED = 'oxlint always skips minified files (*.min.*), rename them or leave them out'
const NO_FILES = 'No files found to lint'
const MESSAGES = {
  'typescript/no-floating-promises':
    'wait for it with await, handle the error, or use void if the function handles its own errors',
  'typescript/no-misused-promises':
    'the caller does not wait for this promise; handle its errors inside',
}

function execute(args, cwd) {
  const env = {
    ...process.env,
    OXLINT_TSGOLINT_PATH: lintBackend(),
    PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
  }
  delete env.OXLINT_TSGOLINT_DANGEROUSLY_SUPPRESS_PROGRAM_DIAGNOSTICS
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [toolPath('oxlint', 'oxlint'), ...args], { cwd, env })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', fail)
    child.on('close', (_code, signal) => {
      done({
        signal,
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      })
    })
  })
}

function readReport({ signal, stdout, stderr }, count) {
  const output = `${stdout}${stderr}`
  if (signal) {
    throw new Error(`oxlint was stopped by ${signal}, run the check again:\n${output}`)
  }

  let report
  try {
    report = JSON.parse(stdout)
  } catch (cause) {
    const hint = stdout.startsWith(NO_FILES) ? `. ${MINIFIED}` : ''
    throw new Error(
      `oxlint did not report its findings, fix what it says below${hint}:\n${output}`,
      { cause },
    )
  }
  if (report.number_of_files !== count) {
    throw new Error(
      `oxlint checked ${report.number_of_files} of ${count} files, make sure each file exists and is listed once. ${MINIFIED}:\n${output}`,
    )
  }
  return report
}

function toFinding({ code, message, help }) {
  const name = code?.match(TYPESCRIPT)?.[1]
  if (name === undefined) return { rule: code ?? 'oxlint', message }
  if (TYPE_ERROR.test(name)) return { rule: 'type-error', message: `${name}: ${message}` }

  const rule = `typescript/${name}`
  if (name === 'tsconfig-error' && help) {
    return { rule, message: `${message}: ${help.split('\n')[0]}` }
  }
  return { rule, message: MESSAGES[rule] ?? message }
}

function byPlace(a, b) {
  return a.file.localeCompare(b.file) || a.line - b.line
}

export async function runOxlint({ root, files }) {
  if (files.length === 0) return { findings: [], unused: [] }

  const realRoot = realpathSync(root)
  const bases = [realRoot, resolve(root)]
  const paths = files.map(
    (file) =>
      bases.map((base) => relative(base, file)).find((path) => path.split(sep)[0] !== '..') ??
      relative(realRoot, file),
  )
  const result = await execute([...OPTIONS, '--', ...paths], realRoot)
  const findings = []
  const unused = []
  for (const diagnostic of readReport(result, files.length).diagnostics) {
    const file = relative(realRoot, resolve(realRoot, diagnostic.filename)).split(sep).join('/')
    const line = diagnostic.labels[0]?.span.line ?? 1
    if (!diagnostic.code && UNUSED.test(diagnostic.message)) unused.push({ file, line })
    else findings.push({ file, line, ...toFinding(diagnostic) })
  }
  return { findings: findings.sort(byPlace), unused: unused.sort(byPlace) }
}
