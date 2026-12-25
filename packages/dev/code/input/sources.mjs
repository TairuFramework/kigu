const FUNCTIONS = new Map([
  ['@sozai/json', ['parse', 'b64uToJSON']],
  ['@enkaku/transport', ['decodeMessage', 'parseMessage']],
  ['@kokuin/token', ['decodeSignedToken', 'verifyToken']],
  ['@sozai/stream', ['fromJSONLines']],
  ['@kubun/db-adapter', ['decodeJSON']],
  ['@kubun/store-connector', ['decodeJSONColumn']],
])
const HTTP_CLIENT = '@sozai/http-client'
const NAMES = new Set(['json', ...[...FUNCTIONS.values()].flat()])
const VERIFY = 'verifyToken'
const TOKENS = ['decodeSignedToken', VERIFY]
const MESSAGE = 'parseMessage'
const LINES = 'fromJSONLines'

export function createSourceRules({ checker, isLibrary, packageName, syntax, ts, types }) {
  function importedNames(source) {
    const names = new Map()
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue
      const bindings = statement.importClause?.namedBindings
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue
      for (const { name, propertyName } of bindings.elements) {
        if (propertyName) names.set(name.text, propertyName.text)
      }
    }
    return names
  }

  function methodName(callee) {
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text
    if (ts.isElementAccessExpression(callee)) return callee.argumentExpression.text
  }

  function collectCalls(source) {
    const imported = importedNames(source)
    const calls = []

    function visit(node) {
      if (ts.isCallExpression(node)) {
        const callee = syntax.unwrap(node.expression)
        const name = methodName(callee) ?? imported.get(callee.text) ?? callee.text
        if (NAMES.has(name)) calls.push({ call: node, name })
      }
      node.forEachChild(visit)
    }

    visit(source)
    return calls
  }

  function isMethodOfJSON(declaration, name) {
    return (
      declaration !== undefined &&
      isLibrary(declaration.path) &&
      declaration.resolve()?.name?.text === name &&
      declaration.resolve().parent.name?.text === 'JSON'
    )
  }

  function isListed(declaration, name) {
    if (declaration === undefined) return false
    const owner = packageName(declaration.path)
    if (name === 'json') return owner === HTTP_CLIENT
    return (
      FUNCTIONS.get(owner)?.includes(name) === true &&
      declaration.kind === ts.SyntaxKind.FunctionDeclaration
    )
  }

  const givesPromise = (signature) =>
    types.isPromise((signature.getTarget() ?? signature).getReturnType())

  function givesAnyType({ call, isPromise, signature, value }) {
    if (call.arguments.length > 0) return false
    if (types.isAny(value) || types.isUnknown(value)) return true
    const present = checker.getNonNullableType(value)
    return signature
      .getTypeArguments()
      .some(
        (type) => checker.getNonNullableType(types.unwrapped(type, isPromise)).id === present.id,
      )
  }

  const typeOf = (node) => (node === undefined ? undefined : checker.getTypeAtLocation(node))

  function optionOf(call, name) {
    const options = typeOf(call.arguments[0])
    return options && checker.getTypeOfPropertyOfType(options, name)
  }

  function hasDecoder({ call, name }) {
    if (name === LINES) return types.isPresent(optionOf(call, 'decode'))
    return name === MESSAGE && types.isPresent(typeOf(call.arguments[1]))
  }

  function readToken({ call, name, signature }) {
    const [payload] = signature.getTypeArguments()
    const keepsPayload =
      name === VERIFY && call.typeArguments === undefined && types.isObject(optionOf(call, 'token'))
    return {
      isWrapper: true,
      isTyped: payload !== undefined && !keepsPayload && !types.isWithoutClaims(payload),
    }
  }

  function readLines(signature) {
    const [line] = signature.getTypeArguments()
    return { isWrapper: true, isTyped: line !== undefined && !types.isUnknown(line) }
  }

  function typesAtUseAndDeclaration(node) {
    const type = checker.getTypeAtLocation(node)
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined
    if (symbol == null) return [type]
    const declared = checker.getTypeOfSymbol(symbol)
    const canBeNothing = checker.getNonNullableType(type).id !== type.id
    return [type, canBeNothing ? declared : checker.getNonNullableType(declared)]
  }

  function copiedTypes(call) {
    const [text, ...others] = call.arguments
    if (text === undefined || others.length > 0) return []
    const inner = syntax.unwrap(text)
    if (!ts.isCallExpression(inner) || inner.arguments.length !== 1) return []
    const { declaration } = checker.getResolvedSignature(inner)
    return isMethodOfJSON(declaration, 'stringify')
      ? typesAtUseAndDeclaration(inner.arguments[0])
      : []
  }

  function readSource({ call, name }) {
    const signature = checker.getResolvedSignature(call)
    const { declaration } = signature
    const isPromise = givesPromise(signature)
    const value = types.unwrapped(checker.getTypeAtLocation(call), isPromise)
    const input = { call, isPromise, value }

    if (name === 'parse' && isMethodOfJSON(declaration, name)) {
      return { ...input, copied: copiedTypes(call) }
    }
    const isBody = name === 'json' && givesAnyType({ call, isPromise, signature, value })
    if (!isBody && !isListed(declaration, name)) return
    if (hasDecoder({ call, name })) return
    if (name === LINES) return { ...input, ...readLines(signature) }
    if (TOKENS.includes(name)) return { ...input, ...readToken({ call, name, signature }) }
    const written = (call.typeArguments ?? []).map((node) => checker.getTypeFromTypeNode(node))
    return { ...input, isTyped: written.some((argument) => !types.isUnknown(argument)) }
  }

  function findSources(source) {
    return collectCalls(source)
      .map(readSource)
      .filter((input) => input !== undefined)
  }

  return { findSources }
}
