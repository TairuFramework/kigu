import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'

import { toolPath } from '../toolchain.mjs'

const require = createRequire(import.meta.url)
const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'))
const toolchain = pathToFileURL(resolve(import.meta.dirname, '../toolchain.mjs')).href

function run(compiler, body) {
  const { KIGU_COMPILER, ...env } = process.env
  if (compiler !== undefined) env.KIGU_COMPILER = compiler
  const script = `import * as toolchain from ${JSON.stringify(toolchain)}\n${body}`
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env,
  })
}

test('tsrs follows the pinned TypeScript version', () => {
  const pinned = manifest.dependencies.typescript
  expect(pinned).toMatch(/^\d+\.\d+\.\d+$/)
  expect(require('tsrs').typescriptVersion).toBe(pinned)
})

test('tsgolint follows the pinned TypeScript version', () => {
  const [major, minor, patch] = manifest.devDependencies['oxlint-tsgolint'].split('.')
  expect(`${major}.${minor}.${Math.floor(patch / 1000)}`).toBe(manifest.dependencies.typescript)
})

test.each([
  ['tsrs', 'tsrs'],
  ['tsrs', 'tsrs-lint'],
  ['oxlint', 'oxlint'],
  ['typescript', 'tsc'],
  ['tsx', 'tsx'],
])('finds %s/%s', (name, bin) => expect(existsSync(toolPath(name, bin))).toBe(true))

test('says what to do when a package has no such executable', () => {
  expect(() => toolPath('tsrs', 'missing')).toThrow(
    'tsrs has no executable named missing, check the version pinned by @kigu/dev',
  )
})

test('rejects another name for a package with a single executable', () => {
  expect(() => toolPath('tsx', 'missing')).toThrow('tsx has no executable named missing')
})

test.each([
  [undefined, 'tsrs', 'tsrs-lint'],
  ['tsrs', 'tsrs', 'tsrs-lint'],
  ['typescript', 'typescript', 'tsgolint.js'],
])('with KIGU_COMPILER=%s uses %s', (value, compiler, backend) => {
  const result = run(
    value,
    `const { API, TypeFlags, ts } = await toolchain.loadCompiler()
const api = new API()
const { sourceFile } = api.createSourceFile('/sample.ts', 'run()')
const call = ts.isCallExpression(sourceFile.statements[0].expression)
api.close()
console.log(JSON.stringify({
  compiler: toolchain.COMPILER,
  version: toolchain.compilerVersion(),
  backend: toolchain.lintBackend(),
  flags: typeof TypeFlags.Never,
  call,
}))`,
  )
  expect(result.stderr).toBe('')
  const output = JSON.parse(result.stdout)
  expect(output).toMatchObject({
    compiler,
    version: manifest.dependencies.typescript,
    flags: 'number',
    call: true,
  })
  expect(basename(output.backend)).toBe(backend)
  expect(existsSync(output.backend)).toBe(true)
})

test('rejects an unknown KIGU_COMPILER value', () => {
  const result = run('tsc', '')
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(
    'Unknown KIGU_COMPILER "tsc", set it to tsrs or typescript, or unset it',
  )
})
