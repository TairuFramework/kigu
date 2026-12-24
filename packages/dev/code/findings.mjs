import { relative, sep } from 'node:path'

export const TYPE_ERROR = 'type-error'
export const TSCONFIG_ERROR = 'typescript/tsconfig-error'
export const NO_PROJECT = 'no-project'
export const HIDING_RULES = [TYPE_ERROR, TSCONFIG_ERROR, NO_PROJECT]

export function relativePath(root, path) {
  return relative(root, path).split(sep).join('/')
}

export function byPlace(a, b) {
  return (
    a.file.localeCompare(b.file) || a.line - b.line || (a.rule ?? '').localeCompare(b.rule ?? '')
  )
}
