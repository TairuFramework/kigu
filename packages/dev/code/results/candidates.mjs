export function collectCandidates({ source, syntax, ts }) {
  const dropped = []
  const callbacks = []
  const drop = (node) => dropped.push(...syntax.outcomes(node))
  const pass = (expression, library) => {
    for (const node of syntax.outcomes(expression))
      callbacks.push({ node, library, use: expression })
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
