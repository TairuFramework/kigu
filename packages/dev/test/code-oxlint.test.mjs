import { spawnSync } from 'node:child_process'
import { chmodSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, onTestFinished, test, vi } from 'vitest'

import { runOxlint } from '../code/oxlint.mjs'
import { project, temporaryFolder } from './project.mjs'

const tools = vi.hoisted(() => ({}))

vi.mock('../toolchain.mjs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    lintBackend: () => tools.backend ?? actual.lintBackend(),
    toolPath: (packageName, bin) => tools[packageName] ?? actual.toolPath(packageName, bin),
  }
})

const FLOATING = 'typescript/no-floating-promises'
const MISUSED = 'typescript/no-misused-promises'
const SWITCH = 'typescript/switch-exhaustiveness-check'
const TYPE = 'type-error'
const WAIT =
  'wait for it with await, handle the error, or use void if the function handles its own errors'
const HANDLE =
  'the caller does not wait for this promise; handle its errors in the function, then pass () => void load()'

const PRELUDE = `declare function load(): Promise<void>
declare function thenable(): PromiseLike<void>
declare function on(listener: () => void): void
declare function report(error: unknown): void
declare const kind: 'a' | 'b'
`
const LINE = PRELUDE.split('\n').length

const tsconfig = (compilerOptions = {}, include = ['src']) =>
  JSON.stringify({
    compilerOptions: { strict: true, module: 'nodenext', types: [], ...compilerOptions },
    include,
  })

function setup(sources, files = {}) {
  const root = project({
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.json': tsconfig(),
    ...sources,
    ...files,
  })
  return { root, files: Object.keys(sources).map((path) => join(root, path)) }
}

const snippet = (code) => ({ 'src/a.ts': `${PRELUDE}${code}\nexport {}\n` })
const places = (findings) => findings.map(({ file, line, rule }) => ({ file, line, rule }))
const at = (file, line, rule) => ({ file, line, rule })

async function throwsWith(input, ...parts) {
  const error = await runOxlint(input).then(
    () => undefined,
    (reason) => reason,
  )
  for (const part of parts) expect(error?.message).toContain(part)
}

async function withTools(replaced, run) {
  Object.assign(tools, replaced)
  try {
    return await run()
  } finally {
    for (const name of Object.keys(replaced)) delete tools[name]
  }
}

test.each([
  [FLOATING, 'load()', WAIT],
  [FLOATING, 'thenable()', WAIT],
  [MISUSED, 'on(async () => {})', HANDLE],
  [SWITCH, "switch (kind) { case 'a': break }", expect.stringContaining('"b"')],
])('%s fails on %s', async (rule, code, message) => {
  expect(await runOxlint(setup(snippet(code)))).toEqual({
    findings: [{ file: 'src/a.ts', line: LINE, rule, message }],
    unused: [],
  })
})

test.each([
  'await load()',
  'void load()',
  'load().catch(report)',
  'on(() => void load())',
  "switch (kind) { case 'a': break; default: }",
])('accepts %s', async (code) => {
  const { findings } = await runOxlint(setup(snippet(`${code}\nload()`)))
  expect(places(findings)).toEqual([at('src/a.ts', LINE + 1, FLOATING)])
})

test.each(['// no default', '// No Default', '/* no default */'])(
  'the comment %s does not complete a switch',
  async (comment) => {
    const source = snippet(`switch (kind) {\n  case 'a': break\n  ${comment}\n}`)
    const { findings } = await runOxlint(setup(source))
    expect(places(findings)).toEqual([at('src/a.ts', LINE, SWITCH)])
  },
)

test('a missing export is a type error', async () => {
  const input = setup({
    'src/a.ts': "import { missing } from './b.js'\nexport const a = missing\n",
    'src/b.ts': 'export const b = 1\n',
  })
  expect(await runOxlint(input)).toEqual({
    findings: [
      {
        file: 'src/a.ts',
        line: 1,
        rule: TYPE,
        message: expect.stringMatching(/^TS2305: .*'missing'/),
      },
    ],
    unused: [],
  })
})

test('a type error in a dependency declaration does not count', async () => {
  const input = setup(
    { 'src/a.ts': "import { x } from 'dep'\nexport const a: string = x\n" },
    {
      'tsconfig.json': tsconfig({ skipLibCheck: false }),
      'node_modules/dep/package.json': JSON.stringify({ name: 'dep', types: './index.d.ts' }),
      'node_modules/dep/index.d.ts': 'export declare const x: number\nexport type Y = Missing\n',
    },
  )
  const { findings } = await runOxlint(input)
  expect(places(findings).filter(({ file }) => file === 'src/a.ts')).toEqual([
    at('src/a.ts', 2, TYPE),
  ])
  expect(places(findings).filter(({ file }) => file !== 'src/a.ts')).toEqual([])
})

test('a missing types entry is a finding on the tsconfig', async () => {
  const input = setup(
    { 'src/a.ts': 'export const a = 1\n' },
    { 'tsconfig.json': tsconfig({ types: ['nope'] }) },
  )
  expect(await runOxlint(input)).toEqual({
    findings: [
      {
        file: 'tsconfig.json',
        line: 1,
        rule: 'typescript/tsconfig-error',
        message: "Invalid tsconfig: Cannot find type definition file for 'nope'.",
      },
    ],
    unused: [],
  })
})

test('an environment variable cannot hide tsconfig errors', async () => {
  vi.stubEnv('OXLINT_TSGOLINT_DANGEROUSLY_SUPPRESS_PROGRAM_DIAGNOSTICS', 'true')
  onTestFinished(() => vi.unstubAllEnvs())
  const input = setup(
    { 'src/a.ts': 'export const a = 1\n' },
    { 'tsconfig.json': tsconfig({ types: ['nope'] }) },
  )
  const { findings } = await runOxlint(input)
  expect(places(findings)).toEqual([at('tsconfig.json', 1, 'typescript/tsconfig-error')])
})

test('lost global types are findings on the tsconfig', async () => {
  const input = setup(
    { 'src/a.ts': 'export const a = (value: string) => value\n' },
    { 'tsconfig.json': tsconfig({ noLib: true }) },
  )
  const names = [
    'Array',
    'Boolean',
    'CallableFunction',
    'Function',
    'IArguments',
    'NewableFunction',
    'Number',
    'Object',
    'RegExp',
    'String',
  ]
  expect(await runOxlint(input)).toEqual({
    findings: names.map((name) => ({
      file: 'tsconfig.json',
      line: 1,
      rule: TYPE,
      message: `TS2318: Cannot find global type '${name}'.`,
    })),
    unused: [],
  })
})

test('keeps a finding without a rule', async () => {
  const input = setup({ 'src/a.ts': 'export const = 1\n' })
  const { findings } = await runOxlint(input)
  expect(places(findings)).toContainEqual(at('src/a.ts', 1, 'oxlint'))
})

test.each(['oxlint', 'eslint'])('collects an unused %s comment', async (tool) => {
  const input = setup({ 'src/a.ts': `export const a = 1\n// ${tool}-disable-next-line\n\n` })
  expect(await runOxlint(input)).toEqual({ findings: [], unused: [{ file: 'src/a.ts', line: 2 }] })
})

test('own oxlint configuration and ignore files change nothing', async () => {
  const off = JSON.stringify({
    rules: { 'typescript/no-floating-promises': 'off' },
    ignorePatterns: ['**/*'],
  })
  const sources = { ...snippet('load()'), 'src/.hidden/b.ts': `${PRELUDE}load()\nexport {}\n` }
  const input = setup(sources, {
    '.oxlintrc.json': off,
    'src/.oxlintrc.json': off,
    '.eslintignore': 'src/a.ts\n',
    '.gitignore': 'src/a.ts\n',
  })
  const { findings } = await runOxlint(input)
  expect(places(findings)).toEqual([
    at('src/.hidden/b.ts', LINE, FLOATING),
    at('src/a.ts', LINE, FLOATING),
  ])
})

test('checks a file behind a linked folder with the options of the folder that links it', async () => {
  const root = project({
    'tsconfig.json': tsconfig({ strict: false, noUnusedLocals: true }),
    'shared/a.ts': 'export function f(a) {\n  const unused = 1\n  return a\n}\n',
  })
  symlinkSync(join(root, 'shared'), join(root, 'src'), 'dir')
  const { findings } = await runOxlint({ root, files: [join(root, 'src/a.ts')] })
  expect(findings).toEqual([
    { file: 'src/a.ts', line: 2, rule: TYPE, message: expect.stringMatching(/^TS6133: /) },
  ])
})

test('reads a file name that starts with a dash as a file', async () => {
  const input = setup(
    { '-a.ts': `${PRELUDE}load()\nexport {}\n` },
    { 'tsconfig.json': tsconfig({}, ['*.ts']) },
  )
  const { findings } = await runOxlint(input)
  expect(places(findings)).toEqual([at('-a.ts', LINE, FLOATING)])
})

test('names files from a root that is a symbolic link', async () => {
  const { root: real } = setup(snippet('load()'))
  const root = join(temporaryFolder(), 'linked')
  symlinkSync(real, root, 'dir')
  for (const base of [real, root]) {
    const { findings } = await runOxlint({ root, files: [join(base, 'src/a.ts')] })
    expect(places(findings)).toEqual([at('src/a.ts', LINE, FLOATING)])
  }
})

test('keeps all of 5000 findings', async () => {
  const { findings } = await runOxlint(setup(snippet('load()\n'.repeat(5000))))
  expect(places(findings)).toEqual(
    Array.from({ length: 5000 }, (_, index) => at('src/a.ts', LINE + index, FLOATING)),
  )
}, 60_000)

test('does not start oxlint without files', async () => {
  const { root } = setup(snippet('load()'))
  const result = await withTools({ oxlint: join(root, 'missing.js') }, () =>
    runOxlint({ root, files: [] }),
  )
  expect(result).toEqual({ findings: [], unused: [] })
})

describe('throws', () => {
  test('when the backend does not start', async () => {
    const input = setup(snippet('load()'))
    const backend = join(input.root, 'missing-backend')
    await withTools({ backend }, () => throwsWith(input, 'did not report', backend))
  })

  test('when the backend fails', async () => {
    const input = setup(snippet('load()'), {
      'backend.js': '#!/usr/bin/env node\nprocess.exit(3)\n',
    })
    const backend = join(input.root, 'backend.js')
    chmodSync(backend, 0o755)
    await withTools({ backend }, () => throwsWith(input, 'did not report', 'exit status: 3'))
  })

  test('when oxlint checks fewer files than given', async () => {
    const { root, files } = setup(snippet('load()'))
    const input = { root, files: [...files, join(root, 'src/gone.ts')] }
    await throwsWith(input, 'checked 1 of 2 files', '"number_of_files": 1')
  })

  test.each([
    ['next to other files', ['src/a.ts', 'src/b.min.ts']],
    ['alone', ['src/b.min.ts']],
  ])('on a minified file %s', async (_name, paths) => {
    const sources = Object.fromEntries(paths.map((path) => [path, 'export const a = 1\n']))
    await throwsWith(
      setup(sources),
      'oxlint always skips minified files (*.min.*), rename them or leave them out',
    )
  })

  const report = (diagnostics) => JSON.stringify({ diagnostics, number_of_files: 1 })
  const finding = { message: 'broken', filename: 'src/a.ts', labels: [] }

  test.each([
    ['with 1 and no findings', 1, []],
    ['with 2', 2, []],
    ['with 2 after a finding', 2, [finding]],
  ])('when oxlint ends %s', async (_name, status, diagnostics) => {
    const input = setup(snippet('load()'), {
      'oxlint.js': `console.log(${JSON.stringify(report(diagnostics))})
console.error('the reason')
process.exitCode = ${status}
`,
    })
    await withTools({ oxlint: join(input.root, 'oxlint.js') }, () =>
      throwsWith(input, `oxlint ended with exit code ${status}`, 'the reason'),
    )
  })

  test('when oxlint ends by a signal', async () => {
    const input = setup(snippet('load()'), {
      'oxlint.js': "console.log('partial')\nprocess.kill(process.pid, 'SIGKILL')\n",
    })
    await withTools({ oxlint: join(input.root, 'oxlint.js') }, () => throwsWith(input, 'SIGKILL'))
  })
})

const module = pathToFileURL(resolve(import.meta.dirname, '../code/oxlint.mjs')).href

test.each(['tsrs', 'typescript'])('same findings with %s', (compiler) => {
  const { root, files } = setup(
    {
      'src/a.ts': `${PRELUDE}load()
on(async () => {})
switch (kind) { case 'a': break }
export const wrong: number = 'a'
// oxlint-disable-next-line
export const b = 1
`,
      'lost/b.ts': 'export const b = 1\n',
    },
    { 'lost/tsconfig.json': tsconfig({ types: ['nope'] }, ['*.ts']) },
  )
  const script = `import { runOxlint } from ${JSON.stringify(module)}
console.log(JSON.stringify(await runOxlint(${JSON.stringify({ root, files })})))`
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, KIGU_COMPILER: compiler, PATH: '' },
  })
  expect(result.stderr).toBe('')
  const { findings, unused } = JSON.parse(result.stdout)
  expect(places(findings)).toEqual([
    at('lost/tsconfig.json', 1, 'typescript/tsconfig-error'),
    at('src/a.ts', LINE, FLOATING),
    at('src/a.ts', LINE + 1, MISUSED),
    at('src/a.ts', LINE + 2, SWITCH),
    at('src/a.ts', LINE + 3, TYPE),
  ])
  expect(unused).toEqual([{ file: 'src/a.ts', line: LINE + 4 }])
})
