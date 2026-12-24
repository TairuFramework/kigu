import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

const COMPILERS = ['tsrs', 'typescript']
const OVERRIDE = /^(?:TSRS|NAPI_RS|OXLINT|OXC|VP)_/
const require = createRequire(import.meta.url)

function readCompiler() {
  const value = process.env.KIGU_COMPILER ?? 'tsrs'
  if (!COMPILERS.includes(value)) {
    console.error(
      `Unknown KIGU_COMPILER "${value}", set it to ${COMPILERS.join(' or ')}, or unset it`,
    )
    process.exit(1)
  }
  return value
}

export const COMPILER = readCompiler()

export function removeOverrides() {
  for (const name of Object.keys(process.env)) {
    if (OVERRIDE.test(name)) delete process.env[name]
  }
}

export function toolPath(packageName, bin) {
  const manifestPath = require.resolve(`${packageName}/package.json`)
  const { bin: entries } = require(manifestPath)
  const unscoped = packageName.split('/').at(-1)
  const entry =
    typeof entries === 'string' ? (bin === unscoped ? entries : undefined) : entries?.[bin]
  if (entry === undefined) {
    throw new Error(
      `${packageName} has no executable named ${bin}, check the version pinned by @kigu/dev`,
    )
  }
  return resolve(dirname(manifestPath), entry)
}

export function compilerVersion() {
  return COMPILER === 'tsrs'
    ? require('tsrs').typescriptVersion
    : require('typescript/package.json').version
}

export function lintBackend() {
  return COMPILER === 'tsrs'
    ? toolPath('tsrs', 'tsrs-lint')
    : toolPath('oxlint-tsgolint', 'tsgolint')
}

export async function loadCompiler() {
  removeOverrides()
  const [{ API, TypeFlags }, ts] = await Promise.all([
    import(`${COMPILER}/sync`),
    import(`${COMPILER}/ast`),
  ])
  return { API, TypeFlags, ts }
}
