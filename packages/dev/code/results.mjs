import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

const RULE = 'ignored-result'
const ADVICE = 'use the result, or drop it with or() or recover()'
const CODE_LENGTH = 60
const CALL = 0
const RESULT_CLASSES = new Map([
  ['@sozai/result', ['OKResult', 'ErrorResult', 'AsyncResult']],
  ['@sozai/execution', ['Execution']],
])
const CLASS_NAMES = new Set([...RESULT_CLASSES.values()].flat())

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

  function memberTypes(type, name) {
    return alternatives(type).flatMap((part) => {
      const own = name === undefined ? undefined : checker.getTypeOfPropertyOfType(part, name)
      if (own != null) return [own]
      return checker
        .getIndexInfosOfType(part)
        .filter(({ keyType }) => keyType.flags & TypeFlags.String)
        .map(({ valueType }) => valueType)
    })
  }

  return { losesCallback, losesResult, memberTypes, returnsResult }
}

function createSyntaxRules(ts) {
  const { AmpersandAmpersandToken, BarBarToken, CommaToken, QuestionQuestionToken, ThisKeyword } =
    ts.SyntaxKind

  const isWrapper = (node) =>
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)

  const unwrap = (node) => (isWrapper(node) ? unwrap(node.expression) : node)

  function outcomes(expression) {
    const node = unwrap(expression)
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
    return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
      ? isHeld(node.expression)
      : ts.isIdentifier(node) || node.kind === ThisKeyword
  }

  const isAssignment = (node) =>
    ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)

  function catchCall(node) {
    if (!ts.isCallExpression(node) || node.arguments.length !== 1) return
    const { expression } = node
    if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== 'catch') return
    return { promise: expression.expression, handler: node.arguments[0] }
  }

  return { catchCall, isAssignment, isHeld, outcomes, unwrap }
}

function collectCandidates({ source, syntax, ts }) {
  const dropped = []
  const callbacks = []
  const drop = (node) => dropped.push(...syntax.outcomes(node))
  const pass = (node) => callbacks.push(...syntax.outcomes(node))

  function visit(node) {
    if (ts.isExpressionStatement(node) || ts.isVoidExpression(node)) drop(node.expression)
    else if (ts.isForStatement(node)) {
      if (node.initializer && !ts.isVariableDeclarationList(node.initializer)) {
        drop(node.initializer)
      }
      if (node.incrementor) drop(node.incrementor)
    } else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.CommaToken) drop(node.left)
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      node.arguments?.forEach(pass)
    } else if (ts.isJsxExpression(node)) {
      if (node.expression) pass(node.expression)
    } else if (ts.isVariableDeclaration(node)) {
      if (node.type && node.initializer) pass(node.initializer)
    } else if (ts.isPropertyAssignment(node)) pass(node.initializer)
    else if (ts.isShorthandPropertyAssignment(node)) callbacks.push(node.name)
    else if (ts.isMethodDeclaration(node) && ts.isObjectLiteralExpression(node.parent)) {
      callbacks.push(node)
    }
    node.forEachChild(visit)
  }

  visit(source)
  return { dropped, callbacks }
}

function findIgnored({ checker, source, syntax, ts, types }) {
  const { dropped, callbacks } = collectCandidates({ source, syntax, ts })
  const typesOf = (nodes) => (nodes.length === 0 ? [] : checker.getTypeAtLocation(nodes))

  function staysHeld(expression) {
    const node = syntax.unwrap(expression)
    if (syntax.isAssignment(node)) return true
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

  function expectedTypes(node) {
    const isMethod = ts.isMethodDeclaration(node)
    if (!isMethod && !ts.isShorthandPropertyAssignment(node.parent)) {
      return [checker.getContextualType(node)].filter((type) => type != null)
    }
    const { name, parent } = isMethod ? node : node.parent
    const object = checker.getContextualType(parent)
    return object == null ? [] : types.memberTypes(object, name.text)
  }

  function isLostCallback(node, type) {
    if (!types.returnsResult(type)) return false
    if (!expectedTypes(node).some((expected) => types.losesCallback(type, expected))) return false
    if (!ts.isArrowFunction(node) || ts.isBlock(node.body)) return true
    return lost(syntax.outcomes(node.body)).length > 0
  }

  const callbackTypes = typesOf(callbacks)
  return [
    ...lost(dropped),
    ...callbacks.filter((node, index) => isLostCallback(node, callbackTypes[index])),
  ]
}

function describe(node, source) {
  const code = node.getText(source).replace(/\s+/g, ' ')
  return `${[...code].slice(0, CODE_LENGTH).join('')}: ${ADVICE}`
}

function checkProject({ api, compiler, config, files, packageName, report }) {
  const { TypeFlags, ts } = compiler
  const snapshot = api.createSnapshot({ openProjects: [config] })
  try {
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
    for (const file of files) {
      const source = program.getSourceFile(file)
      if (source === undefined)
        throw new Error(`${config} has no content for ${file}, check that the file is readable`)
      for (const node of findIgnored({ checker, source, syntax, ts, types })) {
        report({ file, node, source })
      }
    }
  } finally {
    snapshot.dispose()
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

  for (const [config, files] of projects) {
    checkProject({ api, compiler, config, files, packageName, report })
  }
  return [...found.values()]
    .sort((a, b) => a.finding.file.localeCompare(b.finding.file) || a.start - b.start)
    .map(({ finding }) => finding)
}
