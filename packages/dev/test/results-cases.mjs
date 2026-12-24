export const prelude = `import type { Execution } from '@sozai/execution'
import type { AsyncResult, Result } from '@sozai/result'
declare global {
  namespace JSX {
    interface IntrinsicElements { button: { onClick?: () => void } }
    interface Element {}
  }
}
type R = Result<number, 'busy'>
declare function save(): R
declare function later(): AsyncResult<number, 'busy'>
declare function saveAsync(): Promise<R>
declare function exec(): Execution<number, 'busy'>
declare function never(): AsyncResult<undefined, never>
declare function nested(): Result<R, never>
declare class LazyPromise<T> extends Promise<T> {}
declare function lazy(): LazyPromise<R>
declare function like(): PromiseLike<R>
declare function on(cb: () => void): void
declare const ok: boolean
declare const held: Promise<R>
declare const execution: Execution<number, 'busy'>
declare function wrap(): { p: Promise<R> }
declare const okValue: (v: undefined) => Result<undefined, never>
declare const go: () => R
declare function choose(x: string): void
declare function choose(x: number): R
declare function onString(cb: (x: string) => void): void
declare function onResult(cb: () => R): void
declare class OKResult { local: number }
declare function other(): OKResult
`

export const bad = [
  'save()',
  'later()',
  'await saveAsync()',
  'exec()',
  'void exec()',
  'await exec()',
  'void never()',
  'void exec().recover(() => okValue(undefined))',
  'nested()',
  'void lazy()',
  'void like()',
  'generic()',
  'ok && save()',
  'ok ? save() : undefined',
  'on(() => save())',
  'on(save)',
  'on(() => void later())',
  'wrap().p.catch(() => {})',
  'held.catch(() => save())',
  'held.catch(save)',
  'const a: { go: () => void } = { go: save }',
  'const b: { go: () => void } = { go }',
  'const c: { go: () => void } = { go() { return save() } }',
  'const d = <button onClick={save} />',
  'const e = <button onClick={ok ? save : undefined} />',
  'saveAsync().catch(() => {})',
  'execution',
  'void execution',
  'on(saveAsync)',
]

export const good = [
  'await never()',
  'await exec().recover(() => okValue(undefined))',
  'await later().or(1)',
  'held.catch(() => {})',
  ';(held).catch(() => {})',
  'other()',
  'onString(choose)',
  'onResult(save)',
  'const result = save()',
  'if (!result.ok) return result',
  'return held',
]
