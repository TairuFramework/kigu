import { resolve } from 'node:path'
import {
  createScanner,
  isJsxAttribute,
  isJsxExpression,
  SyntaxKind as K,
  LanguageVariant,
} from 'typescript/ast'
import { API } from 'typescript/sync'

let api

export function compiler() {
  api ??= new API()
  return api
}

export function closeCompiler() {
  api?.close()
  api = undefined
}

export function parseJS(path, text) {
  return compiler().createSourceFile(resolve(path), text).sourceFile
}

export function scanJS(path, text) {
  const source = parseJS(path, text)
  const specials = new Map()
  const containers = []
  function visit(node) {
    if (
      [
        K.RegularExpressionLiteral,
        K.TemplateMiddle,
        K.TemplateTail,
        K.JsxText,
        K.JsxTextAllWhiteSpaces,
      ].includes(node.kind)
    ) {
      specials.set(
        node.kind === K.JsxText || node.kind === K.JsxTextAllWhiteSpaces
          ? node.pos
          : node.getStart(source),
        node,
      )
    }
    if (isJsxAttribute(node) && node.initializer?.kind === K.StringLiteral)
      specials.set(node.initializer.getStart(source), node.initializer)
    if (isJsxExpression(node) && !node.expression)
      containers.push({ start: node.getStart(source), end: node.end })
    for (const child of node.getChildren(source)) visit(child)
  }
  visit(source)
  const scanner = createScanner(
    false,
    /\.[jt]sx$/.test(path) ? LanguageVariant.JSX : LanguageVariant.Standard,
    text,
  )
  const comments = []
  while (scanner.getTokenEnd() < text.length) {
    const before = scanner.getTokenEnd()
    const special = specials.get(before)
    if (special?.kind === K.JsxText || special?.kind === K.JsxTextAllWhiteSpaces) {
      scanner.resetTokenState(special.end)
      continue
    }
    let token = scanner.scan()
    const start = scanner.getTokenStart()
    const node = specials.get(start)
    if (node?.kind === K.StringLiteral) {
      scanner.resetTokenState(node.end)
      continue
    }
    if (node?.kind === K.RegularExpressionLiteral) token = scanner.reScanSlashToken()
    if (node?.kind === K.TemplateMiddle || node?.kind === K.TemplateTail)
      token = scanner.reScanTemplateToken(false)
    if (token === K.SingleLineCommentTrivia || token === K.MultiLineCommentTrivia) {
      comments.push({ start, end: scanner.getTokenEnd() })
    }
    if (scanner.getTokenEnd() <= before) throw new Error(`${path}: scanner made no progress`)
  }
  return { comments, containers }
}
