export function createCastRules({ checker, mayBecome, syntax, ts, types }) {
  function holderOf(node) {
    const { parent } = node
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isParameterDeclaration(parent) ||
      ts.isBindingElement(parent)
    ) {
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
    return types.isWithoutClaims(types.unwrapped(target, types.isPromise(target)))
  }

  function variablesOf(expression, isAwaited = false) {
    return syntax.outcomes(expression).flatMap((node) => {
      if (ts.isIdentifier(node)) return [{ variable: node, isAwaited }]
      if (ts.isAwaitExpression(node)) return variablesOf(node.expression, true)
      if (syntax.isCast(node) && claimsNothing(node)) return variablesOf(node.expression, isAwaited)
      return []
    })
  }

  function isUnchecked({ variable, symbol, input }) {
    const type = types.unwrapped(checker.getTypeAtLocation(variable), input.isPromise)
    if (types.isUnnarrowed(type)) return true
    if (!input.isWrapper) return false
    const declared = types.unwrapped(checker.getTypeOfSymbol(symbol), input.isPromise)
    return [input.value, declared, checker.getNonNullableType(declared)].some(
      ({ id }) => id === type.id,
    )
  }

  function findUncheckedCasts(source, uses) {
    const held = uses
      .map(({ input, place }) => ({
        input,
        isPromise: place.isPromise,
        holder: holderOf(place.node),
      }))
      .filter(({ holder }) => holder !== undefined)
    if (held.length === 0) return []

    const names = new Set(held.map(({ holder }) => holder.text))
    const symbols = checker.getSymbolAtLocation(held.map(({ holder }) => holder))

    function claimsInput({ target, variable, isAwaited }) {
      const symbol = checker.getSymbolAtLocation(variable)
      if (symbol == null) return false
      return held.some(({ input, isPromise }, index) => {
        if (symbols[index]?.id !== symbol.id) return false
        const claimed = types.unwrapped(target, isPromise && !isAwaited)
        if (types.isWithoutClaims(claimed) || mayBecome(input, claimed)) return false
        return isUnchecked({ variable, symbol, input })
      })
    }

    function isUncheckedCast(cast) {
      const variables = variablesOf(cast.expression).filter(({ variable }) =>
        names.has(variable.text),
      )
      if (variables.length === 0) return false
      const target = targetOf(cast)
      return variables.some((each) => claimsInput({ target, ...each }))
    }

    return collectCasts(source).filter(isUncheckedCast)
  }

  return { findUncheckedCasts }
}
