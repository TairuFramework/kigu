import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

const RULE = 'no-project'
const MISSING = 'not part of a TypeScript project, add it to a tsconfig.json'
const ERROR = 1
const BROKEN = Symbol('broken')

function realPath(path) {
  return existsSync(path) ? realpathSync(path) : path
}

function isInside(root, path) {
  return relative(root, path).split(sep)[0] !== '..'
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

function readProject(api, config) {
  let snapshot
  try {
    snapshot = api.createSnapshot({ openProjects: [config] })
    const { program } = snapshot.getConfiguredProject(config)
    const diagnostics = [
      ...program.getConfigFileParsingDiagnostics(),
      ...program.getProgramDiagnostics().filter((diagnostic) => diagnostic.fileName),
    ]
    const error = diagnostics.find((diagnostic) => diagnostic.category === ERROR)
    if (error) return { error: error.text }

    return {
      files: new Set(program.getRootFileNames().map(realPath)),
      references: (program.getProjectReferences() ?? []).map(referencedConfig),
    }
  } catch (error) {
    return { error: error.message }
  } finally {
    snapshot?.dispose()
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
      if (loaded.error !== undefined) report(config, loaded.error)
    }
    return loaded
  }

  function find(file, config, visited) {
    if (visited.has(config)) return
    visited.add(config)

    const loaded = load(config)
    if (loaded.error !== undefined) return BROKEN
    if (loaded.files.has(file)) return config

    let result
    for (const reference of loaded.references) {
      const found = find(file, reference, visited)
      if (typeof found === 'string') return found
      result ??= found
    }
    return result
  }

  for (const file of files) {
    const path = isInside(realRoot, file) ? file : realpathSync(file)
    const config = nearestConfig(realRoot, path)
    const found = config && find(realpathSync(path), config, new Set())
    if (found === undefined) report(path, MISSING)
    else if (found !== BROKEN) {
      const list = projects.get(found)
      if (list) list.push(path)
      else projects.set(found, [path])
    }
  }

  return { projects, findings }
}
