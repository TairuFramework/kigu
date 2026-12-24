import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'

import { project, temporaryFolder } from './project.mjs'

const PACKAGE = resolve(import.meta.dirname, '..')
const CLI = join(PACKAGE, 'check-code.mjs')
const USAGE = 'usage: kigu-check-code [paths...] [--also <dir>]... [--root <dir>]\n'
const FLOATING =
  'typescript/no-floating-promises wait for it with await, handle the error, or use void if the function handles its own errors'
const IGNORED = 'ignored-result save(): use the result, or drop it with or() or recover()'
const NO_PROJECT = 'no-project not part of a TypeScript project, add it to a tsconfig.json'
const UNNEEDED = 'exception no longer needed, remove it'
const BUILD_HINT =
  'Type errors hide other problems. If they come from an outdated build, build the packages and run this again.'
const ALLOW = '// kigu-allow ignored-result: fired on purpose'
const ALLOW_FLOATING =
  '// oxlint-disable-next-line typescript/no-floating-promises -- fired on purpose'

const tsconfig = (options) =>
  JSON.stringify({
    compilerOptions: { strict: true, module: 'nodenext', target: 'esnext', types: [] },
    include: ['src'],
    ...options,
  })

const PRELUDE = `import type { Result } from '@sozai/result'
declare function load(): Promise<void>
declare function save(): Result<number>
`
const code = (...lines) => `${PRELUDE}${lines.join('\n')}\n`
const GOOD = code('await load()', 'if (save().isError()) await load()')

function repo(files, options = { sozai: 'published' }) {
  const all = { 'package.json': '{"type":"module"}' }
  for (const path of Object.keys(files)) {
    const [folder, name] = path.split('/')
    if (path.includes('/src/')) all[`${folder}/${name}/tsconfig.json`] = tsconfig()
  }
  return project({ ...all, ...files }, options)
}

function run(cwd, { args = [], cli = CLI, compiler = 'tsrs' } = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, KIGU_COMPILER: compiler, NODE_PATH: '' },
    maxBuffer: 64 * 1024 * 1024,
  })
  return { status, stdout, stderr }
}

const passed = (count) => ({ status: 0, stdout: `${count} files checked\n`, stderr: '' })
const failed = (...lines) => ({ status: 1, stdout: '', stderr: `${lines.join('\n')}\n` })

function installed(fakes) {
  const folder = temporaryFolder()
  cpSync(PACKAGE, folder, {
    recursive: true,
    filter: (path) => !['node_modules', 'test'].includes(path.slice(PACKAGE.length + 1)),
  })
  const modules = join(folder, 'node_modules')
  mkdirSync(modules)
  for (const name of ['oxlint', 'tsrs', 'typescript']) {
    const real = dirname(findPackageJSON(name, import.meta.url))
    const target = name in fakes ? fakes[name] : real
    if (target) symlinkSync(target, join(modules, name), 'dir')
  }
  return join(folder, 'check-code.mjs')
}

function fakeCompiler(sync) {
  const real = realpathSync(dirname(findPackageJSON('tsrs', import.meta.url)))
  return project({
    'package.json': JSON.stringify({
      name: 'tsrs',
      type: 'module',
      bin: { 'tsrs-lint': join(real, 'bin/tsrs-lint') },
      exports: { './package.json': './package.json', './sync': './sync.js', './ast': './ast.js' },
    }),
    'sync.js': `import * as real from ${JSON.stringify(join(real, 'dist/api/sync/api.js'))}
export const { TypeFlags } = real
${sync}
`,
    'ast.js': `export * from ${JSON.stringify(join(real, 'dist/ast/index.js'))}\n`,
  })
}

describe.each(['tsrs', 'typescript'])('with %s', (compiler) => {
  test('passes on correct code and says how many files', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD, 'apps/b/src/b.ts': GOOD })
    expect(run(root, { compiler })).toEqual(passed(2))
  })

  test('shows findings of both parts in one run, sorted by file and line', () => {
    const root = repo({
      'packages/b/src/b.ts': code('save()', 'load()'),
      'packages/a/src/a.ts': code('load()', 'save()'),
    })
    expect(run(root, { compiler })).toEqual(
      failed(
        `packages/a/src/a.ts:4 ${FLOATING}`,
        `packages/a/src/a.ts:5 ${IGNORED}`,
        `packages/b/src/b.ts:4 ${IGNORED}`,
        `packages/b/src/b.ts:5 ${FLOATING}`,
        '4 problems in 2 files',
      ),
    )
  })

  test('checks the projects after a broken one', () => {
    const root = repo({
      'packages/a/src/a.ts': code('save()'),
      'packages/b/src/b.ts': code(ALLOW, 'save()', ALLOW_FLOATING, 'load()'),
      'packages/b/tsconfig.json': tsconfig({ compilerOptions: { module: 'nope' } }),
      'packages/c/src/c.ts': code('save()'),
    })
    const { status, stderr } = run(root, { compiler })
    expect(status).toBe(1)
    expect(stderr).toContain(`packages/a/src/a.ts:4 ${IGNORED}\n`)
    expect(stderr).toMatch(/^packages\/b\/tsconfig\.json:1 no-project .*--module/m)
    expect(stderr).toContain(`packages/c/src/c.ts:4 ${IGNORED}\n`)
    expect(stderr).not.toContain(UNNEEDED)
  })
})

describe('when a part cannot run', () => {
  const source = code('load()', 'save()', ALLOW, 'load()')

  test('shows results when oxlint cannot start', () => {
    const root = repo({
      'packages/a/src/a.ts': code('save()', ALLOW_FLOATING, 'load()'),
    })
    const { status, stdout, stderr } = run(root, { cli: installed({ oxlint: undefined }) })
    expect(status).toBe(1)
    expect(stdout).toBe('')
    expect(stderr.split('\n').slice(0, 2)).toEqual([
      `packages/a/src/a.ts:4 ${IGNORED}`,
      '1 problems in 1 files',
    ])
    expect(stderr).toMatch(
      /^Promises, switches and types were not checked: Cannot find module 'oxlint/m,
    )
  })

  test('fails without findings', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    const { status, stdout, stderr } = run(root, { cli: installed({ oxlint: undefined }) })
    expect(status).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toMatch(/^Promises, switches and types were not checked: /)
  })

  test('shows promises when the compiler does not start', () => {
    const root = repo({ 'packages/a/src/a.ts': source })
    const tsrs = fakeCompiler(
      "export class API { constructor() { throw new Error('no compiler here') } }",
    )
    expect(run(root, { cli: installed({ tsrs }) })).toEqual(
      failed(
        `packages/a/src/a.ts:4 ${FLOATING}`,
        `packages/a/src/a.ts:7 ${FLOATING}`,
        '2 problems in 1 files',
        'Ignored results were not checked: no compiler here',
      ),
    )
  })

  test('shows files without a project when the result check stops', () => {
    const root = repo({
      'packages/a/src/a.ts': source,
      'packages/b/src/b.ts': GOOD,
      'packages/b/tsconfig.json': tsconfig({ include: ['src/c.ts'] }),
      'packages/b/src/c.ts': 'export {}\n',
    })
    const tsrs = fakeCompiler(`export class API extends real.API {
  createSnapshot(params) {
    const snapshot = super.createSnapshot(params)
    const { getConfiguredProject } = snapshot
    snapshot.getConfiguredProject = (config) => {
      const project = getConfiguredProject.call(snapshot, config)
      Object.defineProperty(project.program, 'getSourceFile', {
        configurable: true,
        value() { throw new Error('compiler stopped') },
      })
      return project
    }
    return snapshot
  }
}`)
    const { status, stderr } = run(root, { cli: installed({ tsrs }) })
    expect(status).toBe(1)
    expect(stderr).toContain(`packages/a/src/a.ts:4 ${FLOATING}\n`)
    expect(stderr).toContain(`packages/b/src/b.ts:1 ${NO_PROJECT}\n`)
    expect(stderr).toContain('\nIgnored results were not checked: compiler stopped\n')
    expect(stderr).not.toContain(UNNEEDED)
  })
})

describe('types', () => {
  test('fails on an outdated build', () => {
    const root = repo({
      'packages/a/src/a.ts': "import { added } from 'dep'\nadded()\n",
      'node_modules/dep/package.json': '{"name":"dep","type":"module","types":"./index.d.ts"}',
      'node_modules/dep/index.d.ts': 'export declare function old(): Promise<void>\n',
    })
    expect(run(root)).toEqual(
      failed(
        "packages/a/src/a.ts:1 type-error TS2305: Module '\"dep\"' has no exported member 'added'.",
        '1 problems in 1 files',
        BUILD_HINT,
      ),
    )
  })

  test('prints a type error on one line', () => {
    const root = repo({ 'packages/a/src/a.ts': code('export const ok = save().ok') })
    expect(run(root)).toEqual(
      failed(
        "packages/a/src/a.ts:4 type-error TS2339: Property 'ok' does not exist on type 'Result<number>'. Property 'ok' does not exist on type 'ErrorResult<number, Error>'.",
        '1 problems in 1 files',
        BUILD_HINT,
      ),
    )
  })

  test('passes with a type error in a test file', () => {
    const root = repo({
      'packages/a/src/a.ts': GOOD,
      'packages/a/src/a.test.ts': "export const a: number = 'a'\n",
    })
    expect(run(root)).toEqual(passed(1))
  })

  test('fails for one uncovered file next to good packages', () => {
    const root = repo({
      'packages/a/src/a.ts': GOOD,
      'packages/b/src/b.ts': GOOD,
      'packages/b/tsconfig.json': tsconfig({ include: ['src/b.ts'] }),
      'packages/b/src/lost.ts': `${ALLOW}\nexport const a = 1\n`,
    })
    expect(run(root)).toEqual(
      failed(`packages/b/src/lost.ts:1 ${NO_PROJECT}`, '1 problems in 1 files'),
    )
  })
})

describe('exceptions', () => {
  test('fails for an oxlint comment that is not needed', () => {
    const root = repo({
      'packages/a/src/a.ts': code(ALLOW_FLOATING, 'load()', ALLOW_FLOATING, 'await load()'),
    })
    expect(run(root)).toEqual(failed(`packages/a/src/a.ts:6 ${UNNEEDED}`, '1 problems in 1 files'))
  })

  test('accepts one with a reason and fails for one that is not needed', () => {
    const root = repo({ 'packages/a/src/a.ts': code(ALLOW, 'save()', ALLOW, 'await load()') })
    expect(run(root)).toEqual(failed(`packages/a/src/a.ts:6 ${UNNEEDED}`, '1 problems in 1 files'))
  })
})

describe('arguments', () => {
  test('adds folders to the defaults, or checks only the given ones', () => {
    const root = repo({
      'packages/a/src/a.ts': GOOD,
      'servers/b/src/b.ts': GOOD,
      'servers/c/src/c.ts': GOOD,
    })
    expect(run(root)).toEqual(passed(1))
    expect(run(root, { args: ['--also', 'servers/b/src', '--also', 'servers/c/src'] })).toEqual(
      passed(3),
    )
    expect(run(root, { args: ['servers/*/src'] })).toEqual(passed(2))
  })

  test('checks another root, also through a symbolic link', () => {
    const root = repo({ 'packages/a/src/a.ts': code('save()') })
    const link = join(temporaryFolder(), 'link')
    symlinkSync(root, link, 'dir')
    for (const path of [root, link]) {
      expect(run(PACKAGE, { args: ['--root', path] })).toEqual(
        failed(`packages/a/src/a.ts:4 ${IGNORED}`, '1 problems in 1 files'),
      )
    }
  })

  test('fails on an empty selection', () => {
    const root = repo({ 'packages/a/src/a.test.ts': GOOD })
    expect(run(root)).toEqual(failed(`no source files found under ${root}`))
  })

  test('unknown option exits with 2', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    const { status, stdout, stderr } = run(root, { args: ['--fast'] })
    expect(status).toBe(2)
    expect(stdout).toBe('')
    expect(stderr).toMatch(/^Unknown option '--fast'/)
    expect(stderr.endsWith(USAGE)).toBe(true)
  })

  test('a folder that does not exist exits with 2', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    const gone = join(root, 'gone')
    expect(run(root, { args: ['--root', 'gone'] })).toEqual({
      status: 2,
      stdout: '',
      stderr: `--root ${gone} is not a folder\n${USAGE}`,
    })
    const { status, stderr } = run(root, { args: ['--also', 'gone'] })
    expect(status).toBe(2)
    expect(stderr).toMatch(/^No source files in "gone"\. Give a folder/)
  })
})

test('prints all of 5000 findings', () => {
  const root = repo({ 'packages/a/src/a.ts': code('save()\n'.repeat(5000)) })
  const { status, stderr } = run(root)
  expect(status).toBe(1)
  const lines = stderr.trimEnd().split('\n')
  expect(lines).toHaveLength(5001)
  expect(lines.at(-1)).toBe('5000 problems in 1 files')
}, 60_000)
