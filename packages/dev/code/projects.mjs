import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { closeAfter, IncompleteError } from './failures.mjs'
import { isInside } from './select.mjs'
import { isRunning } from './snapshots.mjs'

const RULE = 'no-project'
const MISSING = 'not part of a TypeScript project, add it to a tsconfig.json'
const knownAs = (name) => `the project knows this file only as ${name}, include it by this path`
const NO_CHECK = 'noCheck hides type errors, remove it'
const ERROR = 1
const BROKEN = Symbol('broken')

function realPath(path) {
  return existsSync(path) ? realpathSync(path) : path
}

function nearestConfig(root, file) {
  if (!isInside(root, file)) return

  for (let folder = dirname(file); ; folder = dirname(folder)) {
    const config = join(folder, 'tsconfig.json')
    if (existsSync(config)) return config
    if (folder === root || folder === dirname(folder)) return
  }
}

function referencedConfig({ path }) {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory()
    ? join(path, 'tsconfig.json')
    : path
}

function errorTexts(diagnostics) {
  return diagnostics
    .filter((diagnostic) => diagnostic.category === ERROR)
    .map((diagnostic) => diagnostic.text)
}

function rootFiles(program) {
  const known = new Set(program.getSourceFileNames())
  return new Set(program.getRootFileNames().filter((name) => known.has(name)))
}

function namesByRealPath(names) {
  const byRealPath = new Map()
  for (const name of names) {
    const real = realPath(name)
    if (!byRealPath.has(real)) byRealPath.set(real, name)
  }
  return byRealPath
}

function readProgram(program) {
  const parsing = program.getConfigFileParsingDiagnostics()
  const programErrors = program.getProgramDiagnostics()
  const invalid =
    errorTexts([...parsing, ...programErrors.filter((diagnostic) => diagnostic.fileName)]).length >
    0
  const problems = [...new Set(errorTexts([...parsing, ...programErrors]))]
  if (invalid) return { invalid, problems }

  if (program.getCompilerOptions().noCheck) problems.push(NO_CHECK)
  return {
    problems,
    files: rootFiles(program),
    references: (program.getProjectReferences() ?? []).map(referencedConfig),
  }
}

function readProject(api, config) {
  try {
    const snapshot = api.createSnapshot({ openProjects: [config] })
    return closeAfter(
      () => readProgram(snapshot.getConfiguredProject(config).program),
      () => snapshot.dispose(),
    )
  } catch (error) {
    if (!isRunning(api)) throw error
    return { invalid: true, problems: [error.message] }
  }
}

export function groupByProject({ api, root, files }) {
  const realRoot = realpathSync(root)
  const configs = new Map()
  const projects = new Map()
  const findings = []

  function report(path, message) {
    findings.push({ file: relative(realRoot, path), line: 1, rule: RULE, message })
  }

  function load(config) {
    let loaded = configs.get(config)
    if (!loaded) {
      loaded = readProject(api, config)
      configs.set(config, loaded)
      for (const problem of loaded.problems) report(config, problem)
    }
    return loaded
  }

  function find(file, config, visited) {
    if (visited.has(config)) return
    visited.add(config)

    const loaded = load(config)
    if (loaded.invalid) return BROKEN
    if (loaded.files.has(file)) return { config }

    let result
    for (const reference of loaded.references) {
      const found = find(file, reference, visited)
      if (found?.config) return found
      result ??= found
    }
    return result
  }

  function findOtherName(file, searched) {
    const real = realpathSync(file)
    for (const config of searched) {
      const loaded = configs.get(config)
      if (loaded.invalid) continue

      loaded.byRealPath ??= namesByRealPath(loaded.files)
      const name = loaded.byRealPath.get(real)
      if (name !== undefined) return { name }
    }
  }

  function locate(file, config) {
    const searched = new Set()
    return find(file, config, searched) ?? findOtherName(file, searched)
  }

  function place(file) {
    const path = isInside(realRoot, file) ? file : realpathSync(file)
    const config = nearestConfig(realRoot, path)
    const found = config && locate(path, config)
    if (found === undefined) report(path, MISSING)
    else if (found.name !== undefined) report(path, knownAs(relative(realRoot, found.name)))
    else if (found !== BROKEN) {
      const list = projects.get(found.config)
      if (list) list.push(path)
      else projects.set(found.config, [path])
    }
  }

  try {
    for (const file of files) place(file)
  } catch (error) {
    throw new IncompleteError(findings, { cause: error })
  }
  return { projects, findings }
}
