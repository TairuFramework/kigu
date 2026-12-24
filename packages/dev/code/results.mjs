import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

import { closeAfter, IncompleteError } from './failures.mjs'

const RULE = 'ignored-result'
const ADVICE = 'use the result, or drop it with or() or recover()'
const CODE_LENGTH = 60
const CALL = 0
const RESULT_CLASSES = new Map([
  ['@sozai/result', ['OKResult', 'ErrorResult', 'AsyncResult']],
  ['@sozai/execution', ['Execution']],
])
const CLASS_NAMES = new Set([...RESULT_CLASSES.values()].flat())
const LIBRARY_CALLBACKS = new Map([
  ['addEventListener', 1],
  ['setInterval', 0],
  ['setTimeout', 0],
])

function createPackageNames() {
  const byFolder = new Map()
  const byPath = new Map()

  function ofFolder(folder) {
    if (byFolder.has(folder)) return byFolder.get(folder)

    const manifest = join(folder, 'package.json')
    const own = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).name : undefined
    const parent = dirname(folder)
    const name = own ?? (parent === folder ? undefined : ofFolder(parent))
    byFolder.set(folder, name)
    return name
  }

  return function packageName(path) {
    if (!byPath.has(path)) {
      byPath.set(path, ofFolder(dirname(existsSync(path) ? realpathSync(path) : path)))
    }
    return byPath.get(path)
  }
}

function createTypeRules({ checker, TypeFlags, packageName }) {
  const lossByType = new Map()

  function split(type, flags) {
    if (type.flags & flags) return type.getTypes().flatMap((part) => split(part, flags))
    if (!(type.flags & TypeFlags.Instantiable)) return [type]

    const constraint = checker.getBaseConstraintOfType(type)
    return constraint == null || constraint.id === type.id ? [] : split(constraint, flags)
  }

  const alternatives = (type) => split(type, TypeFlags.Union)
  const parts = (type) => split(type, TypeFlags.Union | TypeFlags.Intersection)

  function resultClass(type) {
    const symbol = type.getSymbol()
    if (symbol == null || !CLASS_NAMES.has(symbol.name)) return
    const declared = symbol.declarations.some(({ path }) =>
      RESULT_CLASSES.get(packageName(path))?.includes(symbol.name),
    )
    if (declared) return symbol.name
  }

  function partLosesResult(type, visited) {
    switch (resultClass(type)) {
      case 'AsyncResult':
      case 'Execution':
        return true
      case 'ErrorResult': {
        const failure = checker.getTypeArguments(type).at(-1)
        return failure == null || !(failure.flags & TypeFlags.Never)
      }
      case 'OKResult': {
        const value = checker.getTypeArguments(type).at(0)
        return value != null && findLoss(value, visited)
      }
    }
    if (!(type.flags & TypeFlags.Object)) return false
    const awaited = checker.getAwaitedType(type)
    return awaited != null && findLoss(awaited, visited)
  }

  function findLoss(type, visited) {
    if (visited.has(type.id)) return false
    visited.add(type.id)
    return parts(type).some((part) => {
      if (part.id !== type.id && visited.has(part.id)) return false
      visited.add(part.id)
      return partLosesResult(part, visited)
    })
  }

  function losesResult(type) {
    if (!lossByType.has(type.id)) lossByType.set(type.id, findLoss(type, new Set()))
    return lossByType.get(type.id)
  }

  const signaturesOf = (type) =>
    alternatives(type).map((part) => checker.getSignaturesOfType(part, CALL))
  const returnLosesResult = (signature) => losesResult(checker.getReturnTypeOfSignature(signature))
  const returnsResult = (type) => signaturesOf(type).flat().some(returnLosesResult)

  function isRequired(parameter) {
    const declaration = parameter.valueDeclaration?.resolve()
    if (declaration == null) return true
    return !declaration.dotDotDotToken && !checker.isOptionalParameter(declaration)
  }

  function accepts(wanted, given) {
    const target =
      wanted.flags & TypeFlags.TypeParameter ? checker.getBaseConstraintOfType(wanted) : wanted
    return target == null || checker.isTypeAssignableTo(given, target)
  }

  function canCall(expected, signature) {
    const count = expected.parameters.length
    const passed = expected.hasRestParameter ? Number.POSITIVE_INFINITY : count
    if (signature.getParameters().filter(isRequired).length > passed) return false

    const taken = signature.hasRestParameter
      ? Math.max(count, signature.parameters.length)
      : signature.parameters.length
    return Array.from({ length: Math.min(passed, taken) }, (_, index) => index).every((index) =>
      accepts(
        checker.getParameterType(signature, index),
        checker.getParameterType(expected, index),
      ),
    )
  }

  function losesWhenCalled(signatures, expected) {
    if (signatures.length === 1) return returnLosesResult(signatures[0])
    const called = signatures.find((signature) => canCall(expected, signature))
    return called === undefined
      ? signatures.length > 0 && signatures.every(returnLosesResult)
      : returnLosesResult(called)
  }

  function dropsValue(signature) {
    return alternatives(checker.getReturnTypeOfSignature(signature)).every((part) => {
      const value = part.flags & TypeFlags.Object ? checker.getAwaitedType(part) : part
      return value != null && (value.flags & TypeFlags.Void) !== 0
    })
  }

  function losesCallback(type, expected) {
    const targets = signaturesOf(expected).flat()
    if (targets.length === 0 || !targets.every(dropsValue)) return false
    return signaturesOf(type).some((signatures) =>
      targets.some((target) => losesWhenCalled(signatures, target)),
    )
  }

  function losesLibraryCallback(type, expected) {
    const targets = signaturesOf(expected).flat()
    return signaturesOf(type).some((signatures) =>
      targets.length === 0
        ? signatures.length > 0 && signatures.every(returnLosesResult)
        : targets.some((target) => losesWhenCalled(signatures, target)),
    )
  }

  function memberType(type, name) {
    const own = name === undefined ? undefined : checker.getTypeOfPropertyOfType(type, name)
    if (own != null) return own
    return checker.getIndexInfosOfType(type).find(({ keyType }) => keyType.flags & TypeFlags.String)
      ?.valueType
  }

  function isConstant(type) {
    return alternatives(type).every((part) => part.flags & TypeFlags.Unit)
  }

  function mayHave({ type, name, value }) {
    const member = memberType(type, name)
    return (
      member == null || alternatives(value).some((part) => checker.isTypeAssignableTo(part, member))
    )
  }

  function losesMember({ type, object, name, constants }) {
    const expected = alternatives(object)
      .filter((part) => constants.every((constant) => mayHave({ type: part, ...constant })))
      .map((part) => memberType(part, name))
      .filter((member) => member != null && checker.isTypeAssignableTo(type, member))
    return expected.length > 0 && expected.every((member) => losesCallback(type, member))
  }

  return {
    isConstant,
    losesCallback,
    losesLibraryCallback,
    losesMember,
    losesResult,
    returnsResult,
  }
}

function createSyntaxRules(ts) {
  const {
    AmpersandAmpersandToken,
    BarBarToken,
    CommaToken,
    EqualsToken,
    NullKeyword,
    QuestionQuestionToken,
    ThisKeyword,
  } = ts.SyntaxKind

  const isWrapper = (node) =>
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)

  const unwrap = (node) => (isWrapper(node) ? unwrap(node.expression) : node)

  const isAssignment = (node) =>
    ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)

  function fillsItself(node) {
    if (!ts.isBinaryExpression(node)) return false
    const { kind } = node.operatorToken
    if (kind !== BarBarToken && kind !== QuestionQuestionToken) return false
    const right = unwrap(node.right)
    return isAssignment(right) && right.left.getText() === unwrap(node.left).getText()
  }

  const isStored = (node) => isAssignment(node) || fillsItself(node)

  function outcomes(expression) {
    const node = unwrap(expression)
    if (fillsItself(node)) return [node]
    if (ts.isConditionalExpression(node)) {
      return [...outcomes(node.whenTrue), ...outcomes(node.whenFalse)]
    }
    if (ts.isBinaryExpression(node)) {
      switch (node.operatorToken.kind) {
        case BarBarToken:
        case QuestionQuestionToken:
          return [...outcomes(node.left), ...outcomes(node.right)]
        case AmpersandAmpersandToken:
        case CommaToken:
          return outcomes(node.right)
      }
    }
    return [node]
  }

  function isHeld(expression) {
    const node = unwrap(expression)
    if (ts.isAsExpression(node) || ts.isTypeAssertion(node)) return isHeld(node.expression)
    return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
      ? isHeld(node.expression)
      : ts.isIdentifier(node) || node.kind === ThisKeyword
  }

  const isNothing = (node) =>
    node.kind === NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined')

  function catchHandler(name, args) {
    if (name === 'catch' && args.length === 1) return args[0]
    if (name === 'then' && args.length === 2 && isNothing(args[0])) return args[1]
  }

  function catchCall(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return
    const { name, expression } = node.expression
    const handler = catchHandler(name.text, node.arguments)
    if (handler !== undefined) return { promise: expression, handler }
  }

  function libraryCallback(call) {
    const callee = unwrap(call.expression)
    const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee
    return ts.isIdentifier(name) ? call.arguments?.[LIBRARY_CALLBACKS.get(name.text)] : undefined
  }

  function handlerProperty(node) {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== EqualsToken) return
    const target = unwrap(node.left)
    const name = ts.isPropertyAccessExpression(target) ? target.name : target
    if (ts.isIdentifier(name) && name.text.startsWith('on')) return name
  }

  function returned(node) {
    if (!ts.isBlock(node.body)) return outcomes(node.body)
    const found = []
    function visit(child) {
      if (ts.isFunctionLike(child)) return
      if (ts.isReturnStatement(child) && child.expression) found.push(...outcomes(child.expression))
      child.forEachChild(visit)
    }
    node.body.forEachChild(visit)
    return found
  }

  return {
    catchCall,
    handlerProperty,
    isHeld,
    isStored,
    libraryCallback,
    outcomes,
    returned,
    unwrap,
  }
}

function collectCandidates({ source, syntax, ts }) {
  const dropped = []
  const callbacks = []
  const drop = (node) => dropped.push(...syntax.outcomes(node))
  const pass = (expression, library) => {
    for (const node of syntax.outcomes(expression)) callbacks.push({ node, library })
  }

  function visit(node) {
    if (ts.isExpressionStatement(node) || ts.isVoidExpression(node)) drop(node.expression)
    else if (ts.isForStatement(node)) {
      if (node.initializer && !ts.isVariableDeclarationList(node.initializer)) {
        drop(node.initializer)
      }
      if (node.incrementor) drop(node.incrementor)
    } else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.CommaToken) drop(node.left)
      const property = syntax.handlerProperty(node)
      if (property) pass(node.right, { property })
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callback = syntax.libraryCallback(node)
      node.arguments?.forEach((argument) => {
        pass(argument, argument === callback ? { call: node } : undefined)
      })
    } else if (ts.isJsxExpression(node)) {
      if (node.expression) pass(node.expression)
    } else if (ts.isVariableDeclaration(node)) {
      if (node.type && node.initializer) pass(node.initializer)
    } else if (ts.isPropertyAssignment(node)) pass(node.initializer)
    else if (ts.isShorthandPropertyAssignment(node)) callbacks.push({ node: node.name })
    else if (ts.isMethodDeclaration(node) && ts.isObjectLiteralExpression(node.parent)) {
      callbacks.push({ node })
    }
    node.forEachChild(visit)
  }

  visit(source)
  return { dropped, callbacks }
}

function findIgnored({ checker, isLibrary, source, syntax, ts, types }) {
  const { dropped, callbacks } = collectCandidates({ source, syntax, ts })
  const typesOf = (nodes) => (nodes.length === 0 ? [] : checker.getTypeAtLocation(nodes))

  function staysHeld(expression) {
    const node = syntax.unwrap(expression)
    if (syntax.isStored(node)) return true
    if (ts.isAwaitExpression(node)) return staysHeld(node.expression)
    const call = syntax.catchCall(node)
    if (call === undefined || !syntax.isHeld(call.promise)) return false
    return !types.returnsResult(checker.getTypeAtLocation(call.handler))
  }

  function catchesResult(expression) {
    const node = syntax.unwrap(expression)
    if (ts.isAwaitExpression(node)) return catchesResult(node.expression)
    const call = syntax.catchCall(node)
    return call !== undefined && types.losesResult(checker.getTypeAtLocation(call.promise))
  }

  function lost(nodes) {
    const nodeTypes = typesOf(nodes)
    return nodes.filter(
      (node, index) =>
        (types.losesResult(nodeTypes[index]) || catchesResult(node)) && !staysHeld(node),
    )
  }

  function constantsOf(object, except) {
    const properties = object.properties.filter(
      (property) =>
        property !== except &&
        property.name?.text !== undefined &&
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)),
    )
    const values = typesOf(properties.map((property) => property.initializer ?? property.name))
    return properties
      .map((property, index) => ({ name: property.name.text, value: values[index] }))
      .filter(({ value }) => types.isConstant(value))
  }

  function isLostMember(property, type) {
    const object = checker.getContextualType(property.parent)
    if (object == null) return false
    const constants = constantsOf(property.parent, property)
    return types.losesMember({ type, object, name: property.name.text, constants })
  }

  function isInLibrary({ call, property }) {
    const declarations = call
      ? [checker.getResolvedSignature(call)?.declaration]
      : checker.getSymbolAtLocation(property)?.declarations
    return declarations?.some((declaration) => declaration && isLibrary(declaration.path)) ?? false
  }

  function callerDropsResult({ node, library }, type) {
    if (ts.isMethodDeclaration(node)) return isLostMember(node, type)
    if (ts.isShorthandPropertyAssignment(node.parent)) return isLostMember(node.parent, type)

    const inLibrary = library !== undefined && isInLibrary(library)
    if (library?.property && !inLibrary) return false
    const expected = checker.getContextualType(node)
    if (expected == null) return false
    return inLibrary
      ? types.losesLibraryCallback(type, expected)
      : types.losesCallback(type, expected)
  }

  function returnsOnlyHeld(node) {
    if (!node.body) return false
    const returned = syntax.returned(node)
    return returned.some(staysHeld) && lost(returned).length === 0
  }

  function isLostCallback(callback, type) {
    return (
      types.returnsResult(type) &&
      callerDropsResult(callback, type) &&
      !returnsOnlyHeld(callback.node)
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
  const types = createTypeRules({ checker, TypeFlags, packageName })
  const isLibrary = (path) => program.getSourceFileMetadataByPath(path)?.isDefaultLibrary === true
  for (const file of files) {
    const source = program.getSourceFile(file)
    if (source === undefined)
      throw new Error(`${config} has no content for ${file}, check that the file is readable`)
    for (const node of findIgnored({ checker, isLibrary, source, syntax, ts, types })) {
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
