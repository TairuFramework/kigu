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

  function placeOf({ call, isPromise }) {
    let place
    let next = { node: call, isPromise, casts: [] }
    while (next !== undefined) {
      place = { ...next, node: syntax.placeOfUse(next.node).node }
      next = nextPlace(place)
    }
    return place
  }

  const isUnused = ({ parent }) => ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)

  function handlerParameter(node) {
    const access = node.parent
    if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'then') return
    const call = access.parent
    if (!ts.isCallExpression(call) || call.expression !== access || !call.arguments[0]) return
    const [signature] = checker.getSignaturesOfType(
      checker.getTypeAtLocation(call.arguments[0]),
      CALL,
    )
    if (signature?.parameters.length > 0) return checker.getParameterType(signature, 0)
  }

  function destinationOf({ node, isPromise }) {
    const parameter = isPromise ? handlerParameter(node) : undefined
    if (parameter !== undefined) return parameter
    const type = checker.getContextualType(node)
    if (type != null) return isPromise ? types.awaited(type) : type
  }

  function mayBecome({ copied = [], isWrapper, value }, target) {
    if (types.isUnknown(target)) return true
    if (isWrapper) return types.accepts(target, value)
    return copied.some((type) => types.acceptsCopy(target, type))
  }

  function isAccepted({ input, place }) {
    if (input.isTyped) return false
    if (place.casts.length > 0) return place.casts.every((target) => mayBecome(input, target))
    if (input.isWrapper || types.isUnknown(input.value) || isUnused(place.node)) return true
    const destination = destinationOf(place)
    return destination !== undefined && mayBecome(input, destination)
  }

  return { isAccepted, mayBecome, placeOf }
}
