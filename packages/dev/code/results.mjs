import { realpathSync } from 'node:fs'
import { relative, sep } from 'node:path'

import { closeAfter, IncompleteError } from './failures.mjs'
import { findIgnored } from './results/find-ignored.mjs'
import { createPackageNames } from './results/package-names.mjs'
import { createSyntaxRules } from './results/syntax-rules.mjs'
import { createTypeRules, RESULT_CLASSES } from './results/type-rules.mjs'

const RULE = 'ignored-result'
const ADVICE = 'use the result, or drop it with or() or recover()'
const CODE_LENGTH = 60

function describe(node, source) {
  const code = node.getText(source).replace(/\s+/g, ' ')
  return `${[...code].slice(0, CODE_LENGTH).join('')}: ${ADVICE}`
}

function checkProject({ compiler, config, files, packageName, report, snapshot }) {
  const { TypeFlags, ts } = compiler
  const project = snapshot.getConfiguredProject(config)
  if (project === undefined)
    throw new Error(`Could not open the project ${config}, check that the file exists`)

  const { checker, program } = project
  const names = program.getSourceFileNames()
  const known = new Set(names)
  const missing = files.find((file) => !known.has(file))
  if (missing !== undefined) {
    throw new Error(`${config} does not contain ${missing}, include it there`)
  }
  if (!names.some((name) => RESULT_CLASSES.has(packageName(name)))) return

  const syntax = createSyntaxRules(ts)
  const types = createTypeRules({ checker, packageName, ts, TypeFlags })
  const isLibrary = (path) => program.getSourceFileMetadataByPath(path)?.isDefaultLibrary === true
  for (const file of files) {
    const source = program.getSourceFile(file)
    if (source === undefined)
      throw new Error(`${config} has no content for ${file}, check that the file is readable`)
    for (const node of findIgnored({
      checker,
      isLibrary,
      packageName,
      source,
      syntax,
      ts,
      types,
    })) {
      report({ file, node, source })
    }
  }
}

export function checkResults({ api, compiler, root, projects }) {
  const realRoot = realpathSync(root)
  const packageName = createPackageNames()
  const found = new Map()

  function report({ file, node, source }) {
    const start = node.getStart(source)
    const { line } = source.getLineAndCharacterOfPosition(start)
    const path = relative(realRoot, file).split(sep).join('/')
    const message = describe(node, source)
    found.set(`${path}:${start}`, {
      start,
      finding: { file: path, line: line + 1, rule: RULE, message },
    })
  }

  function sorted() {
    return [...found.values()]
      .sort((a, b) => a.finding.file.localeCompare(b.finding.file) || a.start - b.start)
      .map(({ finding }) => finding)
  }

  try {
    for (const [config, files] of projects) {
      const snapshot = api.createSnapshot({ openProjects: [config] })
      closeAfter(
        () => checkProject({ compiler, config, files, packageName, report, snapshot }),
        () => snapshot.dispose(),
      )
    }
  } catch (error) {
    throw new IncompleteError(sorted(), { cause: error })
  }
  return sorted()
}
