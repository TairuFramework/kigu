import { checkSources } from './check-sources.mjs'
import { createCastRules } from './input/casts.mjs'
import { createDestinationRules } from './input/destinations.mjs'
import { createSourceRules } from './input/sources.mjs'
import { createInputTypes } from './input/types.mjs'
import { createPackageNames } from './results/package-names.mjs'
import { createSyntaxRules } from './results/syntax-rules.mjs'

export function checkInput({ api, compiler, root, projects }) {
  const { TypeFlags, ts } = compiler
  const packageName = createPackageNames()
  const syntax = createSyntaxRules(ts)

  function createFinder({ checker, program }) {
    const types = createInputTypes({ checker, TypeFlags })
    const isLibrary = (path) => program.getSourceFileMetadataByPath(path)?.isDefaultLibrary === true
    const { findSources } = createSourceRules({
      checker,
      isLibrary,
      packageName,
      syntax,
      ts,
      types,
    })
    const { isAccepted, mayBecome, placeOf } = createDestinationRules({
      checker,
      syntax,
      ts,
      types,
    })
    const { findUncheckedCasts } = createCastRules({ checker, mayBecome, syntax, ts, types })

    return function find(source) {
      const uses = findSources(source).map((input) => ({ input, place: placeOf(input) }))
      const accepted = uses.filter(isAccepted)
      const refused = uses.filter((use) => !accepted.includes(use))
      return [...refused.map(({ input }) => input.call), ...findUncheckedCasts(source, accepted)]
    }
  }

  return checkSources({
    api,
    root,
    projects,
    rule: 'unchecked-input',
    advice: 'check it with readJSON(), checkInput() or a guard before you use it',
    createFinder,
  })
}
