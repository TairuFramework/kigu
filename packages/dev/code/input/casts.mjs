export function createCastRules({ checker, mayBecome, syntax, ts, types }) {
  function holderOf(node) {
    const { parent } = node
    if (ts.isVariableDeclaration(parent)) {
      return ts.isIdentifier(parent.name) ? parent.name : undefined
    }
    if (!ts.isBinaryExpression(parent) || parent.right !== node) return
    const target = syntax.unwrap(parent.left)
    if (ts.isAssignmentOperator(parent.operatorToken.kind) && ts.isIdentifier(target)) return target
  }

  function collectCasts(source) {
    const casts = []
    function visit(node) {
      if (syntax.isCast(node) && !ts.isConstTypeReference(node.type)) casts.push(node)
      node.forEachChild(visit)
    }
    visit(source)
    return casts
  }

  const targetOf = (cast) => checker.getTypeFromTypeNode(cast.type)

  function claimsNothing(cast) {
    const target = targetOf(cast)
    if (types.isWithoutClaims(target)) return true
    return types.isPromise(target) && types.isWithoutClaims(types.awaited(target))
  }

  function variablesOf(expression) {
    return syntax.outcomes(expression).flatMap((node) => {
      if (ts.isIdentifier(node)) return [node]
      if (ts.isAwaitExpression(node)) return variablesOf(node.expression)
      if (syntax.isCast(node) && claimsNothing(node)) return variablesOf(node.expression)
      return []
    })
  }

  function isUnchecked(variable, input) {
    const type = types.awaited(checker.getTypeAtLocation(variable))
    return types.isUnnarrowed(type) || (input.isWrapper === true && type.id === input.value.id)
  }

  function findUncheckedCasts(source, uses) {
    const held = uses
      .map(({ input, place }) => ({ input, holder: holderOf(place.node) }))
      .filter(({ holder }) => holder !== undefined)
    if (held.length === 0) return []

    const names = new Set(held.map(({ holder }) => holder.text))
    const symbols = checker.getSymbolAtLocation(held.map(({ holder }) => holder))

    function inputsIn(variable) {
      const symbol = checker.getSymbolAtLocation(variable)
      return held.filter((_, index) => symbol != null && symbols[index]?.id === symbol.id)
    }

    function isUncheckedCast(cast) {
      const variables = variablesOf(cast.expression).filter(({ text }) => names.has(text))
      if (variables.length === 0 || claimsNothing(cast)) return false
      const target = targetOf(cast)
      const targets = [target, types.awaited(target)]
      return variables.some((variable) =>
        inputsIn(variable).some(
          ({ input }) =>
            isUnchecked(variable, input) && !targets.some((type) => mayBecome(input, type)),
        ),
      )
    }

    return collectCasts(source).filter(isUncheckedCast)
  }

  return { findUncheckedCasts }
}
