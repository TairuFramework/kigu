#!/usr/bin/env node
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { applyExceptions } from './code/exceptions.mjs'
import { byPlace, HIDING_RULES, TYPE_ERROR } from './code/findings.mjs'
import { checkInput } from './code/input.mjs'
import { runOxlint } from './code/oxlint.mjs'
import { groupByProject } from './code/projects.mjs'
import { checkResults } from './code/results.mjs'
import { selectFiles } from './code/select.mjs'
import { isRunning, shareSnapshots } from './code/snapshots.mjs'
import { loadCompiler } from './toolchain.mjs'

const USAGE = 'usage: kigu-check-code [paths...] [--also <dir>]... [--root <dir>] [--input]'
const BUILD_HINT =
  'Type errors hide other problems. If they come from an outdated build, build the packages and run this again.'
const IGNORED_RESULTS = {
  rule: 'ignored-result',
  run: checkResults,
  checked: 'Ignored results were checked',
  unchecked: 'Ignored results were not checked',
}
const UNCHECKED_INPUT = {
  rule: 'unchecked-input',
  run: checkInput,
  checked: 'Unchecked input was checked',
  unchecked: 'Unchecked input was not checked',
}

function readArguments() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      also: { type: 'string', multiple: true, default: [] },
      root: { type: 'string', default: process.cwd() },
      input: { type: 'boolean', default: false },
    },
  })
  const root = resolve(values.root)
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`--root ${root} is not a folder`)
  }
  return {
    root,
    files: selectFiles({ root, paths: positionals, also: values.also }),
    checks: values.input ? [IGNORED_RESULTS, UNCHECKED_INPUT] : [IGNORED_RESULTS],
  }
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

function notChecked(checks, message) {
  return checks.map(({ unchecked }) => `${unchecked}: ${message}`)
}

function stoppedMessage(error) {
  return `the compiler stopped, run this again: ${error.message}`
}

function uncleanFailure(part, error) {
  return `${part}, but the compiler did not stop cleanly, run this again: ${error.message}`
}

function failureMessage(api, error) {
  return isRunning(api) ? error.message : stoppedMessage(error)
}

function runCheck({ check, api, compiler, root, projects }) {
  try {
    return { findings: check.run({ api, compiler, root, projects }), failures: [] }
  } catch (error) {
    return {
      findings: error.findings ?? [],
      failures: notChecked([check], failureMessage(api, error)),
    }
  }
}

function checkProjects({ api, compiler, root, files, checks }) {
  let grouped
  try {
    grouped = groupByProject({ api, root, files })
  } catch (error) {
    return {
      findings: error.findings ?? [],
      failures: notChecked(checks, failureMessage(api, error)),
    }
  }

  const { projects } = grouped
  const runs = checks.map((check) => runCheck({ check, api, compiler, root, projects }))
  const findings = [...grouped.findings, ...runs.flatMap((run) => run.findings)]
  const failures = runs.flatMap((run) => run.failures)
  const checked = new Set([...projects.values()].flat())
  const missed = files.find((file) => !checked.has(file))
  if (missed && grouped.findings.length === 0) {
    const message = `${missed} is in no project, and the project lookup did not say so`
    const finished = checks.filter((_, index) => runs[index].failures.length === 0)
    failures.push(...notChecked(finished, message))
  }
  return { findings, checked, failures }
}

async function checkWithCompiler({ root, files, checks }) {
  let api
  let compiler
  try {
    compiler = await loadCompiler()
    api = new compiler.API()
  } catch (error) {
    return { findings: [], failures: notChecked(checks, error.message) }
  }

  const results = checkProjects({ api: shareSnapshots(api), compiler, root, files, checks })
  try {
    api.close()
  } catch (error) {
    if (results.failures.length > 0) return results
    return { ...results, failures: checks.map(({ checked }) => uncleanFailure(checked, error)) }
  }
  return results
}

function filesWithKnownNeed({ linted, results }) {
  const complete = !linted.failure && results.failures.length === 0
  const findings = [...linted.findings, ...results.findings]
  const hidden = findings.some(({ rule }) => HIDING_RULES.includes(rule))
  return complete && !hidden ? results.checked : []
}

function withExceptions({ root, files, checked, findings, unused, rules }) {
  try {
    return { findings: applyExceptions({ root, files, checked, findings, unused, rules }) }
  } catch (error) {
    if (error.findings) {
      return {
        findings: error.findings,
        failure: uncleanFailure('Exception comments were checked', error),
      }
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

async function check({ root, files, checks }) {
  if (files.length === 0) {
    console.error(`no source files found under ${root}`)
    return 1
  }

  const [linted, results] = await Promise.all([
    lint({ root, files }),
    checkWithCompiler({ root, files, checks }),
  ])
  const { findings, failure } = withExceptions({
    root,
    files,
    checked: filesWithKnownNeed({ linted, results }),
    findings: [...linted.findings, ...results.findings],
    unused: linted.unused,
    rules: checks.map(({ rule }) => rule),
  })
  const failures = [linted.failure, ...results.failures, failure].filter(Boolean)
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
