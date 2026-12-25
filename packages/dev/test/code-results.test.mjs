import { spawnSync } from 'node:child_process'
import { mkdirSync, symlinkSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import { groupByProject } from '../code/projects.mjs'
import { checkResults } from '../code/results.mjs'
import { project, temporaryFolder } from './project.mjs'
import { bad, good, prelude } from './results-cases.mjs'

const RULE = 'ignored-result'
const ADVICE = 'use the result, or drop it with or() or recover()'
const OPEN = 'export async function run<T extends R>(generic: () => T) {'

const NEXT = `import { type AsyncResult, ErrorResult, OKResult, type Result } from '@sozai/result'
type R = Result<number, 'busy'>
declare function save(): R
declare function saveAsync(): Promise<R>
declare const held: Promise<R>
declare const ok: boolean
declare function on(cb: () => void): void
`

const PUBLISHED = `import { lazy } from '@sozai/async'
import type { AsyncResult, Result } from '@sozai/result'
declare function save(): Result<number, 'busy'>
declare function saveAsync(): Promise<Result<number, 'busy'>>
declare function later(): AsyncResult<number, 'busy'>
declare function safe(): Result<number, never>
declare function safeAsync(): Promise<Result<number, never>>
const delayed = () => lazy(saveAsync)
`

const TYPE_ROOTS = [dirname(dirname(findPackageJSON('@types/node', import.meta.url)))]

const tsconfig = ({ compilerOptions, ...options } = {}) =>
  JSON.stringify({
    compilerOptions: {
      strict: true,
      module: 'nodenext',
      target: 'esnext',
      jsx: 'preserve',
      types: [],
      noEmit: true,
      ...compilerOptions,
    },
    include: ['src'],
    ...options,
  })

function sources(files, options) {
  return project(
    { 'package.json': '{"type":"module"}', 'tsconfig.json': tsconfig(), ...files },
    options,
  )
}

const inside = (statements) => `${prelude}${OPEN}\n${statements.join('\n')}\n}\n`
const FIRST = inside([]).split('\n').length - 2
const message = (code) => `${code}: ${ADVICE}`

describe.each(['tsrs', 'typescript'])('with %s', (name) => {
  let api
  let compiler

  beforeAll(async () => {
    const [{ API, TypeFlags }, ts] = await Promise.all([
      import(`${name}/sync`),
      import(`${name}/ast`),
    ])
    compiler = { API, TypeFlags, ts }
    api = new API()
  })

  afterAll(() => api.close())

  const check = (root, projects) => checkResults({ api, compiler, root, projects })

  function checkFiles(root, paths) {
    const files = paths.map((path) => join(root, path))
    const { projects, findings } = groupByProject({ api, root, files })
    expect(findings).toEqual([])
    return check(root, projects)
  }

  function compiles(root) {
    const cli = resolve(import.meta.dirname, '../types.mjs')
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, '--noEmit'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, KIGU_COMPILER: name, PATH: '' },
    })
    expect(`${stdout}${stderr}`).toBe('')
    expect(status).toBe(0)
  }

  function linesOf(start, statements, { sozai = 'next', compilerOptions } = {}) {
    const root = sources(
      {
        'tsconfig.json': tsconfig({ compilerOptions }),
        'src/a.ts': `${start}${statements.join('\n')}\n`,
      },
      { sozai },
    )
    compiles(root)
    const first = start.split('\n').length
    return checkFiles(root, ['src/a.ts']).map(({ file, line, rule }) => {
      expect({ file, rule }).toEqual({ file: 'src/a.ts', rule: RULE })
      return statements[line - first]
    })
  }

  function expectReported(statements, sozai) {
    expect(linesOf(sozai === 'published' ? PUBLISHED : NEXT, statements, { sozai })).toEqual(
      statements,
    )
  }

  function expectAccepted(statements, sozai) {
    expect(linesOf(sozai === 'published' ? PUBLISHED : NEXT, statements, { sozai })).toEqual([])
  }

  describe('case files', () => {
    const root = () =>
      sources({ 'src/bad.tsx': inside(bad), 'src/good.tsx': inside(good) }, { sozai: 'next' })

    test('both case files compile', () => compiles(root()))

    test('reports every bad statement and no other', () => {
      expect(bad).toHaveLength(29)
      const findings = checkFiles(root(), ['src/bad.tsx'])
      expect(findings.map(({ file, line, rule }) => ({ file, line, rule }))).toEqual(
        bad.map((_, index) => ({ file: 'src/bad.tsx', line: FIRST + index, rule: RULE })),
      )
      expect(findings.slice(0, 5).map((finding) => finding.message)).toEqual([
        message('save()'),
        message('later()'),
        message('await saveAsync()'),
        message('exec()'),
        message('exec()'),
      ])
    })

    test('reports nothing in the good file', () => {
      expect(checkFiles(root(), ['src/good.tsx'])).toEqual([])
    })
  })

  describe('published packages', () => {
    test('reports results of the published packages', () => {
      expectReported(['save()', 'await saveAsync()', 'later()'], 'published')
    })

    test('accepts a published result that cannot fail', () => {
      expectAccepted(['safe()', 'await safeAsync()'], 'published')
    })

    test('reports an execution, and a result inside a safe one', () => {
      expectReported(
        [
          "new (await import('@sozai/execution')).Execution(save)",
          "void (null as unknown as Result<Result<number, 'busy'>, never>)",
        ],
        'published',
      )
    })

    test('sees through a lazy promise', () => {
      expectReported(['void delayed()', 'await delayed()'], 'published')
    })
  })

  describe('overloads', () => {
    const start = `${NEXT}declare function choose(x: string): void
declare function choose(x: number): R
declare function long(x: string, y: string): void
declare function long(x: string): R
declare function rest(...x: Array<number>): void
declare function rest(...x: Array<string>): R
declare function generic<T extends string>(x: T): R
declare function generic(x: number): void
declare function both<T>(x: Array<T>): R
declare function both<T>(x: Set<T>): R
declare function optional(x: string, y?: number): R
declare function optional(x: string): void
declare function onString(cb: (x: string) => void): void
declare function onNumber(cb: (x: number) => void): void
declare function onList(cb: (x: Array<string>) => void): void
declare function onMany(cb: (...x: Array<string>) => void): void
`

    test('uses the overload that is called', () => {
      const reported = [
        'onNumber(choose)',
        'onString(long)',
        'onString(rest)',
        'onMany(rest)',
        'onString(generic)',
        'onList(both)',
        'onString(optional)',
      ]
      const accepted = ['onString(choose)', 'onNumber(rest)', 'onNumber(generic)']
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })
  })

  describe('dropped values', () => {
    test('finds every value that is lost', () => {
      const statements = [
        'cached() ?? save()',
        'ok || save()',
        'const one = (save(), 1)',
        'save()!',
        'save() satisfies R',
        'for (save(); ok; ) break',
        'for (; ok; save()) break',
        'async function wait<T extends R>(p: () => Promise<T>) { await p() }',
        'loop()',
        'await held',
        ';(saveAsync() as Promise<R>).catch(() => {})',
        'saveAsync().then(undefined, () => {})',
        'held.then(undefined, () => save())',
        'held.then((result) => result, () => {})',
        'on(() => { if (ok) return held.catch(() => {}); return saveAsync() })',
        'on((): R => { return untyped(1) })',
        'let later: Promise<R> | undefined; held ?? (later = saveAsync())',
        'void held',
        'saveAsync().catch(untyped)',
        'await saveAsync().catch(untyped)',
      ]
      const start = `${NEXT}declare function cached(): number | undefined
type Loop = OKResult<Loop | R>
declare function loop(): Loop
declare function untyped(error: unknown): any
`
      expect(linesOf(start, statements)).toEqual(statements)
    })

    test('reports both sides of ??', () => {
      const root = sources(
        { 'src/a.ts': `${NEXT}declare const maybe: () => R | undefined\nmaybe() ?? save()\n` },
        { sozai: 'next' },
      )
      const line = NEXT.split('\n').length + 1
      expect(checkFiles(root, ['src/a.ts'])).toEqual([
        { file: 'src/a.ts', line, rule: RULE, message: message('maybe()') },
        { file: 'src/a.ts', line, rule: RULE, message: message('save()') },
      ])
    })

    test('accepts a value that is still held', () => {
      expectAccepted([
        'let kept: R | undefined; kept = save(); void (kept = save())',
        'let wait: Promise<R> | undefined; await (wait = saveAsync()); wait ??= saveAsync()',
        'const all = [held]; all[0]!.catch(() => {})',
        'const box = { p: held as Promise<R> | undefined }; box.p?.catch(() => {})',
        'await held.catch(() => {})',
        'on(() => held.catch(() => {}))',
        'on(() => (kept = save()))',
        'on(() => { return held.catch(() => {}) })',
        'on(function () { if (ok) return held.catch(() => {}); return undefined })',
        ';(held as Promise<R>).catch(() => {})',
        'held.then(undefined, () => {})',
        'held.then(null, () => {})',
        'wait ?? (wait = saveAsync())',
        'await (wait ?? (wait = saveAsync()))',
        'on(() => wait ?? (wait = saveAsync()))',
      ])
    })

    test('accepts what cannot fail', () => {
      expectAccepted([
        'function one<T extends ErrorResult<never>>(a: () => T) { a() }',
        'function two<T extends Result<number, never>>(a: () => T) { a() }',
        'type Loop = OKResult<Loop>; const loop = null as unknown as () => Loop; loop()',
      ])
    })
  })

  describe('callbacks', () => {
    test('finds every callback whose result is lost', () => {
      const statements = [
        'on(maybe ?? save)',
        'on(maybe || save)',
        'on(save ?? noop)',
        'onMaybe(maybeSave)',
        'function pass<T extends () => R>(cb: T) { on(cb) }',
        'options({ onDone() { return save() } })',
        'options({ onDone })',
        'options({ onDone: () => save() })',
        'handlers({ any() { return save() } })',
        'handlers({ save })',
        'const typed: () => void = () => saveAsync()',
        'either(save)',
        'new Promise<void>(() => save())',
      ]
      const start = `${NEXT}declare const maybe: (() => void) | undefined
declare const maybeSave: (() => R) | undefined
declare const noop: () => void
declare function onMaybe(cb?: () => void): void
declare const onDone: () => R
declare function options(options?: { onDone?: () => void }): void
declare function handlers(handlers: Record<string, () => void>): void
declare function either(cb: (() => void) | (() => Promise<void>)): void
`
      expect(linesOf(start, statements)).toEqual(statements)
    })

    test('accepts a callback whose result is used or whose caller returns it', () => {
      expectAccepted([
        'declare function same<T extends () => void>(cb: T): T',
        'const one = same(save); const two = same(() => save())',
        'declare function unknown(cb: () => unknown): void; unknown(save)',
        'declare function either(cb: (() => void) | (() => R)): void; either(save)',
        'saveAsync().then((result) => result).then(on as () => void)',
      ])
    })
  })

  describe('discriminated unions', () => {
    const start = `${NEXT}type Message =
  | { type: 'a'; onDone: () => void }
  | { type: 'b'; onDone: () => R }
  | { type: 'c'; onDone?: undefined }
declare function send(message: Message): void
declare const onDone: () => R
declare const type: 'a'
declare const other: 'b'
declare const either: 'a' | 'b'
type Mixed = { strict: true; go: () => void } | { strict: false; go: () => R } | { go: () => void; plain: 1 }
declare function mixed(value: Mixed): void
type Same = { type: 'a'; go: () => void } | { type: 'b'; go: () => Promise<void> | void }
declare function same(value: Same): void
type Optional = { type: 'a'; go: () => void } | { type: 'b'; go?: undefined }
declare function optional(value: Optional): void
`

    test('uses the member that the other properties select', () => {
      const reported = [
        "send({ type: 'a', onDone() { return save() } })",
        "send({ type: 'a', onDone })",
        "send({ type: 'a', onDone: save })",
        'send({ onDone() { return save() }, type })',
        "send({ 'type': 'a', 'onDone'() { return save() } })",
        'mixed({ strict: true, go() { return save() } })',
      ]
      const accepted = [
        "send({ type: 'b', onDone() { return save() } })",
        "send({ type: 'b', onDone })",
        "send({ type: 'b', onDone: save })",
        'send({ type: other, onDone() { return save() } })',
        'mixed({ strict: false, go() { return save() } })',
      ]
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })

    test('needs every member that is left to drop the value', () => {
      const accepted = [
        'send({ type: either as any, onDone() { return save() } })',
        'send({ type: either as any, onDone })',
      ]
      const reported = [
        'same({ type: either as any, go() { return save() } })',
        'same({ type: either as any, go: save })',
        'optional({ type: either as any, go() { return save() } })',
      ]
      expect(linesOf(start, [...accepted, ...reported])).toEqual(reported)
    })
  })

  describe('callbacks of the platform', () => {
    const listeners = [
      "new AbortController().signal.addEventListener('abort', () => saveAsync())",
      "new AbortController().signal.addEventListener('abort', save, { once: true })",
      "new EventTarget().addEventListener('any', () => save())",
      "new EventTarget().addEventListener('any', { handleEvent() { return save() } })",
      "new EventTarget().addEventListener('any', { handleEvent: save })",
    ]
    const timers = [
      'setTimeout(() => save(), 100)',
      'setTimeout(save, 100)',
      'setTimeout(() => { return save() })',
      'setInterval(() => saveAsync(), 100)',
      'queueMicrotask(() => save())',
      'queueMicrotask(save)',
    ]
    const dom = [
      "window.addEventListener('online', () => saveAsync())",
      "window.addEventListener('online', save)",
      "window.addEventListener('online', ok ? save : () => {})",
      "window.addEventListener('online', { handleEvent() { return save() } })",
      "document.body.addEventListener('click', () => { return save() })",
      "document?.body.addEventListener('click', () => save())",
      "new WebSocket('').addEventListener('open', save)",
      "addEventListener('online', save)",
      'window.setTimeout(save, 100)',
      'window.onload = () => save()',
      'onload = save',
      "new WebSocket('').onopen = () => { return saveAsync() }",
    ]
    const accepted = [
      'let kept: R | undefined',
      'setTimeout(() => { kept = save() }, 100)',
      'setTimeout(() => (kept = save()), 100)',
      'setTimeout(() => held.catch(() => {}), 100)',
      "new AbortController().signal.addEventListener('abort', () => held.catch(() => {}))",
      'type Own = { addEventListener(type: string, cb: () => any): void; setTimeout(cb: Function): void; onload: () => any }',
      'declare const own: Own',
      "own.addEventListener('online', save)",
      'own.setTimeout(save)',
      'own.onload = save',
      "JSON.parse('1', () => save())",
      'JSON.parse = save',
    ]

    test.each([
      ['DOM', { lib: ['esnext', 'dom'] }, [...listeners, ...timers, ...dom]],
      [
        'DOM and Node',
        { lib: ['esnext', 'dom'], types: ['node'], typeRoots: TYPE_ROOTS },
        [...listeners, ...timers, 'setImmediate(save)', ...dom],
      ],
      [
        'Node',
        { lib: ['esnext'], types: ['node'], typeRoots: TYPE_ROOTS },
        [...listeners, ...timers, 'setImmediate(save)'],
      ],
    ])('finds lost results with the types of %s', (_, options, reported) => {
      const compilerOptions = { skipLibCheck: true, ...options }
      expect(linesOf(NEXT, [...reported, ...accepted], { compilerOptions })).toEqual(reported)
    })

    test('recognises a package that replaces a default library', () => {
      const root = sources(
        {
          'tsconfig.json': tsconfig({
            compilerOptions: { lib: ['esnext', 'dom'], libReplacement: true },
          }),
          'node_modules/@typescript/lib-dom/package.json':
            '{"name":"@typescript/lib-dom","version":"1.0.0","types":"index.d.ts"}',
          'node_modules/@typescript/lib-dom/index.d.ts':
            'declare function setTimeout(handler: string | Function, delay?: number): number\n',
          'src/a.ts': `${NEXT}setTimeout(save)\n`,
        },
        { sozai: 'next' },
      )
      compiles(root)
      expect(checkFiles(root, ['src/a.ts'])).toHaveLength(1)
    })
  })

  describe('which overload is called', () => {
    const start = `${NEXT}declare function onSave(cb: (action: 'save') => void): void
declare function onString(cb: (value: string) => void): void
declare function onList(cb: (list: Array<string>) => void): void
declare function onAny(cb: (value: any) => void): void
declare function onNumber(cb: (value: number) => void): void
declare function onPair(cb: (a: string, b: number) => void): void
declare function literalLoses(action: string): void
declare function literalLoses(action: 'save'): R
declare function literalSafe(action: string): R
declare function literalSafe(action: 'save'): void
declare function listLoses<T>(list: Array<T>): R
declare function listLoses(value: number): void
declare function listSafe<T>(list: Array<T>): void
declare function listSafe(value: Array<string>): R
declare function numbers<T extends number>(list: Array<T>): R
declare function numbers(value: Array<string>): void
declare function valueLoses<T>(value: T): R
declare function valueLoses(value: string): void
declare function moreArguments(a: string): void
declare function moreArguments(a: string, b: number): R
declare function anyFirst(value: string): R
declare function anyFirst(value: number): void
declare function unclear<T>(value: { [key: string]: T }): void
declare function unclear<T>(value: Partial<Record<string, T>>): R
declare function onRecord(cb: (value: { a: 1 }) => void): void
declare function certain<T>(value: { [key: string]: T }): R
declare function certain<T>(value: Partial<Record<string, T>>): R
declare function pair<T>(a: T, b: T): R
declare function pair(a: string, b: number): void
`

    test('decides like a call', () => {
      const reported = [
        'onSave(literalLoses)',
        'onString(literalSafe)',
        'onList(listLoses)',
        'onString(valueLoses)',
        'onPair(moreArguments)',
        'onAny(anyFirst)',
        'onRecord(certain)',
      ]
      const accepted = [
        'onSave(literalSafe)',
        'onString(literalLoses)',
        'onNumber(listLoses)',
        'onList(listSafe)',
        'onList(numbers)',
        'onString(moreArguments)',
        'onRecord(unclear)',
        'onPair(pair)',
      ]
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })
  })

  describe('satisfies and casts', () => {
    test('takes the expected type from the place of use', () => {
      const start = `${NEXT}declare function options(options: { go: () => void }): void
declare function nested(options: { inner: { go: () => void } }): void
declare function list(options: Array<{ go: () => void }>): void
`
      const reported = [
        'on(save satisfies typeof save)',
        'on((save satisfies () => R)!)',
        'on((ok ? save : () => {}) satisfies () => unknown)',
        'on(save as () => void)',
        'on((() => save()) as () => void)',
        'const run: () => void = save satisfies () => R',
        'options({ go: save } satisfies { go: () => R })',
        'options({ go() { return save() } } satisfies { go: () => R })',
        'nested({ inner: { go: save } } satisfies { inner: { go: () => R } })',
        'list([{ go: save }] satisfies Array<{ go: () => R }>)',
      ]
      const accepted = [
        'const kept: () => R = save satisfies () => void',
        'const all = { save } satisfies Record<string, () => void>',
        'const methods = { go() { return save() } } satisfies Record<string, () => void>',
        'const inner = { inner: { go: save } } satisfies { inner: { go: () => void } }',
        'const many = [{ go: save }] satisfies Array<{ go: () => void }>',
        'on(save as unknown as () => void)',
        'on(() => (held as Promise<R>).catch(() => {}))',
      ]
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })
  })

  describe('as const satisfies', () => {
    test('takes the expected type from outside the const assertion', () => {
      const start = `${NEXT}type Handlers = Record<string, () => void>
declare function handlers(handlers: Handlers): void
declare function list(list: ReadonlyArray<{ go: () => void }>): void
`
      const reported = [
        'handlers({ go: save } as const satisfies Handlers)',
        'handlers({ go() { return save() } } as const satisfies Handlers)',
        'handlers(<const>{ go: save } satisfies { go: () => R })',
        'handlers({ go: save } as const)',
        'list([{ go: save }] as const satisfies ReadonlyArray<{ go: () => R }>)',
      ]
      const accepted = [
        'const a = { go: save } as const satisfies Handlers; const ra = a.go()',
        'const b = { go() { return save() } } as const satisfies Handlers; const rb = b.go()',
        'const c = { go: () => save() } as const satisfies Handlers; const rc = c.go()',
        'const d = <const>{ go: save } satisfies Handlers; const rd = d.go()',
        'const e = ({ go: save } as const) satisfies Handlers; const re = e.go()',
        'const f = [{ go: save }] as const satisfies ReadonlyArray<{ go: () => void }>',
        'const g = { in: { go: save } as const } satisfies { in: Handlers }',
      ]
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })
  })

  describe('recursive types', () => {
    test('stops at types that repeat or grow', () => {
      const start = `${NEXT}type Json = string | number | Array<Json>
type Rec<T> = T | Array<Rec<T>>
type Grow<T> = T | Array<Grow<Array<T>>>
type Nest = Array<Nest>
type List = boolean | Array<List>
declare function deep<T extends boolean>(value: Rec<T>): R
declare function deep(value: Json): void
declare function repeats<T extends boolean>(value: Rec<T>): R
declare function repeats(value: List): void
declare function repeatsLoses<T extends boolean>(value: Rec<T>): R
declare function repeatsLoses(value: List): R
declare function grows<T extends boolean>(value: Grow<T>): R
declare function grows(value: List): void
declare function growsLoses<T extends boolean>(value: Grow<T>): R
declare function growsLoses(value: List): R
declare function onJson(cb: (value: Json) => void): void
declare function onNest(cb: (value: Nest) => void): void
declare function onList(cb: (value: List) => void): void
declare const nest: Nest
declare class GrowingValue<T> extends OKResult<GrowingValue<Array<T>>> { item: T }
interface GrowingPair<T> extends OKResult<GrowingPair<Array<T>> | GrowingPair<Set<T>>> { item: T }
interface Loop extends OKResult<Loop> {}
declare function make<T>(): T
declare function pass<T extends Array<T>>(cb: () => T): void
`
      const reported = [
        'onList(repeatsLoses)',
        'onList(growsLoses)',
        'onNest(repeats)',
        'const proof: R = repeats(nest); onNest(repeats)',
        'make<OKResult<OKResult<R>>>()',
      ]
      const accepted = [
        'onJson(deep)',
        'onList(repeats)',
        'onList(grows)',
        'make<GrowingValue<1>>()',
        'make<GrowingPair<1>>()',
        'make<Loop>()',
        'pass(() => make<Nest>())',
      ]
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })
  })

  describe('callbacks with a name', () => {
    const react = (name) => ({
      [`node_modules/${name}/package.json`]: `{"name":"${name}","version":"1.0.0","types":"index.d.ts"}`,
      [`node_modules/${name}/index.d.ts`]:
        'export declare function useCallback<T extends Function>(callback: T, deps: Array<unknown>): T\n',
    })

    test('follows a constant or a function to its body', () => {
      const start = `${NEXT}let last: R | undefined
const keep = () => (last = save())
const alias = keep
const either = ok ? keep : () => {}
function keepToo() { return (last = save()) }
const lose = () => save()
const loseAlias = lose
const loseEither = ok ? keep : lose
function loseToo() { return save() }
let changed = () => (last = save())
const loop: () => R = () => loop()
declare function options(options: { keep?: () => void; lose?: () => void }): void
`
      const reported = [
        'on(lose)',
        'on(loseAlias)',
        'on(loseEither)',
        'on(loseToo)',
        'on(changed)',
        'on(loop)',
        'options({ lose })',
      ]
      const accepted = [
        'on(keep)',
        'on(alias)',
        'on(either)',
        'on(keepToo)',
        'on(keep satisfies () => R)',
        'options({ keep })',
        'options({ keep: keep })',
      ]
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })

    test('keeps the finding when the body returns any', () => {
      const start = `${NEXT}declare const ipc: { invoke(name: string): Promise<any>; get(): any }
let last: R | undefined
const keep = () => (last = save())
const invoke: () => Promise<R> = () => ipc.invoke('save')
const invokeLater: () => Promise<R> = async () => { return ipc.invoke('save') }
const got: () => R = ipc.get()
const mixed: () => R = ok ? keep : () => ipc.get()
const anyAlias: () => any = () => ipc.get()
const alias: () => R = anyAlias
const keepAny: () => R = () => (last = ipc.get())
const fails: () => R = () => { throw new Error('no') }
const inferred = ok ? keep : (name?: string) => ipc.get()
`
      const reported = ['on(invoke)', 'on(invokeLater)', 'on(got)', 'on(mixed)', 'on(alias)']
      const accepted = ['on(keepAny)', 'on(fails)', 'on(inferred)']
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })

    test('judges a name that is used twice', () => {
      const start = `${NEXT}let last: R | undefined
const keep = () => (last = save())
const twice = ok ? keep : keep
const twiceAgain = ok ? twice : ok ? keep : twice
const lose = () => save()
const loseTwice = ok ? lose : lose
`
      expect(linesOf(start, ['on(twice)', 'on(twiceAgain)', 'on(loseTwice)'])).toEqual([
        'on(loseTwice)',
      ])
    })

    test.each([
      ['react', true],
      ['@types/react', true],
      ['other', false],
    ])('looks through useCallback of %s: %s', (name, follows) => {
      const from = name.replace('@types/', '')
      const code = `import * as React from '${from}'
import { useCallback as remember } from '${from}'
let last: R | undefined
const keep = remember(() => (last = save()), [])
on(keep)
on(React.useCallback(() => (last = save()), []))
on(remember(() => save(), []))
`
      const root = sources({ ...react(name), 'src/a.ts': `${NEXT}${code}` }, { sozai: 'next' })
      compiles(root)
      const first = NEXT.split('\n').length
      const lines = checkFiles(root, ['src/a.ts']).map(({ line }) => line - first)
      expect(lines).toEqual(follows ? [6] : [4, 5, 6])
    })
  })

  describe('computed names', () => {
    test('finds lost results in computed members', () => {
      const start = `${NEXT}const key = 'onDone'
declare const name: string
declare function options(options: { onDone: () => void }): void
declare function results(options: { onDone: () => R }): void
declare function handlers(options: Record<string, () => void>): void
declare function message(value: { type: 'a'; onDone: () => void } | { type: 'b'; onDone: () => R }): void
`
      const reported = [
        'const one: Disposable = { [Symbol.dispose]() { return save() } }',
        'const two: Disposable = { [Symbol.dispose]: save }',
        'options({ [key]() { return save() } })',
        "options({ ['onDone']() { return save() } })",
        'handlers({ [name]() { return save() } })',
        "message({ ['type']: 'a', [key]() { return save() } })",
        'options({ [key]: save } satisfies { onDone: () => R })',
      ]
      const accepted = [
        'results({ [key]() { return save() } })',
        "message({ ['type']: 'b', [key]() { return save() } })",
        'const three: Disposable = { [Symbol.dispose]() {} }',
        'const four: { [Symbol.dispose](): R } = { [Symbol.dispose]() { return save() } }',
      ]
      expect(linesOf(start, [...reported, ...accepted])).toEqual(reported)
    })

    test('finds a lost result in an asynchronous dispose', () => {
      const start = `${NEXT}declare function use(value: { [Symbol.asyncDispose]: () => void }): void\n`
      expect(
        linesOf(start, ['use({ async [Symbol.asyncDispose]() { return save() } })']),
      ).toHaveLength(1)
    })
  })

  describe('subclasses', () => {
    const task = `import { AsyncResult, ErrorResult, OKResult } from '@sozai/result'
export declare class Failure<E> extends ErrorResult<E> {}
export declare class Deep<A, B> extends Failure<B> { a: A }
export declare class Success<V> extends OKResult<V> {}
export declare class Task<E> extends AsyncResult<number, E> {}
export interface Job extends Task<never> {}
`
    const uses = `declare function make<T>(): T
make<Failure<string>>()
make<Deep<never, string>>()
make<Success<Failure<string>>>()
make<Task<never>>()
void make<Job>()
make<Failure<never>>()
make<Deep<string, never>>()
make<Success<number>>()
await make<Task<never>>()
await make<Job>()
class Circle { circle?: Circle }
make<Circle>()
`

    test.each([
      ['the project', { 'src/task.ts': task }, './task.js'],
      [
        'another package',
        {
          'node_modules/task/package.json': '{"name":"task","types":"index.d.ts"}',
          'node_modules/task/index.d.ts': task,
        },
        'task',
      ],
    ])('counts subclasses declared in %s', (_, files, from) => {
      const root = sources(
        {
          ...files,
          'src/a.ts': `import type { Deep, Failure, Job, Success, Task } from '${from}'\n${uses}`,
        },
        { sozai: 'next' },
      )
      compiles(root)
      expect(checkFiles(root, ['src/a.ts']).map(({ line }) => line)).toEqual([3, 4, 5, 6, 7])
    })

    test('counts subclasses of the published classes', () => {
      const root = sources(
        {
          'src/a.ts': `import { AsyncResult, ErrorResult } from '@sozai/result'
class Failure<E extends Error> extends ErrorResult<E> {}
class Task extends AsyncResult<number, never> {}
declare function start(): Task
declare function safe(): Failure<never>
new Failure(new Error())
void start()
await start()
safe()
`,
        },
        { sozai: 'published' },
      )
      compiles(root)
      expect(checkFiles(root, ['src/a.ts']).map(({ line }) => line)).toEqual([6, 7])
    })

    test('ignores a subclass of a class with the same name elsewhere', () => {
      expectAccepted([
        'class Failure { error = 1 }; class ErrorResult2 extends Failure {}; new ErrorResult2()',
      ])
    })
  })

  describe('promise methods', () => {
    const start = `${NEXT}declare function safe(): AsyncResult<number, never>
declare function risky(): AsyncResult<number, 'busy'>
declare const api: { catch(id: number): R; then(a: undefined, b: number): R }
declare const maybe: Promise<R> | undefined
declare function log(error: unknown): void
declare function register(cb: () => void): void
`

    test('looks at what an awaited rejection handler gets', () => {
      const reported = [
        'void safe().then(undefined, log)',
        'await risky().then(undefined, log)',
        'await (await import("@sozai/result"), risky()).then(undefined, log)',
        'api.catch(42)',
        'api.then(undefined, 42)',
      ]
      const accepted = [
        'await safe().then(undefined, log)',
        'await (safe().then(undefined, log))',
        'maybe?.catch(log)',
        'register(() => AsyncResult)',
        'const choose = () => ErrorResult; register(choose)',
      ]
      const code = start.replace('type AsyncResult', 'AsyncResult')
      expect(linesOf(code, [...reported, ...accepted])).toEqual(reported)
    })
  })

  describe('which classes count', () => {
    const named = `export declare class ErrorResult<E> { error: E }
export declare class AsyncResult<V> { value: V }
export declare function save(): ErrorResult<string>
export declare function later(): AsyncResult<string>
`

    test('ignores a class with the same name elsewhere', () => {
      const root = sources(
        {
          'node_modules/other/package.json': '{"name":"other","types":"index.d.ts"}',
          'node_modules/other/index.d.ts': named,
          'src/a.ts': `import { later, save } from 'other'
import type { Result } from '@sozai/result'
export type Used = Result<number, string>
save()
later()
`,
        },
        { sozai: 'next' },
      )
      compiles(root)
      expect(checkFiles(root, ['src/a.ts'])).toEqual([])
    })

    test('sees a linked package', () => {
      const linked = temporaryFolder()
      const source = project({}, { sozai: 'next' })
      symlinkSync(join(source, 'node_modules/@sozai/result'), join(linked, 'result'), 'dir')
      const root = sources({
        'src/a.ts':
          "import type { Result } from '@sozai/result'\ndeclare function save(): Result<1, 2>\nsave()\n",
      })
      mkdirSync(join(root, 'node_modules/@sozai'), { recursive: true })
      symlinkSync(join(linked, 'result'), join(root, 'node_modules/@sozai/result'), 'dir')
      compiles(root)
      expect(checkFiles(root, ['src/a.ts'])).toEqual([
        { file: 'src/a.ts', line: 3, rule: RULE, message: message('save()') },
      ])
    })

    test('sees a declaration file that is itself a link', () => {
      const source = project({}, { sozai: 'next' })
      const root = sources({
        'src/a.ts':
          "import type { Result } from './linked.js'\ndeclare function save(): Result<1, 2>\nsave()\n",
      })
      symlinkSync(
        join(source, 'node_modules/@sozai/result/index.d.ts'),
        join(root, 'src/linked.d.ts'),
      )
      compiles(root)
      expect(checkFiles(root, ['src/a.ts'])).toEqual([
        { file: 'src/a.ts', line: 3, rule: RULE, message: message('save()') },
      ])
    })

    test('sees results that come through the types of another package', () => {
      const source = project({}, { sozai: 'next' })
      const root = sources({
        'node_modules/store/package.json': '{"name":"store","types":"index.d.ts"}',
        'node_modules/store/index.d.ts':
          "import type { Result } from '@sozai/result'\nexport declare function save(): Result<number, 'busy'>\n",
        'src/a.ts': "import { save } from 'store'\nsave()\n",
      })
      mkdirSync(join(root, 'node_modules/store/node_modules/@sozai'), { recursive: true })
      symlinkSync(
        join(source, 'node_modules/@sozai/result'),
        join(root, 'node_modules/store/node_modules/@sozai/result'),
        'dir',
      )
      compiles(root)
      expect(checkFiles(root, ['src/a.ts'])).toEqual([
        { file: 'src/a.ts', line: 2, rule: RULE, message: message('save()') },
      ])
    })

    test('sees the class in the source of the package itself', () => {
      const root = sources({
        'package.json': '{"name":"@sozai/result","type":"module"}',
        'src/a.ts': 'export class ErrorResult<E> { constructor(readonly error: E) {} }\n',
        'src/b.ts': "import { ErrorResult } from './a.js'\nnew ErrorResult('lost')\n",
      })
      expect(checkFiles(root, ['src/a.ts', 'src/b.ts'])).toEqual([
        { file: 'src/b.ts', line: 2, rule: RULE, message: message("new ErrorResult('lost')") },
      ])
    })

    test('still counts a class that the project extends with a declaration', () => {
      expectReported([
        "save(); declare module '@sozai/result' { interface ErrorResult<E> { extra: E } }",
      ])
    })
  })

  describe('findings', () => {
    test('puts the message on one line with the right line number', () => {
      const text = [
        "const label = 'é 👩‍🚀 漢字'",
        "/* 🎉 */ await saveAsync().finally(() => 'é🎉é')",
        'on(() => {',
        '  return save()',
        '})',
        "saveAsync().catch((error) => log('🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉', error))",
      ]
      const start = NEXT.trimEnd().split('\n')
      const root = sources(
        {
          'src/a.ts': `${[...start, 'declare function log(...values: Array<unknown>): void', ...text].join('\r\n')}\r\n`,
        },
        { sozai: 'next' },
      )
      const line = start.length + 2
      expect(checkFiles(root, ['src/a.ts'])).toEqual([
        {
          file: 'src/a.ts',
          line: line + 1,
          rule: RULE,
          message: message("await saveAsync().finally(() => 'é🎉é')"),
        },
        {
          file: 'src/a.ts',
          line: line + 2,
          rule: RULE,
          message: message('() => { return save() }'),
        },
        {
          file: 'src/a.ts',
          line: line + 5,
          rule: RULE,
          message: message(`saveAsync().catch((error) => log('${'🎉'.repeat(26)}`),
        },
      ])
    })

    test('names files from the real root', () => {
      const real = sources({ 'src/a.ts': `${NEXT}save()\n` }, { sozai: 'next' })
      const root = join(temporaryFolder(), 'link')
      symlinkSync(real, root, 'dir')
      expect(checkFiles(root, ['src/a.ts']).map(({ file }) => file)).toEqual(['src/a.ts'])
    })

    test('reports a file in two projects once', () => {
      const root = sources(
        { 'other.json': tsconfig(), 'src/a.ts': `${NEXT}save(); save()\n` },
        { sozai: 'next' },
      )
      const files = [join(root, 'src/a.ts')]
      const projects = new Map([
        [join(root, 'tsconfig.json'), files],
        [join(root, 'other.json'), files],
      ])
      const finding = {
        file: 'src/a.ts',
        line: NEXT.split('\n').length,
        rule: RULE,
        message: message('save()'),
      }
      expect(check(root, projects)).toEqual([finding, finding])
    })
  })

  describe('never skips silently', () => {
    test.each([
      ['with', NEXT],
      ['without', 'export {}\n'],
    ])('fails when the project does not have the file, %s results', (_, text) => {
      const root = sources({ 'src/a.ts': text, 'b.ts': 'export {}\n' }, { sozai: 'next' })
      const config = join(root, 'tsconfig.json')
      const file = join(root, 'b.ts')
      const createSnapshot = vi.spyOn(api, 'createSnapshot')
      expect(() => check(root, new Map([[config, [file]]]))).toThrow(
        `${config} does not contain ${file}, include it there`,
      )
      expect(createSnapshot.mock.results.map(({ value }) => value.isDisposed())).toEqual([true])
      createSnapshot.mockRestore()
    })

    test('leaves a broken import to the type check', () => {
      const root = sources(
        { 'src/a.ts': `import { gone } from './gone.js'\n${NEXT}gone()\non(gone)\nsave()\n` },
        { sozai: 'next' },
      )
      expect(checkFiles(root, ['src/a.ts'])).toEqual([
        {
          file: 'src/a.ts',
          line: NEXT.split('\n').length + 3,
          rule: RULE,
          message: message('save()'),
        },
      ])
    })

    test('fails on a missing config', () => {
      const root = sources({ 'src/a.ts': NEXT }, { sozai: 'next' })
      const config = join(root, 'missing.json')
      expect(() => check(root, new Map([[config, []]]))).toThrow(
        `Could not open the project ${config}, check that the file exists`,
      )
    })

    test('disposes of every snapshot', () => {
      const root = sources({ 'src/a.ts': `${NEXT}save()\n` }, { sozai: 'next' })
      const createSnapshot = vi.spyOn(api, 'createSnapshot')
      check(root, new Map([[join(root, 'tsconfig.json'), [join(root, 'src/a.ts')]]]))
      expect(createSnapshot.mock.results.map(({ value }) => value.isDisposed())).toEqual([true])
      createSnapshot.mockRestore()
    })
  })
})
