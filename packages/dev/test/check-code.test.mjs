import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'

import { project, temporaryFolder } from './project.mjs'

const PACKAGE = resolve(import.meta.dirname, '..')
const CLI = join(PACKAGE, 'check-code.mjs')
const USAGE = 'usage: kigu-check-code [paths...] [--also <dir>]... [--root <dir>] [--input]\n'
const FLOATING =
  'typescript/no-floating-promises wait for it with await, handle the error, or use void if the function handles its own errors'
const IGNORED = 'ignored-result save(): use the result, or drop it with or() or recover()'
const NO_PROJECT = 'no-project not part of a TypeScript project, add it to a tsconfig.json'
const UNNEEDED = 'exception no longer needed, remove it'
const ALLOW_INPUT = '// kigu-allow unchecked-input: written by this function'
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
declare function save(): Result<number, 'busy'>
`
const code = (...lines) => `${PRELUDE}${lines.join('\n')}\n`
const GOOD = code('await load()', 'if (!save().ok) await load()')

function repo(files, options = { sozai: 'published' }) {
  const all = { 'package.json': '{"type":"module"}' }
  for (const path of Object.keys(files)) {
    const [folder, name] = path.split('/')
    if (path.includes('/src/')) all[`${folder}/${name}/tsconfig.json`] = tsconfig()
  }
  return project({ ...all, ...files }, options)
}

function run(cwd, { args = [], cli = CLI, compiler = 'tsrs', env = {} } = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, KIGU_COMPILER: compiler, NODE_PATH: '', ...env },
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

const STOPPED = 'Ignored results were not checked: the compiler stopped, run this again: '

const UNCLEAN = 'the compiler did not stop cleanly, run this again: '

const KILL = `function kill(api) {
  process.kill(api.client.channel.child.pid, 'SIGKILL')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
}`

const killBeforeProject = (count) => `${KILL}
let opened = 0
export class API extends real.API {
  constructor() {
    super()
    const { createSnapshot } = this
    Object.defineProperty(this, 'createSnapshot', {
      value: (params) => {
        if (++opened === ${count}) kill(this)
        return createSnapshot(params)
      },
    })
  }
}`

const KILL_BEFORE_CLOSE = `${KILL}
export class API extends real.API {
  close() {
    kill(this)
    super.close()
  }
}`

const KILL_BETWEEN_FILES = `${KILL}
export class API extends real.API {
  createSnapshot(params) {
    const snapshot = super.createSnapshot(params)
    const { getConfiguredProject } = snapshot
    snapshot.getConfiguredProject = (config) => {
      const project = getConfiguredProject.call(snapshot, config)
      const { getSourceFile } = project.program
      Object.defineProperty(project.program, 'getSourceFile', {
        configurable: true,
        value: (file) => {
          if (file.endsWith('/src/b.ts')) {
            kill(this)
            throw new Error('killed between two files')
          }
          return getSourceFile.call(project.program, file)
        },
      })
      return project
    }
    return snapshot
  }
}`

const NO_COMPILER = "export class API { constructor() { throw new Error('no compiler here') } }"

function fakeCompiler(sync, name = 'tsrs') {
  const real = realpathSync(dirname(findPackageJSON(name, import.meta.url)))
  return project({
    'package.json': JSON.stringify({
      name,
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
    const tsrs = fakeCompiler(NO_COMPILER)
    expect(run(root, { cli: installed({ tsrs }) })).toEqual(
      failed(
        `packages/a/src/a.ts:4 ${FLOATING}`,
        `packages/a/src/a.ts:7 ${FLOATING}`,
        '2 problems in 1 files',
        'Ignored results were not checked: no compiler here',
      ),
    )
  })

  describe('because the compiler process ends', () => {
    const files = {
      'packages/a/src/a.ts': code('save()'),
      'packages/a/src/b.ts': code('save()', 'load()'),
      'packages/a/src/lost.ts': 'export {}\n',
      'packages/a/tsconfig.json': tsconfig({ include: ['src/a.ts', 'src/b.ts'] }),
      'packages/z/src/z.ts': code('save()'),
    }
    const lost = `packages/a/src/lost.ts:1 ${NO_PROJECT}`
    const floating = `packages/a/src/b.ts:5 ${FLOATING}`

    function lines(sync, args) {
      const { status, stdout, stderr } = run(repo(files), {
        args,
        cli: installed({ tsrs: fakeCompiler(sync) }),
      })
      expect(status).toBe(1)
      expect(stdout).toBe('')
      return stderr.trimEnd().split('\n')
    }

    test('before it is closed: keeps every finding', () => {
      expect(lines(KILL_BEFORE_CLOSE)).toEqual([
        `packages/a/src/a.ts:4 ${IGNORED}`,
        `packages/a/src/b.ts:4 ${IGNORED}`,
        floating,
        lost,
        `packages/z/src/z.ts:4 ${IGNORED}`,
        '5 problems in 4 files',
        expect.stringContaining(`Ignored results were checked, but ${UNCLEAN}`),
      ])
    })

    test('before it is closed, with --input: says that both parts were checked', () => {
      expect(lines(KILL_BEFORE_CLOSE, ['--input'])).toEqual([
        `packages/a/src/a.ts:4 ${IGNORED}`,
        `packages/a/src/b.ts:4 ${IGNORED}`,
        floating,
        lost,
        `packages/z/src/z.ts:4 ${IGNORED}`,
        '5 problems in 4 files',
        expect.stringContaining(`Ignored results were checked, but ${UNCLEAN}`),
        expect.stringContaining(`Unchecked input was checked, but ${UNCLEAN}`),
      ])
    })

    test('between two files, with --input: says that neither part was checked', () => {
      expect(lines(KILL_BETWEEN_FILES, ['--input'])).toEqual([
        `packages/a/src/a.ts:4 ${IGNORED}`,
        floating,
        lost,
        '3 problems in 3 files',
        `${STOPPED}killed between two files`,
        expect.stringContaining(
          'Unchecked input was not checked: the compiler stopped, run this again: ',
        ),
      ])
    })

    test('between two files: keeps what was found and the first error', () => {
      expect(lines(KILL_BETWEEN_FILES)).toEqual([
        `packages/a/src/a.ts:4 ${IGNORED}`,
        floating,
        lost,
        '3 problems in 3 files',
        `${STOPPED}killed between two files`,
      ])
    })

    test('before the second project: keeps files without a project', () => {
      expect(lines(killBeforeProject(2))).toEqual([
        floating,
        lost,
        '2 problems in 2 files',
        expect.stringContaining(STOPPED),
      ])
    })

    test('before the first project: does not blame a config', () => {
      expect(lines(killBeforeProject(1))).toEqual([
        floating,
        '1 problems in 1 files',
        expect.stringContaining(STOPPED),
      ])
    })
  })

  test('keeps the finished exception check when only its compiler does not stop', () => {
    const root = repo({
      'packages/a/src/a.ts': code(ALLOW, 'save()', ALLOW, 'await load()', 'save()'),
    })
    const typescript = fakeCompiler(
      "export class API extends real.API { close() { super.close(); throw new Error('stuck') } }",
      'typescript',
    )
    expect(run(root, { cli: installed({ typescript }) })).toEqual(
      failed(
        `packages/a/src/a.ts:6 ${UNNEEDED}`,
        `packages/a/src/a.ts:8 ${IGNORED}`,
        '2 problems in 1 files',
        `Exception comments were checked, but ${UNCLEAN}stuck`,
      ),
    )
  })

  test('shows all findings when the exception check does not start', () => {
    const root = repo({ 'packages/a/src/a.ts': code('load()', 'save()', ALLOW, 'save()') })
    const typescript = fakeCompiler(NO_COMPILER, 'typescript')
    expect(run(root, { cli: installed({ typescript }) })).toEqual(
      failed(
        `packages/a/src/a.ts:4 ${FLOATING}`,
        `packages/a/src/a.ts:5 ${IGNORED}`,
        `packages/a/src/a.ts:7 ${IGNORED}`,
        '3 problems in 1 files',
        'Exception comments were not checked: no compiler here',
      ),
    )
  })

  describe('when a selected file was in no checked project and nothing says so', () => {
    const files = { 'packages/a/src/a.ts': code('save()'), 'packages/b/src/b.ts': GOOD }

    function withoutLastProject(modules = {}) {
      const cli = installed({})
      const folder = join(dirname(cli), 'code')
      renameSync(join(folder, 'projects.mjs'), join(folder, 'real-projects.mjs'))
      const projects = `import * as real from './real-projects.mjs'
export function groupByProject(input) {
  const { projects } = real.groupByProject(input)
  projects.delete([...projects.keys()].at(-1))
  return { projects, findings: [] }
}
`
      for (const [name, text] of Object.entries({ 'projects.mjs': projects, ...modules })) {
        writeFileSync(join(folder, name), text)
      }
      return cli
    }

    const missed = (root) =>
      `${join(root, 'packages/b/src/b.ts')} is in no project, and the project lookup did not say so`

    test('fails for each part', () => {
      const root = repo(files)
      const cli = withoutLastProject()
      const found = [`packages/a/src/a.ts:4 ${IGNORED}`, '1 problems in 1 files']
      const ignored = `Ignored results were not checked: ${missed(root)}`
      expect(run(root, { cli })).toEqual(failed(...found, ignored))
      expect(run(root, { cli, args: ['--input'] })).toEqual(
        failed(...found, ignored, `Unchecked input was not checked: ${missed(root)}`),
      )
    })

    test('says so for the part that did not fail in another way', () => {
      const root = repo(files)
      const cli = withoutLastProject({
        'results.mjs': "export function checkResults() { throw new Error('results broke') }",
      })
      expect(run(root, { cli, args: ['--input'] })).toEqual(
        failed(
          'Ignored results were not checked: results broke',
          `Unchecked input was not checked: ${missed(root)}`,
        ),
      )
    })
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

describe('unchecked input', () => {
  const Finding = 'unchecked-input parse(): check it'
  const findingInput = `export function checkInput() {
  return [{ file: 'packages/a/src/a.ts', line: 4, rule: 'unchecked-input', message: 'parse(): check it' }]
}
`
  const Throwing = "export function checkInput() { throw new Error('input broke') }"

  function withModules(modules) {
    const cli = installed({})
    for (const [name, source] of Object.entries(modules)) {
      writeFileSync(join(dirname(cli), 'code', name), source)
    }
    return cli
  }

  test('--input is accepted', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    expect(run(root, { args: ['--input'] })).toEqual(passed(1))
  })

  test('reports parsed input, and accepts an exception', () => {
    const root = repo({
      'packages/a/src/a.ts': code(
        "export const a: string = JSON.parse('1')",
        ALLOW_INPUT,
        "export const b: string = JSON.parse('2')",
      ),
    })
    expect(run(root, { args: ['--input'] })).toEqual(
      failed(
        "packages/a/src/a.ts:4 unchecked-input JSON.parse('1'): check it with readJSON(), checkInput() or a guard before you use it",
        '1 problems in 1 files',
      ),
    )
  })

  test('is checked only with --input', () => {
    const root = repo({ 'packages/a/src/a.ts': code('await load()') })
    const cli = withModules({ 'input.mjs': findingInput })
    expect(run(root, { cli })).toEqual(passed(1))
    expect(run(root, { cli, args: ['--input'] })).toEqual(
      failed(`packages/a/src/a.ts:4 ${Finding}`, '1 problems in 1 files'),
    )
  })

  test('accepts an exception, and calls it unneeded only with --input', () => {
    const covered = repo({ 'packages/a/src/a.ts': code(ALLOW_INPUT, 'await load()') })
    const unneeded = repo({
      'packages/a/src/a.ts': code('await load()', ALLOW_INPUT, 'await load()'),
    })
    expect(run(unneeded)).toEqual(passed(1))
    expect(run(unneeded, { args: ['--input'] })).toEqual(
      failed(`packages/a/src/a.ts:5 ${UNNEEDED}`, '1 problems in 1 files'),
    )
    const cli = withModules({
      'input.mjs': findingInput.replace('line: 4', 'line: 5'),
    })
    expect(run(covered, { cli, args: ['--input'] })).toEqual(passed(1))
  })

  test('a failure keeps the ignored results and calls no comment unneeded', () => {
    const root = repo({ 'packages/a/src/a.ts': code('save()', ALLOW_INPUT, 'await load()') })
    const cli = withModules({ 'input.mjs': Throwing })
    expect(run(root, { cli, args: ['--input'] })).toEqual(
      failed(
        `packages/a/src/a.ts:4 ${IGNORED}`,
        '1 problems in 1 files',
        'Unchecked input was not checked: input broke',
      ),
    )
  })

  test('is checked when the ignored results cannot be', () => {
    const root = repo({ 'packages/a/src/a.ts': code('await load()') })
    const cli = withModules({
      'input.mjs': findingInput,
      'results.mjs': "export function checkResults() { throw new Error('results broke') }",
    })
    expect(run(root, { cli, args: ['--input'] })).toEqual(
      failed(
        `packages/a/src/a.ts:4 ${Finding}`,
        '1 problems in 1 files',
        'Ignored results were not checked: results broke',
      ),
    )
  })

  test('says that neither was checked when the compiler does not start', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    const tsrs = fakeCompiler(NO_COMPILER)
    expect(run(root, { cli: installed({ tsrs }), args: ['--input'] })).toEqual(
      failed(
        'Ignored results were not checked: no compiler here',
        'Unchecked input was not checked: no compiler here',
      ),
    )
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
    const root = repo({ 'packages/a/src/a.ts': code('export const value = save().value') })
    expect(run(root)).toEqual(
      failed(
        "packages/a/src/a.ts:4 type-error TS2339: Property 'value' does not exist on type 'Result<number, \"busy\">'. Property 'value' does not exist on type 'ErrorResult<\"busy\">'.",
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
  const comments = [
    ALLOW_FLOATING,
    'gone()',
    ALLOW,
    'gone()',
    '// kigu-allow ignored-result',
    'save()',
    ALLOW_FLOATING.split(' -- ')[0],
    'load()',
  ]
  const verdicts = [
    'packages/a/src/a.ts:8 exception write // kigu-allow <ignored-result|unchecked-input>: <reason>',
    `packages/a/src/a.ts:9 ${IGNORED}`,
    'packages/a/src/a.ts:10 exception add a reason after --',
  ]

  test('calls no comment unneeded when a type error may hide the problem', () => {
    const root = repo({
      'packages/a/src/a.ts': code(...comments, "import { gone } from './gone.js'"),
      'packages/b/src/b.ts': code(ALLOW, 'await load()', ALLOW_FLOATING, 'await load()'),
    })
    expect(run(root)).toEqual(
      failed(
        ...verdicts,
        "packages/a/src/a.ts:12 type-error TS2307: Cannot find module './gone.js' or its corresponding type declarations.",
        '4 problems in 1 files',
        BUILD_HINT,
      ),
    )
  })

  test('calls no comment unneeded when noCheck hides the type errors', () => {
    const root = repo({
      'packages/a/src/a.ts':
        "import { gone } from './gone.js'\n// kigu-allow ignored-result: why\ngone()\n",
      'packages/a/tsconfig.json': tsconfig({
        compilerOptions: { strict: true, module: 'nodenext', types: [], noCheck: true },
      }),
    })
    expect(run(root)).toEqual(
      failed(
        'packages/a/tsconfig.json:1 no-project noCheck hides type errors, remove it',
        '1 problems in 1 files',
      ),
    )
  })

  test('calls no comment unneeded when types are missing in a project', () => {
    const root = repo({
      'packages/a/src/a.ts': code(ALLOW_FLOATING, 'await load()', ALLOW, 'await load()'),
      'packages/b/src/b.ts': GOOD,
      'packages/b/tsconfig.json': tsconfig({
        compilerOptions: { strict: true, module: 'nodenext', target: 'esnext', types: ['nope'] },
      }),
    })
    const { status, stderr } = run(root)
    expect(status).toBe(1)
    expect(stderr).toMatch(/^packages\/b\/tsconfig\.json:1 typescript\/tsconfig-error .*'nope'/m)
    expect(stderr).not.toContain(UNNEEDED)
  })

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

describe('the environment', () => {
  test.each(['/usr/bin/true', '/nowhere/tsrs'])('cannot replace the compiler by %s', (path) => {
    const root = repo({ 'packages/a/src/a.ts': code('load()', 'save()') })
    expect(run(root, { env: { TSRS_BINARY: path } })).toEqual(
      failed(
        `packages/a/src/a.ts:4 ${FLOATING}`,
        `packages/a/src/a.ts:5 ${IGNORED}`,
        '2 problems in 1 files',
      ),
    )
  })

  test('cannot replace the native part of oxlint', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    const env = { NAPI_RS_NATIVE_LIBRARY_PATH: '/nowhere/oxlint.node', VP_VERSION: '1' }
    expect(run(root, { env })).toEqual(passed(1))
  })
})

test('fails for a jsconfig.json that hides errors from oxlint', () => {
  const root = repo({
    'packages/a/src/a.ts': 'export const a: number = "a"\n',
    'packages/a/src/jsconfig.json': '{"compilerOptions":{"noCheck":true}}',
  })
  expect(run(root).stderr).toContain('packages/a/src/jsconfig.json:1 no-project oxlint can use')
})

test('checks a file with two names in the project of each name', () => {
  const root = repo({ 'packages/a/src/a.ts': code('load()'), 'packages/b/src/b.ts': GOOD })
  symlinkSync(join(root, 'packages/a/src'), join(root, 'packages/b/src/linked'), 'dir')
  expect(run(root)).toEqual(
    failed(
      `packages/a/src/a.ts:4 ${FLOATING}`,
      `packages/b/src/linked/a.ts:4 ${FLOATING}`,
      '2 problems in 2 files',
    ),
  )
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

  test('finds unneeded comments in a linked or relative root', () => {
    const root = repo({
      'packages/a/src/a.ts': code(ALLOW, 'await load()', ALLOW_FLOATING, 'await load()'),
    })
    const folder = temporaryFolder()
    symlinkSync(root, join(folder, 'link'), 'dir')
    const expected = failed(
      `packages/a/src/a.ts:4 ${UNNEEDED}`,
      `packages/a/src/a.ts:6 ${UNNEEDED}`,
      '2 problems in 1 files',
    )
    expect(run(folder, { args: ['--root', join(folder, 'link')] })).toEqual(expected)
    expect(run(folder, { args: ['--root', 'link'] })).toEqual(expected)
    expect(run(join(folder, 'link'))).toEqual(expected)
    expect(run(join(root, 'packages/a'), { args: ['--root', '../..'] })).toEqual(expected)
    const file = join(folder, 'link/packages/a/src/a.ts')
    expect(run(folder, { args: ['--root', 'link', file] })).toEqual(expected)
  })

  test('fails on an empty selection', () => {
    const root = repo({ 'packages/a/src/a.test.ts': GOOD })
    expect(run(root)).toEqual(failed(`no source files found under ${root}`))
  })

  test('takes absolute paths through a symbolic link when the root is the real path', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD, 'packages/b/src/b.ts': GOOD })
    const link = join(temporaryFolder(), 'link')
    symlinkSync(root, link, 'dir')
    expect(run(root, { args: [join(link, 'packages/a/src')] })).toEqual(passed(1))
    expect(run(root, { args: [join(link, 'packages/*/src')] })).toEqual(passed(2))
  })

  test('a path outside the root exits with 2', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    const outside = join(repo({ 'packages/a/src/a.ts': GOOD }), 'packages/a/src')
    for (const path of [outside, relative(root, outside)]) {
      expect(run(root, { args: [path] })).toEqual({
        status: 2,
        stdout: '',
        stderr: `"${path}" is outside the root ${root}. Give a path inside it, or set --root to the repo of this path\n${USAGE}`,
      })
    }
  })

  test('a glob before the root is named as the reason', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    const path = join(dirname(root), '*', 'packages/a/src')
    expect(run(root, { args: [path] })).toEqual({
      status: 2,
      stdout: '',
      stderr: `"${path}" has a glob before the root ${root}. Write the path up to the root without a glob\n${USAGE}`,
    })
  })

  test('an unknown KIGU_COMPILER prints only the message', () => {
    const root = repo({ 'packages/a/src/a.ts': GOOD })
    for (const cli of [CLI, join(PACKAGE, 'types.mjs')]) {
      expect(run(root, { cli, compiler: 'tsc' })).toEqual(
        failed('Unknown KIGU_COMPILER "tsc", set it to tsrs or typescript, or unset it'),
      )
    }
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
