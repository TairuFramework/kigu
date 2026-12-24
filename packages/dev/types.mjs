#!/usr/bin/env node
import { spawnSync } from 'node:child_process'

import { COMPILER, compilerVersion, removeOverrides, toolPath } from './toolchain.mjs'

function checkPathVersion(expected) {
  const { error, status, signal, stdout, stderr } = spawnSync('tsc', ['--version'], {
    encoding: 'utf8',
  })
  if (error?.code === 'ENOENT') return true

  if (error || status !== 0) {
    const reason = error?.message ?? signal ?? `exit ${status}\n${stderr.trim()}`.trim()
    console.error(
      `tsc --version failed: ${reason}\nRepair it, or use TypeScript ${expected} in this package.`,
    )
    return false
  }

  const found = /^Version (\d+\.\d+\.\d+)$/.exec(stdout.trim())?.[1]
  if (found === expected) return true

  console.error(
    found
      ? `tsc is ${found}, but type checks follow TypeScript ${expected}. Use ${expected} in this package.`
      : `tsc --version did not print a version. Use TypeScript ${expected} in this package.`,
  )
  return false
}

function compile(args) {
  const bin = COMPILER === 'tsrs' ? toolPath('tsrs', 'tsrs') : toolPath('typescript', 'tsc')
  const { error, status } = spawnSync(process.execPath, [bin, ...args], { stdio: 'inherit' })
  if (error) console.error(`Could not run ${bin}: ${error.message}. Reinstall @kigu/dev.`)
  return status ?? 1
}

removeOverrides()
process.exitCode = checkPathVersion(compilerVersion()) ? compile(process.argv.slice(2)) : 1
