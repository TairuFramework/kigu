import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { API } from 'typescript/sync'
import { afterEach, expect, test } from 'vitest'

const cli = resolve(import.meta.dirname, '../check-comments.mjs')
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'kigu-comments-'))
  roots.push(root)
  spawnSync('git', ['init', '-q', root])
  for (const [path, text] of Object.entries(files)) put(root, path, text)
  spawnSync('git', ['-C', root, 'add', '.'])
  return root
}
function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
function run(root, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args, '--root', root], { encoding: 'utf8' })
  return { status: result.status, out: result.stdout, err: result.stderr }
}
function counts(root, ...paths) {
  const result = run(root, 'count', ...paths, '--json')
  expect(result.err).toBe('')
  expect(result.status).toBe(0)
  return JSON.parse(result.out)
}

test('list JSON reports exact comment text and inclusive source lines without modifying files', () => {
  const source = 'const label = "🦀"; // trailing  \r\n  /* first\r\n   second */\r\n// last'
  const root = repo({ 'src/a.ts': source, 'empty.js': 'const x = 1;\n' })
  const result = run(root, 'list', '--json')
  expect(result.status).toBe(0)
  expect(result.err).toBe('')
  expect(JSON.parse(result.out)).toEqual({
    comments: [
      { file: 'src/a.ts', line: 1, endLine: 1, text: '// trailing  ' },
      { file: 'src/a.ts', line: 2, endLine: 3, text: '/* first\r\n   second */' },
      { file: 'src/a.ts', line: 4, endLine: 4, text: '// last' },
    ],
  })
  expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe(source)
})

test('list excludes tool directives and configured allowlisted comments', () => {
  const root = repo({
    'comments-baseline.json': JSON.stringify({ allow: ['KEEP'] }),
    'a.tsx':
      '// @ts-expect-error\n// KEEP this\nconst x = <div>{/* biome-ignore lint: reason */}{/* remove */}</div>;\n',
    'b.rs': '// SAFETY: checked\n/// ```rust\n/// assert!(true);\n/// ```\n// remove\n',
  })
  const result = run(root, 'list', '--json')
  expect(result.status).toBe(0)
  expect(JSON.parse(result.out)).toEqual({
    comments: [
      { file: 'a.tsx', line: 3, endLine: 3, text: '/* remove */' },
      { file: 'b.rs', line: 5, endLine: 5, text: '// remove' },
    ],
  })
})

test('list narrows to files and directories without matching sibling prefixes', () => {
  const root = repo({
    'src/a.ts': '// a\n',
    'src/b.ts': '// b\n',
    'src-other/c.ts': '// c\n',
    'other/d.ts': '// d\n',
  })
  const result = run(root, 'list', 'src', 'other/d.ts', '--json')
  expect(result.status).toBe(0)
  expect(JSON.parse(result.out).comments.map((comment) => comment.file)).toEqual([
    'other/d.ts',
    'src/a.ts',
    'src/b.ts',
  ])
  const empty = run(root, 'list', 'missing', '--json')
  expect(empty.status).toBe(0)
  expect(JSON.parse(empty.out)).toEqual({ comments: [] })
  expect(run(root, 'list', '../outside').status).toBe(1)
})

test('list text output includes file, line, endLine and verbatim multiline text', () => {
  const root = repo({ 'a.ts': '\n/* first\n  second */\n// last\n' })
  const result = run(root, 'list')
  expect(result.status).toBe(0)
  expect(result.err).toBe('')
  expect(result.out).toBe('a.ts:2:3: /* first\n  second */\na.ts:4:4: // last\n')
})

test('list keeps native CRLF comment spans on their source lines', () => {
  const root = repo({ 'a.rs': '// first\r\n// second\r\n' })
  const result = run(root, 'list', '--json')
  expect(result.status).toBe(0)
  expect(JSON.parse(result.out)).toEqual({
    comments: [
      { file: 'a.rs', line: 1, endLine: 1, text: '// first\r' },
      { file: 'a.rs', line: 2, endLine: 2, text: '// second\r' },
    ],
  })
})

test('JS literals, nested templates, regexes and JSX text survive stripping', () => {
  const source = [
    'const a = "// string /* text */";',
    'const b = `// template ${`nested ${1 /* nested */}`} /* text */`;',
    'const c = /\\/\\//; // trailing',
    'const d = <div>// JSX text <span>{/* container */}</span></div>;',
    '/** docs */',
    'function f() {',
    '  // first',
    '  /* second */',
    '  return 1 /* inline */ + 2;',
    '}',
    '',
  ].join('\n')
  const root = repo({ 'a.tsx': source })
  expect(counts(root).total.comments).toBe(7)
  expect(run(root, 'strip', '--dry-run').status).toBe(0)
  expect(readFileSync(join(root, 'a.tsx'), 'utf8')).toBe(source)
  expect(run(root, 'strip').status).toBe(0)
  const result = readFileSync(join(root, 'a.tsx'), 'utf8')
  expect(result).toContain('`// template ${`nested ${1 }`} /* text */`')
  expect(result).toContain('/\\/\\//;')
  expect(result).toContain('<div>// JSX text <span></span></div>')
  expect(result).toContain('function f() {\n  return')
  expect(counts(root).total.comments).toBe(0)
  expect(run(root, 'strip').out).toContain('0 comments')
})

test('inline boundaries and existing whitespace remain valid', () => {
  const root = repo({
    'a.ts': 'a/*x*/b\nconst x = 1;\n\n// a\n\n// b\n\nconst y = 2;\n',
    'b.ts': 'function f() {\n\n  // x\n  return 1;\n\n}\n',
  })
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('a b\nconst x = 1;\n\nconst y = 2;\n')
  expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe('function f() {\n\n  return 1;\n\n}\n')
})

test('all JS directive families remain untouched', () => {
  const directives = [
    '// biome-ignore lint: reason',
    '// biome-ignore-all lint: reason',
    '// biome-ignore-start lint: reason',
    '// biome-ignore-end lint: reason',
    '// @ts-expect-error',
    '// @ts-ignore',
    '// @ts-nocheck',
    '// @ts-check',
    '/// <reference path="a.ts" />',
    '/// <amd-module name="a" />',
    '/* #__PURE__ */',
    '/* @__PURE__ */',
    '/* @__NO_SIDE_EFFECTS__ */',
    '/* #__NO_SIDE_EFFECTS__ */',
    '/* @jsx h */',
    '/* @jsxImportSource react */',
    '/* @jsxRuntime automatic */',
    '/* @jsxFrag Fragment */',
    '// istanbul ignore next',
    '// c8 ignore next',
    '// v8 ignore next',
    '/* vite-ignore */',
    '/* @vite-ignore */',
    '/* webpackChunkName: "x" */',
    '// eslint-disable-next-line',
    '// prettier-ignore',
    '/* @license MIT */',
    '/* @preserve text */',
    '/*! legal */',
  ].join('\n')
  const root = repo({ 'a.js': `#!/usr/bin/env node\n${directives}\n// remove\n` })
  expect(counts(root).total.comments).toBe(1)
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'a.js'), 'utf8')).toBe(`#!/usr/bin/env node\n${directives}\n`)
})

test.each(['vitest', 'jest'])(
  '%s environment pragmas are excluded from list and count and survive strip',
  (runner) => {
    const source = `// @${runner}-environment node\n/** @${runner}-environment jsdom */\nconst value = 1;\n`
    const root = repo({ 'a.test.js': source })
    const listed = run(root, 'list', '--json')
    expect(listed.status).toBe(0)
    expect(JSON.parse(listed.out)).toEqual({ comments: [] })
    expect(counts(root).total.comments).toBe(0)
    expect(run(root, 'strip').status).toBe(0)
    expect(readFileSync(join(root, 'a.test.js'), 'utf8')).toBe(source)
  },
)

test.each(['GraphQL', 'graphql', 'gql', 'sql', 'SQL', 'html', 'css'])(
  'whole %s tag comments survive while GraphQL prose is removed',
  (tag) => {
    const kept = `const query = /* ${tag} */ \`query { id }\`;\n`
    const prose = '/* This query uses GraphQL for fetching records. */'
    const root = repo({ 'a.js': `${kept}${prose}\n` })
    const listed = run(root, 'list', '--json')
    expect(listed.status).toBe(0)
    expect(JSON.parse(listed.out)).toEqual({
      comments: [{ file: 'a.js', line: 2, endLine: 2, text: prose }],
    })
    expect(counts(root).total.comments).toBe(1)
    expect(run(root, 'strip').status).toBe(0)
    expect(readFileSync(join(root, 'a.js'), 'utf8')).toBe(kept)
    expect(counts(root).total.comments).toBe(0)
  },
)

test.each([
  ['a.rs', '//! Module docs.\n//! More docs.\n\nuse std::fmt;\n', 'use std::fmt;\n'],
  ['a.ts', '/**\n * Module docs.\n */\n\nexport const a = 1\n', 'export const a = 1\n'],
  ['a.css', '/* Theme */\n\n.a {\n  color: red;\n}\n', '.a {\n  color: red;\n}\n'],
  ['a.swift', '// Header\n\nimport Foundation\n', 'import Foundation\n'],
])('strip leaves no blank first line in %s', (file, source, expected) => {
  const root = repo({ [file]: source })
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, file), 'utf8')).toBe(expected)
})

test.each(['ts', 'js'])(
  'bare @internal JSDoc survives with arbitrary whitespace in %s',
  (extension) => {
    const source =
      '/** @internal */\nfunction a() {}\n/**\n *\n *  @internal\n *\n */\nfunction b() {}\n'
    const root = repo({ [`a.${extension}`]: source })
    expect(counts(root).total.comments).toBe(0)
    expect(JSON.parse(run(root, 'list', '--json').out).comments).toEqual([])
    expect(run(root, 'check').status).toBe(0)
    expect(run(root, 'strip').status).toBe(0)
    expect(readFileSync(join(root, `a.${extension}`), 'utf8')).toBe(source)
  },
)

test.each(['\n', '\r\n'])(
  '@internal with prose is counted until rewritten with %j newlines',
  (newline) => {
    const source = [
      'namespace Hidden {',
      '  /** Internal helper. @internal */',
      '  export function a() {}',
      '\t/**',
      '\t * @internal',
      '\t * Internal helper.',
      '\t */',
      '\texport function b() {}',
      '}',
      '',
    ].join(newline)
    const expected = [
      'namespace Hidden {',
      '  /** @internal */',
      '  export function a() {}',
      '\t/** @internal */',
      '\texport function b() {}',
      '}',
      '',
    ].join(newline)
    const root = repo({ 'a.ts': source })
    expect(counts(root).total.comments).toBe(2)
    expect(JSON.parse(run(root, 'list', '--json').out).comments).toHaveLength(2)
    expect(run(root, 'check').status).toBe(1)
    expect(run(root, 'strip', '--dry-run').status).toBe(0)
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe(source)
    expect(run(root, 'strip').status).toBe(0)
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe(expected)
    expect(counts(root).total.comments).toBe(0)
    expect(run(root, 'check').status).toBe(0)
    expect(run(root, 'strip').out).toContain('0 comments')
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe(expected)
  },
)

test('ordinary comments containing @internal remain removable', () => {
  const root = repo({ 'a.ts': '// @internal\n/* @internal */\n/** @internally */\n' })
  expect(counts(root).total.comments).toBe(3)
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('')
})

test('inline @internal prose is rewritten onto its own line', () => {
  const root = repo({ 'a.ts': '  const a = 1; /** @internal helper */ const b = 2;\n' })
  expect(run(root, 'strip').status).toBe(0)
  const expected = '  const a = 1; \n  /** @internal */\n  const b = 2;\n'
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe(expected)
  expect(run(root, 'strip').out).toContain('0 comments')
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe(expected)
})

test.each(['\n', '\r\n'])(
  'Rust SAFETY continuations stop at blank lines and code with %j newlines',
  (newline) => {
    const kept = [
      'fn f() {',
      '  // SAFETY: pointer is valid',
      '  // and remains valid',
      '  // for this call.',
      '  unsafe { call(); }',
      '}',
    ].join(newline)
    const root = repo({
      'a.rs': `${kept}${newline}${newline}// remove${newline}`,
      'b.rs': '// SAFETY: valid\n// continuation\n\n// remove\nfn f() {}\n// remove\n',
    })
    expect(counts(root).total.comments).toBe(3)
    expect(run(root, 'strip').status).toBe(0)
    const output = readFileSync(join(root, 'a.rs'), 'utf8')
    expect(output).toBe(`${kept}${newline}${newline === '\r\n' ? '\r' : ''}`)
    expect(readFileSync(join(root, 'b.rs'), 'utf8')).toBe(
      '// SAFETY: valid\n// continuation\n\nfn f() {}\n',
    )
    expect(run(root, 'strip').out).toContain('0 comments')
    expect(readFileSync(join(root, 'a.rs'), 'utf8')).toBe(output)
  },
)

test.each(['Safety', 'Panics', 'Errors'])(
  'Rust doc blocks containing # %s are kept whole',
  (heading) => {
    const kept = `/// Description.\n///\n/// # ${heading}\n/// Required contract.\nfn a() {}\n/**\n * Description.\n * # ${heading}\n * Required contract.\n */\nfn b() {}\n`
    const root = repo({ 'a.rs': `${kept}\n/// plain docs\n/* # ${heading} */\n` })
    expect(counts(root).total.comments).toBe(2)
    expect(run(root, 'strip').status).toBe(0)
    const output = readFileSync(join(root, 'a.rs'), 'utf8')
    expect(output).toBe(kept)
    expect(run(root, 'strip').out).toContain('0 comments')
    expect(readFileSync(join(root, 'a.rs'), 'utf8')).toBe(output)
  },
)

test('Rust strings, chars, lifetimes, nested blocks, safety and doctests', () => {
  const kept = [
    'let a = br###"// raw /* text */"###;',
    'let b = b"// bytes";',
    "fn borrow<'a>(x: &'a str) { let c = '/'; let d = '\\''; }",
    '// SAFETY: checked',
    '/// ```rust',
    '/// assert_eq!(1, 1);',
    '/// ```',
    '/** ```\nassert!(true);\n``` */',
    '// rustfmt::skip',
  ].join('\n')
  const root = repo({ 'a.rs': `${kept}\n/// plain docs\n/* outer /* nested */ done */\n` })
  expect(counts(root).total.comments).toBe(2)
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'a.rs'), 'utf8')).toBe(`${kept}\n`)
})

test('Swift, Kotlin, Java and CSS recognise their literals and directives', () => {
  const root = repo({
    'a.swift':
      'let x = """\n// string\n/* string */\n"""\n// swiftlint:disable all\n// swift-format-ignore\n/* outer /* nested */ end */\n',
    'a.kt': 'val x = """// string"""\n// ktlint-disable\n/* outer /* nested */ end */\n',
    'a.java': 'String x = "// string"; // gone\n',
    'a.css': 'a { content: "/* string */"; /* gone */ color: red; }\n',
  })
  expect(counts(root).total.comments).toBe(4)
  expect(run(root, 'strip').status).toBe(0)
  expect(counts(root).total.comments).toBe(0)
})

test('ratchet passes, rejects increases and suggests tightening decreases', () => {
  const root = repo({ 'a.ts': '// first\nconst a = 1;\n' })
  expect(run(root, 'check').status).toBe(1)
  expect(run(root, 'baseline').status).toBe(0)
  expect(JSON.parse(readFileSync(join(root, 'comments-baseline.json'), 'utf8')).files).toEqual({
    'a.ts': 1,
  })
  expect(run(root, 'check').status).toBe(0)
  put(root, 'a.ts', '// first\n// second\n')
  expect(run(root, 'check').status).toBe(1)
  expect(run(root, 'baseline').status).toBe(1)
  expect(JSON.parse(readFileSync(join(root, 'comments-baseline.json'), 'utf8')).files['a.ts']).toBe(
    1,
  )
  put(root, 'a.ts', 'const a = 1;\n')
  expect(run(root, 'check').out).toContain('baseline')
  expect(run(root, 'check').status).toBe(0)
  put(root, 'new.ts', '// new\n')
  expect(run(root, 'baseline').status).toBe(1)
  expect(run(root, 'baseline', '--init').status).toBe(0)
  expect(run(root, 'strip').status).toBe(0)
  expect(run(root, 'baseline').status).toBe(0)
  expect(JSON.parse(readFileSync(join(root, 'comments-baseline.json'), 'utf8')).files).toEqual({})
})

test('discovery handles ignores, generated files, untracked files and path scopes', () => {
  const config = { ignore: ['ignored/**', '**/skip?.ts'], allow: ['KEEP'], files: {} }
  const root = repo({
    '.gitignore': 'dist/\nnode_modules/\n',
    'comments-baseline.json': JSON.stringify(config),
    'ignored/a.ts': '// ignored\n',
    'src/skip1.ts': '// ignored\n',
    'a.gen.ts': '// generated\n',
    '__generated__/a.ts': '// generated\n',
    'lib/a.d.ts': '// declaration\n',
    'dist/a.ts': '// output\n',
    'src/a.ts': '// KEEP\n// remove\n',
    'b.js': '// remove\n',
  })
  put(root, 'src/new.ts', '// untracked\n')
  expect(counts(root).total).toEqual({ comments: 3, lines: 3, files: 3 })
  expect(counts(root, 'src').total.comments).toBe(2)
  expect(run(root, 'baseline').status).toBe(1)
  expect(run(root, 'baseline', '--init').status).toBe(0)
  const saved = JSON.parse(readFileSync(join(root, 'comments-baseline.json'), 'utf8'))
  expect(saved.ignore).toEqual(config.ignore)
  expect(saved.allow).toEqual(config.allow)
  expect(Object.keys(saved.files)).toEqual(['b.js', 'src/a.ts', 'src/new.ts'])
})

test('line totals include unterminated last lines and multiline trailing comments', () => {
  const root = repo({
    'a.ts': '// last',
    'b.ts': 'const a = 1; /* multi\nline */\n',
    'c.jsx': '<div>\n  {/* first */ /* second */}\n</div>\n',
  })
  expect(counts(root).files['a.ts'].lines).toBe(1)
  expect(counts(root).files['c.jsx'].lines).toBe(1)
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('')
  expect(readFileSync(join(root, 'c.jsx'), 'utf8')).toBe('<div>\n</div>\n')
})

test('all JS extensions, tracked ignored files and symlinks are handled safely', () => {
  const root = repo(
    Object.fromEntries(
      ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map((extension) => [
        `clock.${extension}`,
        '// remove\n',
      ]),
    ),
  )
  put(root, '.gitignore', 'ignored.ts\n')
  put(root, 'ignored.ts', '// tracked despite ignore\n')
  spawnSync('git', ['-C', root, 'add', '-f', 'ignored.ts'])
  symlinkSync(join(root, 'clock.ts'), join(root, 'linked.ts'))
  expect(counts(root).total.comments).toBe(9)
  expect(run(root, 'strip').status).toBe(0)
  expect(counts(root).total.comments).toBe(0)
})

test('strip preserves newlines that affect automatic semicolon insertion and literal blank lines', () => {
  const root = repo({
    'a.ts': 'function f() { return /* x\n y */ 1; }\nconst s = `a\n\n\nb`;\n// gone\n',
  })
  expect(run(root, 'strip').status).toBe(0)
  const output = readFileSync(join(root, 'a.ts'), 'utf8')
  expect(output).toContain('return \n 1')
  expect(output).toContain('`a\n\n\nb`')
})

test('JSX directives remain while neighbouring empty containers disappear', () => {
  const root = repo({
    'a.tsx':
      'const view = <div>\n  {/* gone */}\n  {/* biome-ignore lint: reason */}\n  {1 /* gone */}\n</div>;\n',
  })
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'a.tsx'), 'utf8')).toBe(
    'const view = <div>\n  {/* biome-ignore lint: reason */}\n  {1 }\n</div>;\n',
  )
  expect(counts(root).total.comments).toBe(0)
})

test('Unicode Rust chars and doc blocks separated by blank lines', () => {
  const root = repo({
    'a.rs': "let c = '🦀'; // gone\n/// ```\n/// example\n/// ```\n\n/// plain\n",
  })
  expect(counts(root).total.comments).toBe(2)
  expect(run(root, 'strip').status).toBe(0)
})

test('CRLF source and operator boundaries survive removal', () => {
  const root = repo({
    'a.ts': 'const x = 1 +/* gone */+ 2;\r\n// gone\r\nconst y = 3; // gone\r\n',
  })
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('const x = 1 + + 2;\r\nconst y = 3;\r\n')
})

test('strip refuses an edit that adds parse errors', () => {
  const source = 'const x = <A b={/* gone */} />\n'
  const root = repo({ 'a.tsx': source })
  const result = run(root, 'strip')
  expect(result.status).toBe(1)
  expect(result.err).toContain(
    'a.tsx: stripping increases TypeScript parse diagnostics (0 to 1); file unchanged',
  )
  expect(readFileSync(join(root, 'a.tsx'), 'utf8')).toBe(source)
})

test('strip handles declaration files', () => {
  const files = ['a.d.ts', 'b.d.mts', 'c.d.css.ts']
  const root = repo(
    Object.fromEntries(files.map((path) => [path, '// gone\nexport declare const x: number\n'])),
  )
  expect(run(root, 'strip')).toMatchObject({ status: 0, err: '' })
  for (const path of files)
    expect(readFileSync(join(root, path), 'utf8')).toBe('export declare const x: number\n')
})

test('stripped JS and TS parse with no increase in diagnostics', () => {
  using api = new API()
  const inputs = {
    'a.ts':
      '/** docs */\nconst f = <T,>(value: T) => value; // trailing\nconst t = `a ${f({ a: 1 /* gone */ })} // literal`;\n',
    'b.tsx': 'const x = <div>http://example.com\n{/* gone */}\n{1 /* gone */}</div>;\n',
    'c.js': 'const r = /[/*]/; /* trailing\nblock */\n',
  }
  const root = repo(inputs)
  expect(run(root, 'strip').status).toBe(0)
  for (const [path, input] of Object.entries(inputs)) {
    const output = readFileSync(join(root, path), 'utf8')
    const parse = (text) =>
      api.transpileModule(text, { fileName: join(root, path), reportDiagnostics: true }).diagnostics
        ?.length ?? 0
    expect(parse(output)).toBeLessThanOrEqual(parse(input))
  }
  expect(readFileSync(join(root, 'c.js'), 'utf8')).toBe('const r = /[/*]/;\n')
})

test('kigu-check-comments accepts both forms', () => {
  const root = repo({
    'a.ts': [
      '// kigu-allow ignored-result: fired on purpose',
      '// kigu-allow unchecked-input: written by this function',
      '// kigu-allow unchecked-input:  written by this function',
      '// oxlint-disable-next-line typescript/no-floating-promises -- fired on purpose',
      'load()',
      '',
    ].join('\n'),
  })
  expect(counts(root).total).toEqual({ comments: 0, lines: 0, files: 0 })
})

test('kigu-check-comments counts other kigu-allow comments', () => {
  const root = repo({
    'a.ts': [
      '// kigu-allow ignored-result:',
      '// kigu-allow ignored-result why',
      '/* kigu-allow ignored-result: why */',
      '// see kigu-allow ignored-result: why',
      '// kigu-allow unchecked-input:',
      '// kigu-allow unchecked-output: why',
      '// kigu-allow unchecked-input: ...',
      '// kigu-allow unchecked-input: \u200b',
      'load()',
      '',
    ].join('\n'),
  })
  expect(counts(root).total.comments).toBe(8)
})

test('comments after JSX attribute strings are found and the strings are kept', () => {
  const sources = {
    'lines.tsx': 'const a = <a className="a\n  b" />; load() // hidden\n',
    'single.tsx': "const a = <div title='first\n second' /* hidden */ />\nload()\n",
    'backslash.tsx': 'const a = <div title="\\" /* hidden */ />\nload()\n',
    'backtick.tsx': 'const a = <div title="\\" data-x="`" />\n/* hidden */\nload()\n',
    'nested.tsx': 'const a = <p>{[1].map(() => <b id="\\" /* hidden */ />)}</p>\n',
    'script.js': 'const a = <div title="\\" /* hidden */ />\n',
    'kept.tsx': 'const a = <div title="/* text */" lang="\n// text" />\n',
  }
  const root = repo(sources)
  const found = counts(root)
  expect(found.total.comments).toBe(6)
  expect(found.files['kept.tsx']).toBeUndefined()
  expect(run(root, 'strip').status).toBe(0)
  expect(readFileSync(join(root, 'backslash.tsx'), 'utf8')).toBe(
    'const a = <div title="\\"  />\nload()\n',
  )
  expect(readFileSync(join(root, 'kept.tsx'), 'utf8')).toBe(sources['kept.tsx'])
})
