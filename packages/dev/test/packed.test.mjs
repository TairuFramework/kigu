import { spawnSync } from 'node:child_process'
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'

import { project, temporaryFolder } from './project.mjs'

const PACKAGE = resolve(import.meta.dirname, '..')
const WORKSPACE = readFileSync(join(PACKAGE, '../../pnpm-workspace.yaml'), 'utf8')
const ALLOW_BUILDS = WORKSPACE.match(/^allowBuilds:\n(?: .*\n)+/m)[0]
const TIMEOUT = 180_000

const good = `import type { Result } from '@sozai/result'
declare function save(): Result<number, 'busy'>
if (!save().ok) throw new Error('not saved')
`
const bad = `import type { Result } from '@sozai/result'
declare function load(): Promise<void>
declare function save(): Result<number, 'busy'>
load()
save()
export const a: number = 'a'
`

function run(cwd, command, args) {
  const { error, status, stdout, stderr } = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CI: 'true' },
  })
  if (error) throw error
  return { status, output: `${stdout}${stderr}` }
}

function succeed(cwd, command, args) {
  const { status, output } = run(cwd, command, args)
  if (status !== 0) throw new Error(`${command} ${args.join(' ')} failed in ${cwd}:\n${output}`)
  return output
}

function pack() {
  const root = temporaryFolder()
  const folder = join(root, 'packages/dev')
  writeFileSync(join(root, 'pnpm-workspace.yaml'), WORKSPACE)
  cpSync(PACKAGE, folder, {
    recursive: true,
    filter: (path) => path !== join(PACKAGE, 'node_modules'),
  })
  succeed(folder, 'pnpm', ['pack', '--pack-destination', root])
  return join(
    root,
    readdirSync(root).find((name) => name.endsWith('.tgz')),
  )
}

function install(archive, nodeLinker) {
  const scripts = {
    code: 'kigu-check-code --root ../..',
    types: 'kigu-types --noEmit',
  }
  const root = project({
    'package.json': JSON.stringify({
      name: 'consumer',
      private: true,
      type: 'module',
      devDependencies: { '@kigu/dev': `file:${archive}` },
    }),
    'pnpm-workspace.yaml': `packages:\n  - packages/*\nnodeLinker: ${nodeLinker}\n${ALLOW_BUILDS}`,
    '.gitignore': 'node_modules\n',
    'error-codes.json': '{ "namespace": "EK", "public": [] }\n',
    'packages/a/package.json': JSON.stringify({
      name: 'a',
      type: 'module',
      scripts,
      dependencies: { '@sozai/result': '^0.3.0' },
      devDependencies: { '@types/node': '^26.6.12' },
    }),
    'packages/a/tsconfig.json': JSON.stringify({
      extends: '../../node_modules/@kigu/dev/tsconfig.json',
      compilerOptions: { types: ['node'] },
      include: ['src'],
    }),
    'packages/a/src/a.ts': good,
  })
  succeed(root, 'pnpm', ['install', '--no-frozen-lockfile'])
  succeed(root, 'git', ['init', '--quiet'])
  succeed(root, 'git', ['add', '.'])
  return root
}

test.each(['isolated', 'hoisted'])(
  'the packed commands work with %s node_modules',
  (nodeLinker) => {
    const root = install(pack(), nodeLinker)
    const inPackage = join(root, 'packages/a')
    const bin = (name) => join(root, 'node_modules/.bin', name)
    const project = ['--noEmit', '-p', 'packages/a']

    expect(run(root, bin('kigu-check-code'), [])).toEqual({
      status: 0,
      output: '1 files checked\n',
    })
    expect(run(root, bin('kigu-types'), project)).toEqual({ status: 0, output: '' })
    expect(succeed(inPackage, 'pnpm', ['run', 'code'])).toContain('1 files checked\n')
    succeed(inPackage, 'pnpm', ['run', 'types'])
    expect(run(root, bin('kigu-check-comments'), ['count'])).toEqual({
      status: 0,
      output: 'Total: 0 comments, 0 lines, 0 files\n',
    })
    expect(run(root, bin('kigu-check-error-codes'), ['check'])).toEqual({ status: 0, output: '' })

    writeFileSync(join(inPackage, 'src/a.ts'), bad)
    const rules = [
      'packages/a/src/a.ts:4 typescript/no-floating-promises ',
      'packages/a/src/a.ts:5 ignored-result ',
      'packages/a/src/a.ts:6 type-error TS2322: ',
      '3 problems in 1 files\n',
    ]
    for (const { status, output } of [
      run(root, bin('kigu-check-code'), []),
      run(inPackage, 'pnpm', ['run', 'code']),
    ]) {
      expect(status).toBe(1)
      for (const rule of rules) expect(output).toContain(rule)
    }
    for (const { status, output } of [
      run(root, bin('kigu-types'), project),
      run(inPackage, 'pnpm', ['run', 'types']),
    ]) {
      expect(status).not.toBe(0)
      expect(output).toContain('TS2322')
    }
  },
  TIMEOUT,
)
