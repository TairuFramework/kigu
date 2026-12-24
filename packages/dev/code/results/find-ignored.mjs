import { collectCandidates } from './candidates.mjs'

const REACT = ['react', '@types/react']

export function findIgnored({ checker, isLibrary, packageName, source, syntax, ts, types }) {
  const { dropped, callbacks } = collectCandidates({ source, syntax, ts })
  const heldByNode = new Map()
  const typesOf = (nodes) => (nodes.length === 0 ? [] : checker.getTypeAtLocation(nodes))

  function rejectionCall(node) {
    const call = syntax.catchCall(node)
    if (call === undefined) return
    const promise = checker.getTypeAtLocation(call.promise)
    if (types.isPromiseLike(promise)) return { ...call, type: promise }
  }

  function staysHeld(expression) {
    const node = syntax.unwrap(expression)
    if (syntax.isStored(node)) return true
    if (ts.isAwaitExpression(node)) return staysHeld(node.expression)
    const call = rejectionCall(node)
    if (call === undefined || !syntax.isHeld(call.promise)) return false
    return !types.returnsResult(checker.getTypeAtLocation(call.handler))
  }

  function catchesResult(expression, isAwaited = false) {
    const node = syntax.unwrap(expression)
    if (ts.isAwaitExpression(node)) return catchesResult(node.expression, true)
    const call = rejectionCall(node)
    if (call === undefined) return false
    const type = isAwaited ? checker.getAwaitedType(call.type) : call.type
    return type != null && types.losesResult(type)
  }

  function lost(nodes) {
    const nodeTypes = typesOf(nodes)
    return nodes.filter(
      (node, index) =>
        (types.losesResult(nodeTypes[index]) || catchesResult(node)) && !staysHeld(node),
    )
  }

  function keyOf(property) {
    if (property.name === undefined) return
    if (!ts.isComputedPropertyName(property.name)) return property.name.text
    const name = checker.getSymbolOfNode(property)?.name
    return name === '__computed' ? undefined : name
  }

  function constantsOf(object, except) {
    const properties = object.properties
      .filter((property) => property !== except)
      .filter((node) => ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
      .map((property) => ({ name: keyOf(property), node: property.initializer ?? property.name }))
      .filter(({ name }) => name !== undefined)
    const values = typesOf(properties.map(({ node }) => node))
    return properties
      .map(({ name }, index) => ({ name, value: values[index] }))
      .filter(({ value }) => types.isConstant(value))
  }

  function expectedMembers(property) {
    const { parent } = property
    const name = keyOf(property)
    const constants = constantsOf(parent, property)
    return expectedTypes(parent).flatMap((object) => types.memberTypes({ object, name, constants }))
  }

  function expectedTypes(expression) {
    const { node } = syntax.placeOfUse(expression)
    if (!syntax.isConstrained(expression)) {
      const type = checker.getContextualType(expression)
      return type == null ? [] : [type]
    }
    const { parent } = node
    if (ts.isPropertyAssignment(parent)) return expectedMembers(parent)
    if (ts.isArrayLiteralExpression(parent)) {
      return expectedTypes(parent).flatMap(types.elementTypes)
    }
    const type = checker.getContextualType(node)
    return type == null ? [] : [type]
  }

  function isInLibrary({ call, property }) {
    const declarations = call
      ? [checker.getResolvedSignature(call)?.declaration]
      : checker.getSymbolAtLocation(property)?.declarations
    return declarations?.some((declaration) => declaration && isLibrary(declaration.path)) ?? false
  }

  function memberOf({ node }) {
    if (ts.isMethodDeclaration(node)) return node
    if (ts.isShorthandPropertyAssignment(node.parent)) return node.parent
  }

  function callerDropsResult(callback, type) {
    const { library, use } = callback
    const member = memberOf(callback)
    const inLibrary = library !== undefined && isInLibrary(library)
    if (library?.property && !inLibrary) return false

    const loses = inLibrary ? types.losesLibraryCallback : types.losesCallback
    const isMember = member !== undefined || syntax.isConstrained(use)
    const expected = (member ? expectedMembers(member) : expectedTypes(use)).filter(
      (target) => !isMember || checker.isTypeAssignableTo(type, target),
    )
    return expected.length > 0 && expected.every((target) => loses(type, target))
  }

  function isReactCallback(call) {
    const declaration = checker.getResolvedSignature(call)?.declaration
    return (
      declaration != null &&
      REACT.includes(packageName(declaration.path)) &&
      declaration.resolve()?.name?.text === 'useCallback'
    )
  }

  function constantValue(name) {
    const symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name)
    if (symbol?.declarations.length !== 1) return
    const declaration = symbol.declarations[0].resolve()
    if (declaration == null) return
    if (ts.isFunctionDeclaration(declaration)) return { value: declaration }
    if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return
    if (!(declaration.parent.flags & ts.NodeFlags.Const)) return
    return { value: declaration.initializer, hasType: declaration.type !== undefined }
  }

  function definitionOf(node) {
    if (ts.isIdentifier(node)) return constantValue(node)
    if (ts.isCallExpression(node) && isReactCallback(node)) return { value: node.arguments[0] }
  }

  function possibleSources({ value, hasType }) {
    const nodes = syntax.outcomes(value)
    const nodeTypes = typesOf(nodes)
    const losing = nodes.filter((_, index) => types.returnsResult(nodeTypes[index]))
    if (losing.length > 0 && !hasType) return losing
    return nodes.filter(
      (node, index) => losing.includes(node) || types.returnsUnknown(nodeTypes[index]),
    )
  }

  function holdsEveryResult(node) {
    if (node.body) {
      const returned = syntax.returned(node)
      return returned.some(staysHeld) && lost(returned).length === 0
    }
    const definition = definitionOf(node)
    return definition !== undefined && possibleSources(definition).every(returnsOnlyHeld)
  }

  function returnsOnlyHeld(expression) {
    const node = syntax.unwrapCast(expression)
    if (!heldByNode.has(node)) {
      heldByNode.set(node, false)
      heldByNode.set(node, holdsEveryResult(node))
    }
    return heldByNode.get(node)
  }

  function valueTypes(node, type) {
    if (!syntax.isCast(node) || !types.isCallable(type)) return [type]
    return [type, checker.getTypeAtLocation(node.expression)]
  }

  function isLostCallback(callback, type) {
    return (
      valueTypes(callback.node, type).some(
        (value) => types.returnsResult(value) && callerDropsResult(callback, value),
      ) && !returnsOnlyHeld(callback.node)
    )
  }

  const callbackTypes = typesOf(callbacks.map(({ node }) => node))
  return [
    ...lost(dropped),
    ...callbacks
      .filter((callback, index) => isLostCallback(callback, callbackTypes[index]))
      .map(({ node }) => node),
  ]
}
