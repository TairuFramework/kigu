import { symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { runOxlint } from '../code/oxlint.mjs'
import { groupByProject } from '../code/projects.mjs'
import { selectFiles } from '../code/select.mjs'
import { loadCompiler } from '../toolchain.mjs'
import { project, temporaryFolder } from './project.mjs'

const SOURCE = 'export const value = 1\n'
const MISSING = 'not part of a TypeScript project, add it to a tsconfig.json'
const JSCONFIG =
  'oxlint can use this file instead of the tsconfig.json, remove it or move its settings to a tsconfig.json'
const BASE_URL = "Option 'baseUrl' has been removed. Please remove it from your configuration."

let api

beforeAll(async () => {
  const compiler = await loadCompiler()
  api = new compiler.API()
})

afterAll(() => api.close())

const json = (value) => JSON.stringify(value)
const include = (...paths) => json({ include: paths })
const solution = (...paths) => json({ files: [], references: paths.map((path) => ({ path })) })
const sources = (...paths) => Object.fromEntries(paths.map((path) => [path, SOURCE]))
const local = (root, files) => files.map((file) => relative(root, file))
const finding = (file, message) => ({ file, line: 1, rule: 'no-project', message })
const onlyAs = (path) => `the project knows this file only as ${path}, include it by this path`

function link(target, path) {
  symlinkSync(target, path, 'dir')
  return path
}

function expectSources(projects) {
  for (const [config, list] of projects) {
    const snapshot = api.createSnapshot({ openProjects: [config] })
    const { program } = snapshot.getConfiguredProject(config)
    for (const file of list) expect(program.getSourceFile(file), file).toBeDefined()
    snapshot.dispose()
  }
}

function group(root, files = selectFiles({ root })) {
  const { projects, findings } = groupByProject({ api, root, files })
  expectSources(projects)
  const grouped = Object.fromEntries(
    [...projects].map(([config, list]) => [relative(root, config), local(root, list)]),
  )
  return { projects: grouped, findings }
}

describe('selectFiles', () => {
  test('selects source files of packages and apps', () => {
    const root = project(
      sources(
        'packages/b/src/z.cts',
        'packages/a/src/index.ts',
        'packages/a/src/deep/view.tsx',
        'packages/a/src/.hidden/x.ts',
        'apps/web/src/main.mts',
        'packages/a/src/plain.js',
        'packages/a/src/data.json',
        'packages/a/scripts/build.ts',
        'other/src/x.ts',
        'src/x.ts',
      ),
    )
    const files = selectFiles({ root })
    expect(files).toEqual(
      [
        'apps/web/src/main.mts',
        'packages/a/src/.hidden/x.ts',
        'packages/a/src/deep/view.tsx',
        'packages/a/src/index.ts',
        'packages/b/src/z.cts',
      ].map((path) => join(root, path)),
    )
  })

  test('leaves out tests, stories, generated files and declarations', () => {
    const root = project(
      sources(
        'packages/a/src/kept.ts',
        'packages/a/src/testing.ts',
        'packages/a/src/gen.ts',
        'packages/a/src/a.test.ts',
        'packages/a/src/a.test.utils.tsx',
        'packages/a/src/a.stories.tsx',
        'packages/a/src/a.gen.ts',
        'packages/a/src/a.gen.tsx',
        'packages/a/src/a.d.ts',
        'packages/a/src/a.d.mts',
        'packages/a/src/a.d.cts',
        'packages/a/src/a.d.css.ts',
        'packages/a/src/__generated__/a.ts',
        'packages/a/src/node_modules/b/a.ts',
      ),
    )
    expect(local(root, selectFiles({ root }))).toEqual([
      'packages/a/src/gen.ts',
      'packages/a/src/kept.ts',
      'packages/a/src/testing.ts',
    ])
  })

  test('--also adds, paths replace', () => {
    const root = project(
      sources(
        'packages/a/src/index.ts',
        'studio/src/app.tsx',
        'mcp-servers/one/src/a.ts',
        'mcp-servers/two/src/b.ts',
        'scripts/run.ts',
        'routes/(tabs)/[id].tsx',
      ),
    )
    const also = ['studio/src', 'mcp-servers/*/src', 'scripts/run.ts', 'packages/a/src']
    expect(local(root, selectFiles({ root, also }))).toEqual([
      'mcp-servers/one/src/a.ts',
      'mcp-servers/two/src/b.ts',
      'packages/a/src/index.ts',
      'scripts/run.ts',
      'studio/src/app.tsx',
    ])
    const paths = ['studio', 'mcp-servers/**/*.ts', 'routes/(tabs)/[id].tsx']
    expect(local(root, selectFiles({ root, paths }))).toEqual([
      'mcp-servers/one/src/a.ts',
      'mcp-servers/two/src/b.ts',
      'routes/(tabs)/[id].tsx',
      'studio/src/app.tsx',
    ])
    expect(local(root, selectFiles({ root, paths: [join(root, 'scripts')], also }))).toEqual([
      'mcp-servers/one/src/a.ts',
      'mcp-servers/two/src/b.ts',
      'packages/a/src/index.ts',
      'scripts/run.ts',
      'studio/src/app.tsx',
    ])
  })

  test.each([
    ['paths', 'missing'],
    ['paths', 'docs'],
    ['paths', 'packages/a/src/a.test.ts'],
    ['paths', 'packages/*/lib'],
    ['also', 'studo/src'],
  ])('a %s entry without files throws: %s', (option, path) => {
    const root = project({
      ...sources('packages/a/src/index.ts', 'packages/a/src/a.test.ts'),
      'docs/readme.md': '',
    })
    const entries = option === 'paths' ? ['packages/a/src', path] : [path]
    expect(() => selectFiles({ root, [option]: entries })).toThrow(`No source files in "${path}"`)
  })

  test('works without an apps folder', () => {
    const root = project(sources('packages/a/src/index.ts'))
    expect(local(root, selectFiles({ root }))).toEqual(['packages/a/src/index.ts'])
    expect(selectFiles({ root: project({}) })).toEqual([])
  })

  test('follows linked folders without looping', () => {
    const root = project(sources('packages/a/src/index.ts', 'shared/x.ts', 'outer/src/y.ts'))
    link(join(root, 'shared'), join(root, 'packages/a/src/shared'))
    link(join(root, 'packages/a/src'), join(root, 'shared/back'))
    link(join(root, 'outer'), join(root, 'packages/linked'))
    const all = [
      'packages/a/src/index.ts',
      'packages/a/src/shared/x.ts',
      'packages/linked/src/y.ts',
    ]
    for (const paths of [[], ['packages/**/*.ts'], [join(root, 'packages/*/src')]]) {
      expect(local(root, selectFiles({ root, paths }))).toEqual(all)
    }
  })

  test('counts a file reached by two routes once', () => {
    const real = project(sources('packages/a/src/i.ts'))
    const root = link(real, join(temporaryFolder(), 'linked'))
    link(join(real, 'packages/a/src'), join(real, 'alias'))
    const once = [join(real, 'packages/a/src/i.ts')]
    for (const entry of [
      join(root, 'packages/a/src/i.ts'),
      join(root, 'packages/*/src'),
      join(real, 'packages/a/src'),
      'packages/a/../a/src//i.ts',
      './packages/a',
    ]) {
      expect(selectFiles({ root, also: [entry] }), entry).toEqual(once)
    }
    const both = [join(real, 'alias/i.ts'), ...once]
    for (const entry of ['alias', join(root, 'alias')]) {
      expect(selectFiles({ root, also: [entry] }), entry).toEqual(both)
    }
  })

  test('moves an absolute path onto the real root and keeps links inside it', () => {
    const root = project(sources('shared/x.ts', 'packages/a/src/i.ts'))
    link(join(root, 'shared'), join(root, 'packages/linked'))
    const folder = temporaryFolder()
    const linked = link(root, join(folder, 'linked'))
    const inner = link(join(root, 'packages'), join(folder, 'inner'))
    const files = (path) => local(root, selectFiles({ root, paths: [path] }))
    expect(files(join(linked, 'packages/linked'))).toEqual(['packages/linked/x.ts'])
    expect(files(join(root, 'packages/linked'))).toEqual(['packages/linked/x.ts'])
    expect(files(join(inner, 'linked'))).toEqual(['packages/linked/x.ts'])
    expect(files(join(inner, '*/src'))).toEqual(['packages/a/src/i.ts'])
    expect(files('packages/../packages/a')).toEqual(['packages/a/src/i.ts'])
    expect(files(`../${relative(join(root, '..'), root)}/packages/a`)).toEqual([
      'packages/a/src/i.ts',
    ])
  })

  test('takes a name that exists and also works as a pattern as both', () => {
    const root = project(sources('x/[ab].ts', 'x/a.ts', 'x/c.ts', 'y/[ab]/one.ts', 'y/b/two.ts'))
    expect(local(root, selectFiles({ root, paths: ['x/[ab].ts'] }))).toEqual([
      'x/[ab].ts',
      'x/a.ts',
    ])
    expect(local(root, selectFiles({ root, paths: ['y/[ab]'] }))).toEqual([
      'y/[ab]/one.ts',
      'y/b/two.ts',
    ])
  })
})

describe('groupByProject', () => {
  test('gives each file the nearest project', () => {
    const root = project({
      'tsconfig.json': include('packages'),
      'packages/a/tsconfig.json': include('src'),
      ...sources('packages/a/src/index.ts', 'packages/b/src/index.ts'),
    })
    expect(group(root)).toEqual({
      projects: {
        'packages/a/tsconfig.json': ['packages/a/src/index.ts'],
        'tsconfig.json': ['packages/b/src/index.ts'],
      },
      findings: [],
    })
  })

  test('follows a tsconfig with only references', () => {
    const root = project({
      'packages/a/tsconfig.json': solution('./tsconfig.app.json', './node'),
      'packages/a/tsconfig.app.json': include('src'),
      'packages/a/node/tsconfig.json': include('../scripts'),
      ...sources('packages/a/src/index.ts', 'packages/a/scripts/run.ts'),
    })
    expect(group(root, selectFiles({ root, paths: ['packages'] }))).toEqual({
      projects: {
        'packages/a/node/tsconfig.json': ['packages/a/scripts/run.ts'],
        'packages/a/tsconfig.app.json': ['packages/a/src/index.ts'],
      },
      findings: [],
    })
  })

  test('takes a direct reference before a nested one, as oxlint does', async () => {
    const options = (compilerOptions) =>
      json({
        compilerOptions: { types: [], module: 'nodenext', ...compilerOptions },
        include: ['src'],
      })
    const root = project({
      'package.json': json({ type: 'module' }),
      'packages/a/tsconfig.json': solution('./one.json', './two.json'),
      'packages/a/one.json': solution('./deep.json'),
      'packages/a/deep.json': options({ strict: false }),
      'packages/a/two.json': options({ strict: true }),
      'packages/a/src/index.ts': 'export const length = (text: string | null) => text.length\n',
    })
    const files = selectFiles({ root })
    expect(group(root)).toEqual({
      projects: { 'packages/a/two.json': ['packages/a/src/index.ts'] },
      findings: [],
    })
    const { findings } = await runOxlint({ root, files })
    expect(findings.map(({ rule }) => rule)).toEqual(['type-error'])
  })

  test('reports a file that is in the program only through an import, as oxlint leaves the project', async () => {
    const root = project({
      'package.json': json({ type: 'module' }),
      'packages/a/tsconfig.json': json({
        compilerOptions: { types: [], module: 'nodenext', strict: false },
        files: ['src/index.ts'],
      }),
      'packages/a/src/index.ts': "export { length } from './length.js'\n",
      'packages/a/src/length.ts': 'export const length = (text: string | null) => text.length\n',
    })
    const files = selectFiles({ root })
    expect(group(root)).toEqual({
      projects: { 'packages/a/tsconfig.json': ['packages/a/src/index.ts'] },
      findings: [finding('packages/a/src/length.ts', MISSING)],
    })
    const { findings } = await runOxlint({ root, files })
    expect(findings.map(({ file, rule }) => [file, rule])).toEqual([
      ['packages/a/src/length.ts', 'type-error'],
    ])
  })

  test('survives references that point at each other', () => {
    const root = project({
      'packages/a/tsconfig.json': solution('./tsconfig.b.json'),
      'packages/a/tsconfig.b.json': solution('./tsconfig.json'),
      ...sources('packages/a/src/index.ts'),
    })
    expect(group(root)).toEqual({
      projects: {},
      findings: [finding('packages/a/src/index.ts', MISSING)],
    })
  })

  test('reports a file outside every project', () => {
    const root = project({
      'packages/a/tsconfig.json': include('src'),
      'packages/b/tsconfig.json': include('src/index.ts'),
      ...sources(
        'packages/a/src/index.ts',
        'packages/b/src/index.ts',
        'packages/b/src/loose.ts',
        'packages/c/src/one.ts',
        'packages/c/src/two.ts',
      ),
    })
    expect(group(root)).toEqual({
      projects: {
        'packages/a/tsconfig.json': ['packages/a/src/index.ts'],
        'packages/b/tsconfig.json': ['packages/b/src/index.ts'],
      },
      findings: [
        finding('packages/b/src/loose.ts', MISSING),
        finding('packages/c/src/one.ts', MISSING),
        finding('packages/c/src/two.ts', MISSING),
      ],
    })
  })

  test('reports a jsconfig.json nearer than the tsconfig.json once', () => {
    const root = project({
      'tsconfig.json': include('packages'),
      'packages/a/jsconfig.json': include('src'),
      ...sources('packages/a/src/one.ts', 'packages/a/src/two.ts', 'packages/b/src/one.ts'),
    })
    expect(group(root)).toEqual({
      projects: {
        'tsconfig.json': [
          'packages/a/src/one.ts',
          'packages/a/src/two.ts',
          'packages/b/src/one.ts',
        ],
      },
      findings: [finding('packages/a/jsconfig.json', JSCONFIG)],
    })
  })

  test('reports a jsconfig.json without any tsconfig.json', () => {
    const root = project({
      'packages/a/jsconfig.json': include('src'),
      ...sources('packages/a/src/one.ts'),
    })
    expect(group(root)).toEqual({
      projects: {},
      findings: [
        finding('packages/a/jsconfig.json', JSCONFIG),
        finding('packages/a/src/one.ts', MISSING),
      ],
    })
  })

  test('accepts a jsconfig.json next to or above the tsconfig.json, as oxlint does', async () => {
    const options = (strict) =>
      json({ compilerOptions: { types: [], module: 'nodenext', strict }, include: ['src'] })
    const root = project({
      'package.json': json({ type: 'module' }),
      'packages/jsconfig.json': json({ compilerOptions: { strict: false }, include: ['a/src'] }),
      'packages/a/jsconfig.json': options(false),
      'packages/a/tsconfig.json': options(true),
      'packages/a/src/index.ts': 'export const length = (text: string | null) => text.length\n',
    })
    expect(group(root).findings).toEqual([])
    const { findings } = await runOxlint({ root, files: selectFiles({ root }) })
    expect(findings.map(({ rule }) => rule)).toEqual(['type-error'])
  })

  test('does not look above the root', () => {
    const outer = project({
      'tsconfig.json': include('repo'),
      ...sources('repo/packages/a/src/index.ts'),
    })
    expect(group(join(outer, 'repo'))).toEqual({
      projects: {},
      findings: [finding('packages/a/src/index.ts', MISSING)],
    })
  })

  test.each([
    ['baseUrl', json({ compilerOptions: { baseUrl: '.' }, include: ['src'] }), [BASE_URL]],
    ['broken JSON', '{"include":[', ["']' expected.", 'No inputs were found']],
    [
      'text that is not JSON',
      'nope',
      ["'{' expected.", "'}' expected.", 'Property assignment expected.'],
    ],
    ['a missing extended package', json({ extends: '@no/pkg', include: ['src'] }), ["'@no/pkg'"]],
    ['a missing extended file', json({ extends: './no.json', include: ['src'] }), ['no.json']],
    ['a missing reference', solution('./no.json'), ["no.json' not found."]],
    ['a missing reference folder', solution('./no'), ['not found.']],
    ['an unknown option', json({ compilerOptions: { nope: 1 }, include: ['src'] }), ["'nope'"]],
  ])('reports an invalid tsconfig: %s', (_name, config, messages) => {
    const root = project({
      'packages/a/tsconfig.json': config,
      'packages/b/tsconfig.json': include('src'),
      ...sources('packages/a/src/one.ts', 'packages/a/src/two.ts', 'packages/b/src/index.ts'),
    })
    expect(group(root)).toEqual({
      projects: { 'packages/b/tsconfig.json': ['packages/b/src/index.ts'] },
      findings: messages.map((message) =>
        finding('packages/a/tsconfig.json', expect.stringContaining(message)),
      ),
    })
  })

  test('reports an invalid referenced tsconfig once and keeps its valid neighbour', () => {
    const root = project({
      'packages/a/tsconfig.json': solution('./tsconfig.bad.json', './tsconfig.app.json'),
      'packages/a/tsconfig.bad.json': json({
        compilerOptions: { baseUrl: '.' },
        include: ['test'],
      }),
      'packages/a/tsconfig.app.json': include('src'),
      ...sources('packages/a/src/index.ts', 'packages/a/test/one.ts', 'packages/a/test/two.ts'),
    })
    expect(group(root, selectFiles({ root, paths: ['packages'] }))).toEqual({
      projects: { 'packages/a/tsconfig.app.json': ['packages/a/src/index.ts'] },
      findings: [finding('packages/a/tsconfig.bad.json', BASE_URL)],
    })
  })

  test.each([
    [
      'type packages that are not installed',
      { compilerOptions: { types: ['one', 'two'] }, include: ['src'] },
      ["'one'", "'two'"],
    ],
    ['a listed file that does not exist', { files: ['src/index.ts', 'gone.ts'] }, ["gone.ts' not"]],
    [
      'noCheck',
      { compilerOptions: { noCheck: true }, include: ['src'] },
      ['noCheck hides type errors, remove it'],
    ],
  ])('reports and still groups a project with %s', (_name, config, messages) => {
    const root = project({
      'packages/a/tsconfig.json': json(config),
      ...sources('packages/a/src/index.ts'),
    })
    expect(group(root)).toEqual({
      projects: { 'packages/a/tsconfig.json': ['packages/a/src/index.ts'] },
      findings: messages.map((message) =>
        finding('packages/a/tsconfig.json', expect.stringContaining(message)),
      ),
    })
  })

  test('reports a linked file that its project knows only by another path', () => {
    const root = project({
      'packages/a/tsconfig.json': include('../../shared'),
      ...sources('shared/x.ts'),
    })
    link(join(root, 'shared'), join(root, 'packages/a/src'))
    const files = selectFiles({ root })
    expect(local(root, files)).toEqual(['packages/a/src/x.ts'])
    expect(group(root, files)).toEqual({
      projects: {},
      findings: [finding('packages/a/src/x.ts', onlyAs('shared/x.ts'))],
    })
  })

  test.each([
    [
      'one project includes both paths',
      { 'packages/a/tsconfig.json': include('src', '../../shared') },
      'packages/a/tsconfig.json',
    ],
    [
      'a later reference includes it',
      {
        'packages/a/tsconfig.json': solution('./tsconfig.real.json', './tsconfig.link.json'),
        'packages/a/tsconfig.real.json': include('../../shared'),
        'packages/a/tsconfig.link.json': include('src'),
      },
      'packages/a/tsconfig.link.json',
    ],
  ])('groups a linked file by its own path when %s', (_name, configs, config) => {
    const root = project({ ...configs, ...sources('shared/x.ts') })
    link(join(root, 'shared'), join(root, 'packages/a/src'))
    expect(group(root)).toEqual({
      projects: { [config]: ['packages/a/src/x.ts'] },
      findings: [],
    })
  })

  test('works when the root is a symbolic link', () => {
    const real = project({
      'packages/a/tsconfig.json': include('src'),
      ...sources('packages/a/src/index.ts', 'packages/b/src/loose.ts'),
    })
    const root = link(real, join(temporaryFolder(), 'linked'))
    const files = selectFiles({ root })
    expect(local(real, files)).toEqual(['packages/a/src/index.ts', 'packages/b/src/loose.ts'])
    for (const list of [files, files.map((file) => join(root, relative(real, file)))]) {
      const { projects, findings } = groupByProject({ api, root, files: list })
      expect([...projects]).toEqual([
        [join(real, 'packages/a/tsconfig.json'), [join(real, 'packages/a/src/index.ts')]],
      ])
      expect(findings).toEqual([finding('packages/b/src/loose.ts', MISSING)])
    }
  })

  test('matches a file behind a linked folder', () => {
    const root = project({ 'packages/a/tsconfig.json': include('src'), ...sources('shared/x.ts') })
    link(join(root, 'shared'), join(root, 'packages/a/src'))
    expect(group(root)).toEqual({
      projects: { 'packages/a/tsconfig.json': ['packages/a/src/x.ts'] },
      findings: [],
    })
  })
})

describe('project', () => {
  test.each([
    ['published', "import { Result } from '@sozai/result'\nexport const a = Result.ok(1)\n"],
    [
      'next',
      "import type { Execution } from '@sozai/execution'\nimport type { AsyncResult } from '@sozai/result'\nexport const a = (value: Execution<1, Error>): AsyncResult<1, Error | 'interrupted'> => value\n",
    ],
  ])('provides the %s Sozai types', (sozai, source) => {
    const root = project(
      {
        'package.json': json({ type: 'module' }),
        'tsconfig.json': json({
          compilerOptions: { module: 'nodenext', strict: true, skipLibCheck: true },
          include: ['src'],
        }),
        'src/index.ts': source,
      },
      { sozai },
    )
    const config = join(root, 'tsconfig.json')
    const snapshot = api.createSnapshot({ openProjects: [config] })
    const { program } = snapshot.getConfiguredProject(config)
    expect(program.getSemanticDiagnostics(join(root, 'src/index.ts'))).toEqual([])
    snapshot.dispose()
  })
})
