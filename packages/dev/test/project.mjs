import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished } from 'vitest'

const PUBLISHED = ['@sozai/result', '@sozai/execution', '@sozai/async']

const NEXT = {
  '@sozai/result': `export declare class OKResult<V> { readonly ok: true; readonly value: V }
export declare class ErrorResult<E> { readonly ok: false; readonly error: E }
export type Result<V, E> = OKResult<V> | ErrorResult<E>
export declare class AsyncResult<V, E> implements PromiseLike<Result<V, E>> {
  then: Promise<Result<V, E>>['then']
  or(value: V): Promise<V>
  recover<W>(fn: (error: E) => Result<W, never>): AsyncResult<V | W, never>
}
`,
  '@sozai/execution': `import { AsyncResult } from '@sozai/result'

export declare class Execution<V, E> extends AsyncResult<V, E | 'interrupted'> { private lazy: true }
`,
}

function put(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function linkPublished(root) {
  mkdirSync(join(root, 'node_modules/@sozai'), { recursive: true })
  for (const name of PUBLISHED) {
    const installed = dirname(findPackageJSON(name, import.meta.url))
    symlinkSync(installed, join(root, 'node_modules', name), 'dir')
  }
}

function writeNext(root) {
  for (const [name, declarations] of Object.entries(NEXT)) {
    const manifest = {
      name,
      version: '0.0.0',
      type: 'module',
      exports: { '.': { types: './index.d.ts' } },
    }
    put(join(root, 'node_modules', name, 'package.json'), JSON.stringify(manifest))
    put(join(root, 'node_modules', name, 'index.d.ts'), declarations)
  }
}

export function temporaryFolder() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'kigu-project-')))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

export function project(files, { sozai } = {}) {
  const root = temporaryFolder()
  for (const [path, text] of Object.entries(files)) put(join(root, path), text)
  if (sozai === 'published') linkPublished(root)
  if (sozai === 'next') writeNext(root)
  return root
}
