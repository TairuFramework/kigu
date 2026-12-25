import { CALL } from '../results/constants.mjs'

export function createDestinationRules({ checker, syntax, ts, types }) {
  function afterHandler(node) {
    const access = node.parent
    if (!ts.isPropertyAccessExpression(access) || !ts.isCallExpression(access.parent)) return
    const call = access.parent
    if (call.expression !== access) return
    if (access.name.text === 'finally' || syntax.catchCall(call)?.promise === node) return call
  }

  function nextPlace({ node, isPromise, casts }) {
    const { parent } = node
    if (ts.isAwaitExpression(parent)) return { node: parent, isPromise: false, casts }
    if (syntax.isCast(parent)) {
      const type = checker.getTypeFromTypeNode(parent.type)
      return { node: parent, isPromise, casts: [...casts, isPromise ? types.awaited(type) : type] }
    }
    const handled = isPromise ? afterHandler(node) : undefined
    if (handled !== undefined) return { node: handled, isPromise, casts }
  }

  function placeAfter(start) {
    let place
    let next = start
    while (next !== undefined) {
      place = { ...next, node: syntax.placeOfUse(next.node).node }
      next = nextPlace(place)
    }
    return place
  }

  function isUnused(node) {
    const { parent } = node
    if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return true
    if (ts.isForStatement(parent)) return parent.condition !== node
    return (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      parent.left === node
    )
  }

  function isAssigned(node) {
    const { parent } = node
    return (
      ts.isBinaryExpression(parent) &&
      ts.isAssignmentOperator(parent.operatorToken.kind) &&
      parent.right === node
    )
  }

  function isUntypedVariable(node) {
    const target = syntax.unwrap(node)
    if (!ts.isIdentifier(target)) return false
    const declaration = checker.getSymbolAtLocation(target)?.valueDeclaration?.resolve()
    return (
      declaration !== undefined &&
      ts.isVariableDeclaration(declaration) &&
      declaration.type === undefined &&
      declaration.initializer === undefined
    )
  }

  function placesOf({ call, isPromise }) {
    const places = [placeAfter({ node: call, isPromise, casts: [] })]
    for (const place of places) {
      if (!isAssigned(place.node)) continue
      const next = placeAfter({ ...place, node: place.node.parent })
      if (!isUnused(next.node)) places.push(next)
    }
    return places
  }

  function handlerSignature(node) {
    const access = node.parent
    if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'then') return
    const call = access.parent
    if (!ts.isCallExpression(call) || call.expression !== access || !call.arguments[0]) return
    return checker.getSignaturesOfType(checker.getTypeAtLocation(call.arguments[0]), CALL)[0]
  }

  function partOf(type, name) {
    const whole = checker.getNonNullableType(type)
    return (
      checker.getTypeOfPropertyOfType(whole, name) ??
      checker.getIndexInfosOfType(whole)[0]?.valueType
    )
  }

  function contextWithoutSatisfies(expression) {
    if (!syntax.isConstrained(expression)) return checker.getContextualType(expression)
    const { node } = syntax.placeOfUse(expression)
    const { parent } = node
    const isField = ts.isPropertyAssignment(parent)
    if (!isField && !ts.isArrayLiteralExpression(parent)) return checker.getContextualType(node)
    const whole = contextWithoutSatisfies(isField ? parent.parent : parent)
    if (whole == null || types.isUnknown(whole)) return whole
    return partOf(whole, isField ? parent.name.text : String(parent.elements.indexOf(node)))
  }

  function destinationOf({ node, isPromise }) {
    const signature = isPromise ? handlerSignature(node) : undefined
    if (signature !== undefined) return checker.getParameterType(signature, 0)
    const type = contextWithoutSatisfies(node)
    if (type != null) return isPromise ? types.awaited(type) : type
  }

  function mayBecome({ copied = [], isWrapper, value }, target) {
    if (types.isUnknown(target)) return true
    if (isWrapper) return types.accepts(target, value)
    return copied.some((type) => types.acceptsCopy(target, type))
  }

  const isDropped = ({ node, isPromise }) =>
    isUnused(node) || (isPromise && handlerSignature(node)?.parameters.length === 0)

  function isAccepted({ input, place }) {
    if (input.isTyped) return false
    if (place.casts.length > 0) return place.casts.every((target) => mayBecome(input, target))
    if (types.isUnknown(input.value) || isDropped(place)) return true
    const destination = destinationOf(place)
    if (input.isWrapper) {
      if (destination === undefined || !types.isAny(destination)) return true
      return isAssigned(place.node) && isUntypedVariable(place.node.parent.left)
    }
    if (destination === undefined) return false
    return types.isVoid(destination) || mayBecome(input, destination)
  }

  return { isAccepted, mayBecome, placesOf }
}
