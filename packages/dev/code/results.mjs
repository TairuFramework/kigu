import { checkSources } from './check-sources.mjs'
import { findIgnored } from './results/find-ignored.mjs'
import { createPackageNames } from './results/package-names.mjs'
import { createSyntaxRules } from './results/syntax-rules.mjs'
import { createTypeRules, RESULT_CLASSES } from './results/type-rules.mjs'

export function checkResults({ api, compiler, root, projects }) {
  const { TypeFlags, ts } = compiler
  const packageName = createPackageNames()

  function createFinder({ checker, program }) {
    if (!program.getSourceFileNames().some((name) => RESULT_CLASSES.has(packageName(name)))) return

    const syntax = createSyntaxRules(ts)
    const types = createTypeRules({ checker, packageName, ts, TypeFlags })
    const isLibrary = (path) => program.getSourceFileMetadataByPath(path)?.isDefaultLibrary === true
    return (source) => findIgnored({ checker, isLibrary, packageName, source, syntax, ts, types })
  }

  return checkSources({
    api,
    root,
    projects,
    rule: 'ignored-result',
    advice: 'use the result, or drop it with or() or recover()',
    createFinder,
  })
}
