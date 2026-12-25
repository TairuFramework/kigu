const LIBRARY_CALLBACKS = new Map([
  ['addEventListener', 1],
  ['setInterval', 0],
  ['setTimeout', 0],
])

export function createSyntaxRules(ts) {
  const {
    AmpersandAmpersandToken,
    BarBarToken,
    CommaToken,
    EqualsToken,
    NullKeyword,
    QuestionQuestionToken,
    ThisKeyword,
  } = ts.SyntaxKind

  const isConstAssertion = (node) =>
    (ts.isAsExpression(node) || ts.isTypeAssertion(node)) && ts.isConstTypeReference(node.type)

  const isWrapper = (node) =>
    isConstAssertion(node) ||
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

  const isCast = (node) => ts.isAsExpression(node) || ts.isTypeAssertion(node)

  function unwrapCast(expression) {
    const node = unwrap(expression)
    return isCast(node) ? unwrapCast(node.expression) : node
  }

  function givesValueOf(parent, node) {
    if (isWrapper(parent)) return true
    if (ts.isConditionalExpression(parent)) return parent.condition !== node
    if (!ts.isBinaryExpression(parent)) return false
    const { kind } = parent.operatorToken
    if (kind === BarBarToken || kind === QuestionQuestionToken) return true
    return parent.right === node && (kind === AmpersandAmpersandToken || kind === CommaToken)
  }

  function placeOfUse(expression) {
    let node = expression
    let constrained = false
    while (givesValueOf(node.parent, node)) {
      node = node.parent
      constrained ||= ts.isSatisfiesExpression(node)
    }
    return { node, constrained }
  }

  function isConstrained(expression) {
    const { node, constrained } = placeOfUse(expression)
    if (constrained) return true
    const { parent } = node
    if (ts.isPropertyAssignment(parent)) return isConstrained(parent.parent)
    return ts.isArrayLiteralExpression(parent) && isConstrained(parent)
  }

  function isHeld(expression) {
    const node = unwrapCast(expression)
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
    isCast,
    isConstrained,
    isHeld,
    isNothing,
    isStored,
    libraryCallback,
    outcomes,
    placeOfUse,
    returned,
    unwrap,
    unwrapCast,
  }
}
