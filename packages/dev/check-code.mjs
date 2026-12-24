#!/usr/bin/env node
import { realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { applyExceptions } from './code/exceptions.mjs'
import { runOxlint } from './code/oxlint.mjs'
import { groupByProject } from './code/projects.mjs'
import { checkResults } from './code/results.mjs'
import { selectFiles } from './code/select.mjs'
import { shareSnapshots } from './code/snapshots.mjs'
import { loadCompiler } from './toolchain.mjs'

const USAGE = 'usage: kigu-check-code [paths...] [--also <dir>]... [--root <dir>]'
const BUILD_HINT =
  'Type errors hide other problems. If they come from an outdated build, build the packages and run this again.'

function readArguments() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      also: { type: 'string', multiple: true, default: [] },
      root: { type: 'string', default: process.cwd() },
    },
  })
  const root = resolve(values.root)
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`--root ${root} is not a folder`)
  }
  return { root, files: selectFiles({ root, paths: positionals, also: values.also }) }
}

async function lint({ root, files }) {
  try {
    return await runOxlint({ root, files })
  } catch (error) {
    return {
      findings: [],
      unused: [],
      failure: `Promises, switches and types were not checked: ${error.message}`,
    }
  }
}

function checkProjects({ api, compiler, root, files }) {
  const { projects, findings } = groupByProject({ api, root, files })
  const typed = [...projects.values()].flat()
  try {
    const ignored = checkResults({ api, compiler, root, projects })
    return { findings: [...findings, ...ignored], typed, checked: typed }
  } catch (error) {
    return { findings, typed, checked: [], failure: resultFailure(error) }
  }
}

function resultFailure(error) {
  return `Ignored results were not checked: ${error.message}`
}

async function findIgnoredResults({ root, files }) {
  try {
    const compiler = await loadCompiler()
    const api = new compiler.API()
    try {
      return checkProjects({ api: shareSnapshots(api), compiler, root, files })
    } finally {
      api.close()
    }
  } catch (error) {
    return { findings: [], typed: files, checked: [], failure: resultFailure(error) }
  }
}

function unusedIn({ root, typed, unused }) {
  const realRoot = realpathSync(root)
  const known = new Set(typed)
  return unused.filter(({ file }) => known.has(join(realRoot, file)))
}

function withExceptions({ root, files, checked, findings, unused }) {
  try {
    return { findings: applyExceptions({ root, files, checked, findings, unused }) }
  } catch (error) {
    return { findings, failure: `Exception comments were not checked: ${error.message}` }
  }
}

function byPlace(a, b) {
  return a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule)
}

function printFindings(findings) {
  for (const { file, line, rule, message } of findings.toSorted(byPlace)) {
    console.error(`${file}:${line} ${rule} ${message.replace(/\s*\n\s*/g, ' ')}`)
  }
  const { size } = new Set(findings.map(({ file }) => file))
  console.error(`${findings.length} problems in ${size} files`)
  if (findings.some(({ rule }) => rule === 'type-error')) console.error(BUILD_HINT)
}

async function check({ root, files }) {
  if (files.length === 0) {
    console.error(`no source files found under ${root}`)
    return 1
  }

  const [linted, results] = await Promise.all([
    lint({ root, files }),
    findIgnoredResults({ root, files }),
  ])
  const { findings, failure } = withExceptions({
    root,
    files,
    checked: results.checked,
    findings: [...linted.findings, ...results.findings],
    unused: unusedIn({ root, typed: results.typed, unused: linted.unused }),
  })
  const failures = [linted.failure, results.failure, failure].filter(Boolean)
  if (findings.length > 0) printFindings(findings)
  for (const text of failures) console.error(text)
  if (findings.length > 0 || failures.length > 0) return 1

  console.log(`${files.length} files checked`)
  return 0
}

let input
try {
  input = readArguments()
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exitCode = 2
}
if (input) process.exitCode = await check(input)
