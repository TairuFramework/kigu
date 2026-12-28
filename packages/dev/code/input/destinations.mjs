import { CALL } from '../results/constants.mjs'
import { createContentRules } from './content.mjs'

const PASSES = ['catch', 'finally']

export function createDestinationRules({ checker, syntax, ts, types }) {
  const claimsContent = createContentRules({ checker, types })

  function afterHandler(node) {
    const access = node.parent
    if (!ts.isPropertyAccessExpression(access) || !ts.isCallExpression(access.parent)) return
    const call = access.parent
    if (call.expression !== access) return
    const { text } = access.name
    const [handler] = call.arguments
    const hasNoHandler = handler === undefined || syntax.isNothing(handler)
    if (PASSES.includes(text) || (text === 'then' && hasNoHandler)) return call
  }

  function nextPlace({ node, isPromise, casts }) {
    const { parent } = node
    if (ts.isAwaitExpression(parent)) return { node: parent, isPromise: false, casts }
    if (syntax.isCast(parent)) {
      const target = types.unwrapped(checker.getTypeFromTypeNode(parent.type), isPromise)
      return { node: parent, isPromise, casts: [...casts, target] }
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

  function goesIntoUntypedVariable(node) {
    if (!isAssigned(node)) return false
    const target = syntax.unwrap(node.parent.left)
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

  function literalAround({ parent }) {
    if (ts.isPropertyAssignment(parent)) return parent.parent
    if (ts.isArrayLiteralExpression(parent)) return parent
  }

  function isUntypedPattern(node) {
    const { parent } = node
    const literal = literalAround(node)
    if (literal !== undefined) return isUntypedPattern(syntax.placeOfUse(literal).node)
    if (!ts.isVariableDeclaration(parent) && !ts.isParameterDeclaration(parent)) return false
    return parent.type === undefined && !ts.isIdentifier(parent.name)
  }

  function contextOf(node) {
    if (isUntypedPattern(node)) return []
    const type = checker.getContextualType(node)
    return type == null ? [] : [type]
  }

  function contextsWithoutSatisfies(expression) {
    if (!syntax.isConstrained(expression)) return contextOf(expression)
    const { node } = syntax.placeOfUse(expression)
    const { parent } = node
    const literal = literalAround(node)
    if (literal === undefined) return contextOf(node)
    const name = parent === literal ? String(parent.elements.indexOf(node)) : parent.name.text
    return contextsWithoutSatisfies(literal).flatMap((whole) =>
      types.isUnknown(whole) ? [whole] : types.fieldTypes(whole, name),
    )
  }

  function destinationsOf({ node, isPromise }) {
    const signature = isPromise ? handlerSignature(node) : undefined
    if (signature !== undefined) return [checker.getParameterType(signature, 0)]
    return contextsWithoutSatisfies(node).map((type) => types.unwrapped(type, isPromise))
  }

  function mayBecome({ copied = [], isWrapper, value }, target) {
    if (types.isUnknown(target)) return true
    if (isWrapper) return types.accepts(target, value) && !claimsContent(target, value)
    return copied.some((type) => types.acceptsCopy(target, type))
  }

  function isGuarded(node) {
    const { parent } = node
    if (!ts.isCallExpression(parent)) return false
    const predicate = checker.getTypePredicateOfSignature(checker.getResolvedSignature(parent))
    if (predicate?.parameterName === undefined) return false
    return parent.arguments[predicate.parameterIndex] === node
  }

  const isDropped = ({ node, isPromise }) =>
    isUnused(node) || (isPromise && handlerSignature(node)?.parameters.length === 0)

  function acceptsAny(input, destinations) {
    if (destinations.length === 0) return false
    if (destinations.every((type) => types.isUnknown(type) || types.isVoid(type))) return true
    return destinations.some((type) => !types.isUnknown(type) && mayBecome(input, type))
  }

  function isAccepted({ input, place }) {
    const { casts, node } = place
    if (input.isTyped || !casts.every((target) => mayBecome(input, target))) return false
    if (isDropped(place)) return true

    const type = casts.at(-1) ?? input.value
    const isUnknown = types.isUnknown(type)
    if (casts.length > 0 && !isUnknown && !input.isWrapper) return true

    const destinations = destinationsOf(place)
    if (destinations.some(types.isAny) && !place.isPromise && isGuarded(node)) return true
    if (!isUnknown && !input.isWrapper) return acceptsAny(input, destinations)
    if (destinations.some(types.isAny)) return goesIntoUntypedVariable(node)
    return isUnknown || !destinations.some((target) => claimsContent(target, input.value))
  }

  return { isAccepted, mayBecome, placesOf }
}
