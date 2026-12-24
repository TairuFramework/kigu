import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { toolPath } from '../toolchain.mjs'

const cli = resolve(import.meta.dirname, '../types.mjs')
const tsc = toolPath('typescript', 'tsc')
const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'))
const pinned = manifest.dependencies.typescript
const roots = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const tsconfig = (include) =>
  JSON.stringify({ compilerOptions: { strict: true, types: [] }, include })

const valid = 'export const a: number = 1\n'
const invalid = "export const b: number = 'b'\n"

function project(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kigu-types-'))
  roots.push(root)
  mkdirSync(join(root, 'bin'))
  const all = { 'tsconfig.json': tsconfig(['*.ts']), 'a.ts': valid, ...files }
  for (const [path, text] of Object.entries(all)) writeFileSync(join(root, path), text)
  return root
}

function fakeTSC(root, script) {
  const path = join(root, 'bin', 'tsc')
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o755)
}

const printsVersion = (version) => `[ "$1" = "--version" ] && echo "Version ${version}"`

function spawn({ root, script, args, compiler }) {
  const { KIGU_COMPILER, ...env } = process.env
  env.PATH = join(root, 'bin')
  if (compiler !== undefined) env.KIGU_COMPILER = compiler
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', env })
}

function run(root, { args = ['--noEmit'], compiler } = {}) {
  return spawn({ root, script: cli, args, compiler })
}

test('passes on a correct project', () => {
  const root = project()
  fakeTSC(root, printsVersion(pinned))
  const result = run(root)
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
})

test('reports a type error like tsc', () => {
  const root = project({ 'b.ts': invalid })
  const args = ['--noEmit', '--pretty', 'false']
  const expected = spawn({ root, script: tsc, args })
  const result = run(root, { args })
  expect(expected.stdout).toContain('TS2322')
  expect(result.stdout).toBe(expected.stdout)
  expect(result.status).toBe(expected.status)
})

test('checks with its own compiler when TSRS_BINARY names another', () => {
  const root = project({ 'b.ts': invalid })
  const env = { ...process.env, TSRS_BINARY: '/usr/bin/true', PATH: join(root, 'bin') }
  const args = [cli, '--noEmit']
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env })
  expect(result.stdout).toContain('TS2322')
  expect(result.status).not.toBe(0)
})

test('passes arguments on', () => {
  const root = project({ 'b.ts': invalid, 'tsconfig.test.json': tsconfig(['a.ts']) })
  expect(run(root).status).not.toBe(0)
  const result = run(root, {
    args: ['--noEmit', '--skipLibCheck', '-p', 'tsconfig.test.json'],
  })
  expect(result.status).toBe(0)
})

test('fails on another tsc version', () => {
  const root = project()
  fakeTSC(root, printsVersion('7.1.1'))
  const result = run(root, { args: [] })
  expect(result.status).toBe(1)
  expect(result.stderr).toBe(
    `tsc is 7.1.1, but type checks follow TypeScript ${pinned}. Use ${pinned} in this package.\n`,
  )
  expect(existsSync(join(root, 'a.js'))).toBe(false)
})

test('fails when tsc fails, with its exit status and stderr', () => {
  const root = project()
  fakeTSC(root, 'echo "broken install" >&2; exit 3')
  const result = run(root)
  expect(result.status).toBe(1)
  expect(result.stderr).toBe(
    `tsc --version failed: exit 3\nbroken install\nRepair it, or use TypeScript ${pinned} in this package.\n`,
  )
})

test('fails when tsc prints something else', () => {
  const root = project()
  fakeTSC(root, 'echo "tsc 7"')
  const result = run(root)
  expect(result.status).toBe(1)
  expect(result.stderr).toBe(
    `tsc --version did not print a version. Use TypeScript ${pinned} in this package.\n`,
  )
})

test('runs without tsc on PATH', () => {
  const result = run(project())
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
})

test.each(['tsrs', 'typescript'])('works with %s', (compiler) => {
  const root = project()
  const version = run(root, { args: ['--version'], compiler })
  expect(version.stdout.includes('tsrs')).toBe(compiler === 'tsrs')
  expect(run(root, { compiler }).status).toBe(0)
  writeFileSync(join(root, 'b.ts'), invalid)
  const result = run(root, { compiler })
  expect(result.status).not.toBe(0)
  expect(result.stdout).toContain('TS2322')
})
