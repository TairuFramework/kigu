import { realpathSync } from 'node:fs'

import { closeAfter, IncompleteError } from './failures.mjs'
import { relativePath } from './findings.mjs'

const CODE_LENGTH = 60

function describe({ node, source, advice }) {
  const code = node.getText(source).replace(/\s+/g, ' ')
  return `${[...code].slice(0, CODE_LENGTH).join('')}: ${advice}`
}

function openProject(snapshot, { config, files }) {
  const project = snapshot.getConfiguredProject(config)
  if (project === undefined)
    throw new Error(`Could not open the project ${config}, check that the file exists`)

  const known = new Set(project.program.getSourceFileNames())
  const missing = files.find((file) => !known.has(file))
  if (missing !== undefined) {
    throw new Error(`${config} does not contain ${missing}, include it there`)
  }
  return project
}

export function checkSources({ api, root, projects, rule, advice, createFinder }) {
  const realRoot = realpathSync(root)
  const found = new Map()

  function report({ file, node, source }) {
    const start = node.getStart(source)
    const { line } = source.getLineAndCharacterOfPosition(start)
    const path = relativePath(realRoot, file)
    const message = describe({ node, source, advice })
    found.set(`${path}:${start}`, {
      start,
      finding: { file: path, line: line + 1, rule, message },
    })
  }

  function sorted() {
    return [...found.values()]
      .sort((a, b) => a.finding.file.localeCompare(b.finding.file) || a.start - b.start)
      .map(({ finding }) => finding)
  }

  function checkProject({ config, files, snapshot }) {
    const { checker, program } = openProject(snapshot, { config, files })
    const find = createFinder({ checker, program })
    if (find === undefined) return

    for (const file of files) {
      const source = program.getSourceFile(file)
      if (source === undefined)
        throw new Error(`${config} has no content for ${file}, check that the file is readable`)
      for (const node of find(source)) report({ file, node, source })
    }
  }

  try {
    for (const [config, files] of projects) {
      const snapshot = api.createSnapshot({ openProjects: [config] })
      closeAfter(
        () => checkProject({ config, files, snapshot }),
        () => snapshot.dispose(),
      )
    }
  } catch (error) {
    throw new IncompleteError(sorted(), { cause: error })
  }
  return sorted()
}
