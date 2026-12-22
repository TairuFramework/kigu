import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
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
    'packages/a/src/error-registry.ts': registry("EK01: 'internal'"),
    'packages/a/src/x.ts': "const values = ['XX02', 'DENIED', 'EK023', 'AEK02', 'EK02z']",
  })
  put(root, { path: 'apps/a/src/x.ts', text: "'EK02'" })
  expect(run(root, 'check').status).toBe(0)
})

test.each([
  "const codes = { KB07: 'denied' }",
  'const codes = { KB07 }',
  'codes.KB07',
  'type Codes = { KB07: string }',
  'enum Codes { KB07 }',
  'const { KB07 } = codes',
  'const { KB07: x } = codes',
  'type T = Codes.KB07',
  'let t: typeof codes.KB07',
  "const code = 'KB07:' + reason",
  ...['KB07:', 'KB07'].map((head) => `const code = \`${head}\${reason}\``),
])('rejects a literal code in %s', (source) => {
  const root = repo({ 'error-codes.json': config([]), 'packages/a/src/x.ts': source })
  const result = run(root, 'check')
  expect(result.status).toBe(1)
  expect(result.err).toContain('packages/a/src/x.ts:1 literal error code KB07')
  expect(result.err.trim().split('\n')).toHaveLength(1)
})

test.each([
  [`if c == '"' { "KB07" }`, 1],
  ['let s = "first\nsecond"; let code = "KB07";', 2],
  [String.raw`if c == '\"' { "KB07" }`, 1],
  [`fn code<'a>() -> &'a str { "KB07" }`, 1],
  ['let code = "KB07:";', 1],
])('finds a Rust code in %s', (source, line) => {
  const root = repo({ 'error-codes.json': config([]), 'crates/a/src/lib.rs': source })
  const result = run(root, 'check')
  expect(result.status).toBe(1)
  expect(result.err).toContain(`crates/a/src/lib.rs:${line} literal error code KB07`)
})

test.each([
  [2],
  [40],
  [41],
  [40, ['studio/[ab]/**/*.ts', 'native/**/*.rs']],
  [2, ['studio/**/*.ts', 'a'.repeat(90)]],
])('update matches Biome for reasons of length %i and extraSources %j', (length, extraSources) => {
  const reasons = ['A'.repeat(length), 'B'.repeat(length)]
  const root = repo({
    'error-codes.json': JSON.stringify({
      namespace: 'EK',
      public: [],
      extraSources,
    }),
    'packages/a/src/error-registry.ts': registry(
      reasons.map((name) => `${name}: { category: 'denied', public: true }`).join(', '),
    ),
  })
  expect(run(root, 'update').status).toBe(0)

  const output = readFileSync(join(root, 'error-codes.json'), 'utf8')
  const biome = fileURLToPath(import.meta.resolve('@biomejs/biome/bin/biome'))
  const formatted = spawnSync(
    process.execPath,
    [biome, 'format', '--stdin-file-path=error-codes.json'],
    {
      cwd: resolve(import.meta.dirname, '../../..'),
      encoding: 'utf8',
      input: output,
    },
  )
  expect(formatted.status, formatted.stderr).toBe(0)
  expect(output).toBe(formatted.stdout)
})

test.each(['x.ts', 'error-registry.ts'])('rejects a renamed defineErrors import in %s', (file) => {
  const root = repo({
    'error-codes.json': config([]),
    [`packages/a/src/${file}`]: "import { defineErrors as d } from '@sozai/error'",
  })
  const result = run(root, 'check')
  expect(result.status).toBe(1)
  expect(result.err).toContain('do not rename defineErrors')
})

test('checks embedded codes across source globs and registry statements', () => {
  const expression = 'x'
  const root = repo({
    'error-codes.json': JSON.stringify({
      namespace: 'EK',
      public: [],
      extraSources: ['studio/src/**/*.ts', 'packages/native-core/rust/**/*.rs'],
    }),
    'studio/src/view.ts': "const text = 'failed (EK01)'",
    'packages/native-core/rust/lib.rs': 'let text = r#"failure\n_EK02!"#;',
    'packages/a/src/error-registry.ts': "const code = 'EK03'",
    'apps/b/src/x.ts': `const value = \`a EK04 \${${expression}} EK05 \${y} EK06\`\nconst re = /^(EK07|EK08)$/`,
  })

  const result = run(root, 'check')

  expect(result.err.match(/EK\d\d/g)?.sort()).toEqual([
    'EK01',
    'EK02',
    'EK03',
    'EK04',
    'EK05',
    'EK06',
    'EK07',
    'EK08',
  ])
})

test('checks codes outside the registry value arguments', () => {
  const root = repo({
    'error-codes.json': config([]),
    'packages/a/src/error-registry.ts':
      "defineErrors<{ EK07: 'limited' }>('EK', { EK07: 'limited' })",
  })

  expect(run(root, 'check').err).toBe(
    'packages/a/src/error-registry.ts:1 literal error code EK07\n',
  )
})

test('finds whole codes after TypeScript escapes', () => {
  const root = repo({
    'error-codes.json': config([]),
    'packages/a/src/x.ts': String.raw`const re = /\bEK01\b/
const other = new RegExp('\\bEK07\\b')
const ignored = /\bXEK01|\bEK011/`,
  })

  expect(run(root, 'check').err.trim().split('\n')).toEqual([
    'packages/a/src/x.ts:1 literal error code EK01',
    'packages/a/src/x.ts:2 literal error code EK07',
  ])
})

test('finds whole codes after Rust escapes and preserves line numbers', () => {
  const root = repo({
    'error-codes.json': config([]),
    'crates/a/src/lib.rs': String.raw`let a = "failed\nEK01";
let b = r"\bEK02\b";
let c = "XEK01 EK011\
EK03";`,
  })

  expect(run(root, 'check').err.trim().split('\n')).toEqual([
    'crates/a/src/lib.rs:1 literal error code EK01',
    'crates/a/src/lib.rs:2 literal error code EK02',
    'crates/a/src/lib.rs:4 literal error code EK03',
  ])
})

test('skips nested Rust comments until the outer comment closes', () => {
  const root = repo({
    'error-codes.json': config([]),
    'crates/a/src/lib.rs': '/* /* inner */ "EK01" */ let s = "EK02";',
  })

  expect(run(root, 'check').err).toBe('crates/a/src/lib.rs:1 literal error code EK02\n')
})
