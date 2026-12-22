import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, expect, test } from 'vitest'

const cli = resolve(import.meta.dirname, '../check-error-codes.mjs')
const roots = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'kigu-error-codes-'))
  roots.push(root)
  spawnSync('git', ['init', '-q', root])
  for (const [path, text] of Object.entries(files)) put(root, { path, text })
  spawnSync('git', ['-C', root, 'add', '.'])
  return root
}

function put(root, { path, text }) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

function run(root, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args, '--root', root], { encoding: 'utf8' })
  return { status: result.status, out: result.stdout, err: result.stderr }
}

const registry = (body) => `export const E = defineErrors('EK', { ${body} })\n`
const config = (reasons) => JSON.stringify({ namespace: 'EK', public: reasons })

test('passes when registries, literals and the public list agree', () => {
  const root = repo({
    'error-codes.json': config(['DENIED']),
    'packages/a/src/error-registry.ts': registry(
      "DENIED: { category: 'denied', public: true }, FAILED: 'internal'",
    ),
  })
  expect(run(root, 'check').status).toBe(0)
})

test.each([
  ['literal error code', { 'packages/a/src/x.ts': "export const c = 'EK02'" }],
  ['literal error code', { 'packages/a/src/deep/x.ts': "export const c = 'KB15:MISSING'" }],
  ['literal error code', { 'crates/a/src/lib.rs': 'const C: &str = "KB07";' }],
  ['outside error-registry.ts', { 'packages/a/src/x.ts': registry("A: 'internal'") }],
  ['must be literal', { 'packages/a/src/error-registry.ts': 'defineErrors(ns, reasons)' }],
  [
    'public reasons changed',
    {
      'packages/a/src/error-registry.ts': registry("A: { category: 'denied', public: true }"),
    },
  ],
  [
    'duplicate reason',
    {
      'packages/a/src/error-registry.ts': registry("A: 'internal'"),
      'packages/b/src/error-registry.ts': registry("A: 'internal'"),
    },
  ],
])('fails with %s', (message, files) => {
  const result = run(repo({ 'error-codes.json': config([]), ...files }), 'check')
  expect(result.status).toBe(1)
  expect(result.err).toContain(message)
})

test('ignores codes in test files', () => {
  const root = repo({ 'error-codes.json': config([]), 'packages/a/test/x.test.ts': "'EK02'" })
  expect(run(root, 'check').status).toBe(0)
})

test('update writes the sorted public list', () => {
  const root = repo({
    'error-codes.json': config([]),
    'packages/a/src/error-registry.ts': registry(
      "B: { category: 'denied', public: true }, A: { category: 'denied', public: true }",
    ),
  })
  expect(run(root, 'update').status).toBe(0)
  expect(JSON.parse(readFileSync(join(root, 'error-codes.json'), 'utf8')).public).toEqual([
    'A',
    'B',
  ])
})

test.each([
  [{}, 'missing'],
  [{ 'error-codes.json': '{' }, 'invalid JSON'],
  [{ 'error-codes.json': 'null' }, 'namespace'],
  [{ 'error-codes.json': '{"namespace":"XX","public":[]}' }, 'namespace'],
  [{ 'error-codes.json': config([42]) }, 'public'],
  [{ 'error-codes.json': config('DENIED') }, 'public'],
])('rejects invalid configuration %j', (files, message) => {
  const result = run(repo(files), 'check')
  expect(result.status).toBe(1)
  expect(result.err).toContain('error-codes.json:1 ')
  expect(result.err).toContain(message)
})

test.each([
  ["defineErrors('KB', {})", 'namespace'],
  [registry("A: 'internal', A: 'denied'"), 'duplicate reason'],
  [registry('...other'), 'must be literal'],
  [registry("A: { category: 'denied', public: flag }"), 'must be literal'],
  [registry('A: category'), 'must be literal'],
  [registry("bad: 'internal'"), 'UPPER_SNAKE'],
])('refuses to update an invalid registry %s', (source, message) => {
  const root = repo({
    'error-codes.json': config(['OLD']),
    'apps/a/src/deep/error-registry.ts': source,
  })
  const result = run(root, 'update')
  expect(result.status).toBe(1)
  expect(result.err).toContain(message)
  expect(readFileSync(join(root, 'error-codes.json'), 'utf8')).toBe(config(['OLD']))
})

test('reports each literal with its source line', () => {
  const root = repo({
    'error-codes.json': config([]),
    'apps/a/src/view.tsx': "\nconst a = 'YS00'\nconst b = `SZ99:BAD`",
  })
  const result = run(root, 'check')
  expect(result.status).toBe(1)
  expect(result.err).toContain('apps/a/src/view.tsx:2 literal error code')
  expect(result.err).toContain('apps/a/src/view.tsx:3 literal error code')
})

test('allows registry literals, unrelated strings and untracked files', () => {
  const root = repo({
    'error-codes.json': config([]),
    'crates/a/src/deep/error_registry.rs': 'const C: &str = "KB04";',
    'packages/a/src/error-registry.ts': "const code = 'EK01'",
    'packages/a/src/x.ts': "const values = ['XX02', 'DENIED', 'EK023']",
  })
  put(root, { path: 'apps/a/src/x.ts', text: "'EK02'" })
  expect(run(root, 'check').status).toBe(0)
})
