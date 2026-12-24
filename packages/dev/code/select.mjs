import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, matchesGlob, parse, relative, resolve, sep } from 'node:path'

const DEFAULTS = ['packages/*/src', 'apps/*/src']
const SOURCE = /\.(?:ts|tsx|mts|cts)$/
const LEFT_OUT = /\.(?:test|stories)\.|\.gen\.tsx?$|\.d\.(?:[^.]+\.)?[cm]?ts$/
const PATTERN = /[*?[{(]/
const SKIPPED_FOLDERS = ['__generated__', 'node_modules']

function isSource(root, file) {
  const name = basename(file)
  if (!SOURCE.test(name) || LEFT_OUT.test(name)) return false
  return !relative(root, file)
    .split(sep)
    .some((segment) => SKIPPED_FOLDERS.includes(segment))
}

function statPath(path) {
  return statSync(path, { throwIfNoEntry: false })
}

function* list(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (SKIPPED_FOLDERS.includes(entry.name)) continue

    const path = join(folder, entry.name)
    const target = entry.isSymbolicLink() ? statPath(path) : entry
    if (target) yield { name: entry.name, path, isFolder: target.isDirectory() }
  }
}

function* walk(folder, parents = new Set()) {
  const real = realpathSync(folder)
  if (parents.has(real)) return

  parents.add(real)
  for (const { path, isFolder } of list(folder)) {
    if (isFolder) yield* walk(path, parents)
    else yield path
  }
  parents.delete(real)
}

function* match(path, segments, parents = new Set()) {
  if (segments.length === 0) {
    yield path
    return
  }
  if (!statPath(path)?.isDirectory()) return

  const [segment, ...rest] = segments
  if (segment === '**') {
    const real = realpathSync(path)
    if (parents.has(real)) return

    yield* match(path, rest)
    parents.add(real)
    for (const child of list(path)) {
      if (child.isFolder && !child.name.startsWith('.')) {
        yield* match(child.path, segments, parents)
      }
    }
    parents.delete(real)
  } else {
    if (existsSync(join(path, segment))) yield* match(join(path, segment), rest)
    if (!PATTERN.test(segment)) return

    for (const child of list(path)) {
      if (matchesGlob(child.name, segment)) yield* match(child.path, rest)
    }
  }
}

function expand(root, entry) {
  const base = isAbsolute(entry) ? parse(entry).root : root
  const segments = entry.slice(isAbsolute(entry) ? base.length : 0).split('/')
  return [...match(base, segments.filter(Boolean))]
    .flatMap((found) => (statPath(found)?.isDirectory() ? [...walk(found)] : [found]))
    .filter((file) => statPath(file)?.isFile() && isSource(root, file))
}

export function isInside(root, path) {
  return relative(root, path).split(sep)[0] !== '..'
}

function* prefixes(path) {
  const segments = path.split(sep)
  for (let count = 1; count <= segments.length; count++) {
    const prefix = segments.slice(0, count).join(sep) || sep
    if (!existsSync(prefix)) return
    yield prefix
  }
}

function hasGlobBefore(realRoot, path) {
  const existing = [...prefixes(path)].at(-1)
  const next = relative(existing, path).split(sep)[0]
  return PATTERN.test(next) && isInside(realpathSync(existing), realRoot)
}

function onRealRoot({ entry, root, realRoot }) {
  if (!isAbsolute(entry) && isInside(realRoot, join(realRoot, entry))) return entry

  const path = resolve(realRoot, entry)
  for (const prefix of prefixes(path)) {
    const real = realpathSync(prefix)
    if (isInside(realRoot, real)) return join(real, relative(prefix, path))
  }
  if (hasGlobBefore(realRoot, path)) {
    throw new Error(
      `"${entry}" has a glob before the root ${root}. Write the path up to the root without a glob`,
    )
  }
  throw new Error(
    `"${entry}" is outside the root ${root}. Give a path inside it, or set --root to the repo of this path`,
  )
}

export function selectFiles({ root, paths = [], also = [] }) {
  const realRoot = realpathSync(root)
  const given = [...paths, ...also]
  const entries = paths.length === 0 ? [...DEFAULTS, ...also] : given
  const files = new Set()
  for (const entry of entries) {
    const found = expand(realRoot, onRealRoot({ entry, root, realRoot }))
    if (found.length === 0 && given.includes(entry)) {
      throw new Error(
        `No source files in "${entry}". Give a folder, a file or a glob with .ts, .tsx, .mts or .cts files that are not left out`,
      )
    }
    for (const file of found) files.add(file)
  }
  return [...files].sort()
}
