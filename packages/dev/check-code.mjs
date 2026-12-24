#!/usr/bin/env node
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { applyExceptions } from './code/exceptions.mjs'
import { byPlace, HIDING_RULES, TYPE_ERROR } from './code/findings.mjs'
import { runOxlint } from './code/oxlint.mjs'
import { groupByProject } from './code/projects.mjs'
import { checkResults } from './code/results.mjs'
import { selectFiles } from './code/select.mjs'
import { isRunning, shareSnapshots } from './code/snapshots.mjs'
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

function resultFailure(error) {
  return `Ignored results were not checked: ${error.message}`
}

function stoppedFailure(error) {
  return resultFailure({ message: `the compiler stopped, run this again: ${error.message}` })
}

function uncleanFailure(part, error) {
  return `${part} were checked, but the compiler did not stop cleanly, run this again: ${error.message}`
}

function checkProjects({ api, compiler, root, files }) {
  let findings = []
  try {
    const grouped = groupByProject({ api, root, files })
    findings = grouped.findings
    const ignored = checkResults({ api, compiler, root, projects: grouped.projects })
    const checked = new Set([...grouped.projects.values()].flat())
    const missed = files.find((file) => !checked.has(file))
    const isLost = missed && findings.length === 0
    return {
      findings: [...findings, ...ignored],
      checked,
      failure: isLost
        ? resultFailure({
            message: `${missed} is in no project, and the project lookup did not say so`,
          })
        : undefined,
    }
  } catch (error) {
    return {
      findings: [...findings, ...(error.findings ?? [])],
      failure: isRunning(api) ? resultFailure(error) : stoppedFailure(error),
    }
  }
}

async function findIgnoredResults({ root, files }) {
  let api
  let compiler
  try {
    compiler = await loadCompiler()
    api = new compiler.API()
  } catch (error) {
    return { findings: [], failure: resultFailure(error) }
  }

  const results = checkProjects({ api: shareSnapshots(api), compiler, root, files })
  try {
    api.close()
  } catch (error) {
    return { ...results, failure: results.failure ?? uncleanFailure('Ignored results', error) }
  }
  return results
}

function filesWithKnownNeed({ linted, results }) {
  const complete = !linted.failure && !results.failure
  const findings = [...linted.findings, ...results.findings]
  const hidden = findings.some(({ rule }) => HIDING_RULES.includes(rule))
  return complete && !hidden ? results.checked : []
}

function withExceptions({ root, files, checked, findings, unused }) {
  try {
    return { findings: applyExceptions({ root, files, checked, findings, unused }) }
  } catch (error) {
    if (error.findings) {
      return { findings: error.findings, failure: uncleanFailure('Exception comments', error) }
    }
    return { findings, failure: `Exception comments were not checked: ${error.message}` }
  }
}

function printFindings(findings) {
  for (const { file, line, rule, message } of findings.toSorted(byPlace)) {
    console.error(`${file}:${line} ${rule} ${message.replace(/\s*\n\s*/g, ' ')}`)
  }
  const { size } = new Set(findings.map(({ file }) => file))
  console.error(`${findings.length} problems in ${size} files`)
  if (findings.some(({ rule }) => rule === TYPE_ERROR)) console.error(BUILD_HINT)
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
    checked: filesWithKnownNeed({ linted, results }),
    findings: [...linted.findings, ...results.findings],
    unused: linted.unused,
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
