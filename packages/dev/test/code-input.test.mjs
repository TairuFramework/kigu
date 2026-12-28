import { spawnSync } from 'node:child_process'
import { findPackageJSON } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { checkInput } from '../code/input.mjs'
import { groupByProject } from '../code/projects.mjs'
import { bad, good, packages, prelude } from './input-cases.mjs'
import { project } from './project.mjs'

const RULE = 'unchecked-input'
const ADVICE = 'check it with readJSON(), checkInput() or a guard before you use it'
const TYPE_ROOTS = [dirname(dirname(findPackageJSON('@types/node', import.meta.url)))]
const BROWSER = { lib: ['esnext', 'dom'] }
const NODE = { lib: ['esnext'], types: ['node'], typeRoots: TYPE_ROOTS, skipLibCheck: true }

const tsconfig = (compilerOptions) =>
  JSON.stringify({
    compilerOptions: {
      strict: true,
      module: 'nodenext',
      target: 'esnext',
      types: [],
      noEmit: true,
      ...compilerOptions,
    },
    include: ['src'],
  })

const sources = (files, compilerOptions = BROWSER) =>
  project({
    'package.json': '{"name":"app","type":"module"}',
    'tsconfig.json': tsconfig(compilerOptions),
    ...files,
  })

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

  function checkFile(root, path = 'src/a.ts') {
    compiles(root)
    const { projects, findings } = groupByProject({ api, root, files: [join(root, path)] })
    expect(findings).toEqual([])
    return checkInput({ api, compiler, root, projects })
  }

  function reported(statements, { start = prelude, compilerOptions } = {}) {
    const text = `${start}export async function run() {\n${statements.join('\n')}\n}\n`
    const root = sources({ ...packages, 'src/a.ts': text }, compilerOptions)
    const first = start.split('\n').length + 1
    const lines = statements.flatMap((statement) =>
      statement.split('\n').map((code, index, all) => ({
        code,
        statement: index === all.length - 1 ? statement : `${code} (first line)`,
      })),
    )
    return checkFile(root).map(({ file, line, rule, message: text }) => {
      expect({ file, rule }).toEqual({ file: 'src/a.ts', rule: RULE })
      const found = lines[line - first]
      expect(text).toBe(message(text.slice(0, -message('').length)))
      expect(found.code).toContain(text.slice(0, -message('').length))
      return found.statement
    })
  }

  describe('case files', () => {
    test('reports every bad statement once', () => {
      expect(reported(bad)).toEqual(bad)
    })

    test('reports nothing in the good statements', () => {
      expect(reported(good)).toEqual([])
    })
  })

  describe('sources', () => {
    test('finds every listed function by package and name', () => {
      const statements = [
        'use(parseJSON<State>(text))',
        'use(json.parse<State>(text))',
        'use(decodeMessage<State>(text))',
        'use(parseMessage<State>(text))',
        "use(decodeJSON<State>('sqlite', text))",
        'use(decodeJSONColumn(adapter, text) as State)',
        'use(reply.json<State>())',
        "use(await http.json<State>({ url: 'x' }))",
        "const untyped = await ky.get<State>('x').json(); use(untyped)",
        "const typed: State = await ky.get('x').json(); use(typed)",
      ]
      expect(reported(statements)).toEqual(statements)
    })

    test('accepts the listed functions without a type', () => {
      expect(
        reported([
          'use(parseJSON(text))',
          'use(decodeMessage(text))',
          'use(parseMessage(text))',
          "use(decodeJSON('sqlite', text))",
          'use(decodeJSONColumn(adapter, text))',
          'use(reply.json())',
          "use(await http.json({ url: 'x' }))",
          "use(await ky.get('x').json())",
          'const rest: unknown = b64uToJSON(text); use(rest)',
        ]),
      ).toEqual([])
    })

    test('finds json() behind optional chaining and in generic functions', () => {
      const statements = [
        'const a = await maybe?.json<State>(); use(a)',
        "const b = await maybeKy?.get('x').json<State>(); use(b)",
        "const c = await maybeKy?.get<State>('x').json(); use(c)",
        'const d: State | undefined = await maybe?.json<State>(); use(d)',
        "const e = await maybeKy?.get('x').json<State | null>(); use(e)",
        "use(async <T,>() => await ky.get('x').json<T>())",
      ]
      const accepted = ['const f: unknown = await maybe?.json(); use(f)']
      expect(reported([...statements, ...accepted])).toEqual(statements)
    })

    test('parseMessage gives what a decoder returns', () => {
      const statements = [
        'use(parseMessage<State>(text, maybeDecode))',
        'use(parseMessage<State>(text, undefined))',
      ]
      const accepted = [
        'takeState(parseMessage(text, decodeState))',
        'const a = parseMessage<State>(text, (line) => decodeState(line)); use(a)',
      ]
      expect(reported([...statements, ...accepted])).toEqual(statements)
    })

    test('a listed function that is not generic has no type given', () => {
      const root = sources({
        'node_modules/@kokuin/token/package.json':
          '{"name":"@kokuin/token","type":"module","types":"./index.d.ts"}',
        'node_modules/@kokuin/token/index.d.ts':
          'export declare function decodeSignedToken(text: string): { payload: Record<string, unknown> }\n',
        'node_modules/@sozai/stream/package.json':
          '{"name":"@sozai/stream","type":"module","types":"./index.d.ts"}',
        'node_modules/@sozai/stream/index.d.ts':
          'export declare function fromJSONLines(): ReadableStream<unknown>\n',
        'src/a.ts': `import { decodeSignedToken } from '@kokuin/token'
import { fromJSONLines } from '@sozai/stream'
export const a = decodeSignedToken('x')
export const b = fromJSONLines()
export const c: string = JSON.parse('1')
`,
      })
      expect(checkFile(root).map(({ line }) => line)).toEqual([5])
    })

    test('accepts json() of ky with a schema', () => {
      expect(reported(["takeState(await ky.get('x').json(schema))"])).toEqual([])
    })

    test('finds a method behind a string key', () => {
      const statements = [
        "const a: State = JSON['parse'](text); use(a)",
        "const b: State = await response['json'](); use(b)",
        "use(json['parse']<State>(text))",
        "const c: State = JSON['parse'](JSON.stringify(1)); use(c)",
      ]
      const accepted = [
        "const d: unknown = JSON['parse'](text); use(d)",
        "const e: State = JSON['parse'](JSON['stringify'](state)); use(e)",
      ]
      expect(reported([...statements, ...accepted])).toEqual(statements)
    })

    test('a function with the same name from another package is not a source', () => {
      const statements = [
        'const a: State = parse(text); use(a)',
        'const b = decodeSignedToken<State>(text); use(b)',
        'const c: State = JSON.parse(text); use(c)',
        'const d: State = typed.json(); use(d)',
        'const e = Date.parse(text) as Time; use(e)',
        'const f: State = tokens.verifyToken(text); use(f)',
      ]
      const start = `import { decodeSignedToken, parse, tokens } from 'other'
type State = { id: number }
type Time = 1 | 2
declare const text: string
declare const JSON: { parse(text: string): any }
declare const typed: { json(): State }
declare function use(value: unknown): void
`
      const root = sources({
        'node_modules/other/package.json': '{"name":"other","types":"index.d.ts"}',
        'node_modules/other/index.d.ts': `export declare function parse<T>(text: string): T
export declare function decodeSignedToken<T>(text: string): T
export declare const tokens: { verifyToken<T>(text: string): T }
`,
        'src/a.ts': `${start}${statements.join('\n')}\n`,
      })
      expect(checkFile(root)).toEqual([])
    })

    test('a method with a listed name in a listed package is not a source', () => {
      const root = sources({
        'node_modules/@kokuin/token/package.json': '{"name":"@kokuin/token","types":"index.d.ts"}',
        'node_modules/@kokuin/token/index.d.ts':
          'export type Options = { verifyToken<T>(text: string): Promise<T> }\n',
        'src/a.ts': `import type { Options } from '@kokuin/token'
export const run = (options: Options) => options.verifyToken<{ id: 1 }>('text')
`,
      })
      expect(checkFile(root)).toEqual([])
    })

    test('finds a source inside the package that declares it', () => {
      const root = sources({
        'package.json': '{"name":"@sozai/json","type":"module"}',
        'src/parse.ts':
          'export function parse<T = unknown>(text: string): T { return toValue(text) }\ndeclare function toValue(text: string): any\n',
        'src/a.ts':
          "import { parse } from './parse.js'\nexport const read = <T>(text: string): T => parse<T>(text)\n",
      })
      expect(checkFile(root)).toEqual([
        { file: 'src/a.ts', line: 2, rule: RULE, message: message('parse<T>(text)') },
      ])
    })

    describe('json() without arguments', () => {
      const start = `type State = { id: number }
declare const response: Response
declare const request: Request
declare function use(value: unknown): void
`
      const accepted = [
        'const a: unknown = await response.json(); use(a)',
        'const b: Promise<unknown> = response.json(); use(b)',
      ]
      const casts = [
        'use((await response.json()) as State)',
        'use((await request.json()) as State)',
        'const c: unknown = await response.json()\nuse(c as State)',
      ]

      test('json() is recognised with types from @types/node and without lib.dom', () => {
        expect(
          reported([...casts, ...accepted, 'const d = await response.json(); use(d)'], {
            start,
            compilerOptions: NODE,
          }),
        ).toEqual(casts)
      })

      test('an any destination is reported where json() gives unknown', () => {
        const statements = [
          'const e: any = await response.json(); use(e)',
          'const f: Promise<any> = response.json(); use(f)',
        ]
        const untyped = 'let g; g = await response.json(); use(g)'
        expect(reported([...statements, untyped], { start, compilerOptions: NODE })).toEqual(
          statements,
        )
      })

      test('json() is recognised with lib.dom', () => {
        const untyped = 'const d = await response.json(); use(d)'
        expect(reported([...casts, ...accepted, untyped], { start })).toEqual([...casts, untyped])
      })

      test('json() is recognised on any type where nothing backs the type', () => {
        const own = `${start}declare const body: { json(): any }
declare const generic: { json<T = unknown>(): Promise<T> }
declare const typed: { json(): Promise<State>; other: { json(id: number): any } }
`
        const statements = [
          'const a: State = body.json(); use(a)',
          'const b: State = await generic.json(); use(b)',
          'const c = await generic.json<State>(); use(c)',
        ]
        const others = [
          'const d = await typed.json(); use(d)',
          'const e: State = typed.other.json(1); use(e)',
          'const f = await generic.json(); use(f)',
        ]
        expect(reported([...statements, ...others], { start: own })).toEqual(statements)
      })
    })

    test('runs in a repo without @sozai/result', () => {
      const root = sources({ 'src/a.ts': 'export const a: { id: 1 } = JSON.parse("{}")\n' })
      expect(checkFile(root)).toEqual([
        { file: 'src/a.ts', line: 1, rule: RULE, message: message('JSON.parse("{}")') },
      ])
    })
  })

  describe('destinations', () => {
    test('a field, a parameter and a return type of unknown are accepted', () => {
      expect(
        reported([
          'const a: { value: unknown } = { value: JSON.parse(text) }; use(a)',
          'class Holder { value: unknown = JSON.parse(text) }; use(Holder)',
          'const b = (value: unknown = JSON.parse(text)) => value; use(b)',
          'const c = (): unknown => JSON.parse(text); use(c)',
          'const d = async (): Promise<unknown> => JSON.parse(text); use(d)',
          'const e = (): Promise<unknown> => response.json(); use(e)',
          'const f = async (): Promise<unknown> => { return await response.json() }; use(f)',
          'use(new Promise<unknown>((resolve) => resolve(JSON.parse(text))))',
          'const g: unknown = ok ? JSON.parse(text) : undefined; use(g)',
          'let h: unknown; h = JSON.parse(text); use(h)',
        ]),
      ).toEqual([])
    })

    test('an any destination is reported', () => {
      const statements = [
        'takeAny(JSON.parse(text))',
        'const a: any = JSON.parse(text); use(a)',
        'const b = JSON.parse(text) as any; use(b)',
        'const c = { value: JSON.parse(text) }; use(c)',
        'const d = () => JSON.parse(text); use(d)',
        'const e = parse<any>(text); use(e)',
        'let f; f = JSON.parse(text); use(f)',
        'const h = { ...JSON.parse(text) }; use(h)',
        'use(JSON.parse(text).id)',
        'const g = JSON.parse(text) satisfies unknown; use(g)',
        'const i: any = JSON.parse(text) as unknown; use(i)',
        'const j: any = parse(text) as unknown; use(j)',
        'const k: any = await client.json(); use(k)',
        'const l: Promise<any> = client.json(); use(l)',
        'takeAny(decodeMessage<unknown>(text))',
        'let m: any; m = parse(text) as unknown; use(m)',
      ]
      const accepted = [
        'let n; n = JSON.parse(text) as unknown; use(n)',
        'let o; o = await client.json(); use(o)',
        'takeAny(JSON.parse(JSON.stringify(state)) as State)',
      ]
      expect(reported([...statements, ...accepted])).toEqual(statements)
    })

    test('a guard may take the value as any', () => {
      const accepted = [
        'use(Array.isArray(JSON.parse(text)))',
        'use(Array.isArray(await response.json()))',
        'if (isAnyState(JSON.parse(text))) use(1)',
        'use(Array.isArray(decodeMessage<unknown>(text)))',
      ]
      const statements = [
        'use(takesTwo(1, JSON.parse(text)))',
        'use(isKind(JSON.parse(text)))',
        'use(Array.isArray(response.json()))',
        'use(Array.isArray(JSON.parse(text).list))',
        'use(Array.isArray(parse<State>(text)))',
        'use(box.holds(JSON.parse(text)))',
      ]
      const start = `${prelude}declare function isAnyState(value: any): value is State
declare function takesTwo(value: any, other: any): value is State
declare function isKind(value: State | { name: string }): value is State
declare const box: { holds(value: any): this is { state: State } }
`
      expect(reported([...accepted, ...statements], { start })).toEqual(statements)
    })

    test('a typed destination is reported', () => {
      const statements = [
        'takeState(JSON.parse(text))',
        'const a: { value: State } = { value: JSON.parse(text) }; use(a)',
        'const b = (): State => JSON.parse(text); use(b)',
        'const c: Record<string, unknown> = JSON.parse(text); use(c)',
        'const d = JSON.parse(text) as Record<string, unknown>; use(d)',
        'const e = (ok ? JSON.parse(text) : state) as State; use(e)',
        'const f = <State>JSON.parse(text); use(f)',
        'const g = (JSON.parse(text) ?? {}) as State; use(g)',
        'const h = (await (response.json() as Promise<unknown>)) as State; use(h)',
        'const i: Promise<unknown> = await response.json(); use(i)',
        'const j = await (response.json() as Promise<State>); use(j)',
        'const k: Promise<unknown> = parse(text); use(k)',
        'const l: Promise<unknown> = reply.json(); use(l)',
        'const m = JSON.parse(text) as Promise<unknown>; use(m)',
      ]
      expect(reported(statements)).toEqual(statements)
    })

    test('a result that nobody uses is accepted', () => {
      expect(reported(['JSON.parse(text)', 'void response.json()'])).toEqual([])
    })

    test('looks at the value of an assignment too', () => {
      const accepted = [
        'class A { #c: unknown; load(): unknown { return (this.#c ??= JSON.parse(text)) } }; use(A)',
        'let b: Promise<unknown> | undefined; const b2 = (): Promise<unknown> => (b ??= response.json()); use(b2)',
        'let c: unknown; let c2: unknown; c2 = c = JSON.parse(text); use([c, c2])',
        'let d: unknown; const d2 = (): unknown => d ?? (d = JSON.parse(text)); use(d2)',
        'const e: () => void = () => JSON.parse(text); use(e)',
        'let f: unknown; for (f = JSON.parse(text); ok; f = JSON.parse(text)) use(f)',
        'let g: unknown; const g2 = (g = JSON.parse(text), 1); use([g, g2])',
        'let h: unknown; const h2: () => void = () => (h = JSON.parse(text)); use([h, h2])',
        'let i; i = await verifyToken({ token: text }); use(i.payload.sub)',
      ]
      const statements = [
        'let n: unknown; const n2 = (): State => n ?? (n = JSON.parse(text)); use(n2)',
        'let j: unknown; const j2 = (j = JSON.parse(text)); use([j, j2])',
        'let k: unknown; let k2: State; k2 = k = JSON.parse(text); use([k, k2])',
        'let l: unknown; const l2: unknown = (l = JSON.parse(text))\nuse([l, l2 as State])',
        'let m: Promise<unknown> | undefined; use((await (m ??= response.json())) as State)',
      ]
      expect(reported([...accepted, ...statements])).toEqual(statements)
    })

    test('an unknown that comes only from satisfies does not count', () => {
      const statements = [
        "const a = { type: 'a', body: JSON.parse(text) } satisfies Message; const a2: State = a.body; use(a2)",
        'const b = [JSON.parse(text)] satisfies Array<unknown>; use(b[0].id)',
        "const c: { type: string; body: State } = { type: 'a', body: JSON.parse(text) } satisfies Message; use(c)",
        'const d = { list: [JSON.parse(text)] } satisfies { list: Array<unknown> }; use(d)',
        "const i = async (): Promise<{ type: string; body: State }> => { return { type: 'a', body: JSON.parse(text) } satisfies Message }; use(i)",
        "const j: Message | { type: string; body: State } = { type: 'a', body: JSON.parse(text) } satisfies Message; use(j)",
        'const k = async (): Promise<Array<State>> => { return [JSON.parse(text)] satisfies Array<unknown> }; use(k)',
      ]
      const accepted = [
        "const e: Message = { type: 'a', body: JSON.parse(text) } satisfies Message; use(e)",
        "const f: Message | undefined = { type: 'a', body: JSON.parse(text) } satisfies Message; use(f)",
        'const g: Array<unknown> = [JSON.parse(text)] satisfies Array<unknown>; use(g)',
        "use({ type: 'a', body: JSON.parse(text) } satisfies Message)",
        "const l = async (): Promise<Message> => { return { type: 'a', body: JSON.parse(text) } satisfies Message }; use(l)",
        "const m = async (): Promise<Message> => { return { type: 'a', body: await response.json() } satisfies Message }; use(m)",
        'const n = async (): Promise<Array<unknown>> => { return [JSON.parse(text)] satisfies Array<unknown> }; use(n)',
        "use(new Promise<Message>((resolve) => resolve({ type: 'a', body: JSON.parse(text) } satisfies Message)))",
        "const o: Message | { type: string } = { type: 'a', body: JSON.parse(text) } satisfies Message; use(o)",
        'const p = async (): Promise<{ v: State | null }> => { return { v: JSON.parse(JSON.stringify(state)) } satisfies { v: unknown } }; use(p)',
        'const q: { v: State } | { v: string } = { v: JSON.parse(JSON.stringify(state)) } satisfies { v: unknown }; use(q)',
        'const h: Record<string, unknown> = { a: JSON.parse(text) } satisfies { a: unknown }; use(h)',
        "const r: Message | Array<Message> = { type: 'a', body: JSON.parse(text) } satisfies Message; use(r)",
        'const s: Array<unknown> | { v: State } = [JSON.parse(text)] satisfies Array<unknown>; use(s)',
      ]
      expect(reported([...statements, ...accepted])).toEqual(statements)
    })

    test('looks at where the promise goes after a handler', () => {
      const accepted = [
        'const a: unknown = await response.json().catch(() => undefined); use(a)',
        'const b: unknown = await response.json().then(undefined, log).finally(() => log(1)); use(b)',
        'const c: State = await response.json().then(toState); use(c)',
        'const d = await response.json().then((value: unknown) => toState(value)); use(d)',
        'const e: Promise<unknown> = response.json() as Promise<unknown>; use(e)',
        'const k = await response.json().then(() => 1); use(k)',
        'const l: unknown = await response.json().then(); use(l)',
        'const m: unknown = await response.json().then(undefined); use(m)',
        'const n: unknown = await response.json().then(null, undefined).catch().finally(); use(n)',
      ]
      const statements = [
        'const f: State = await response.json().catch(() => undefined); use(f)',
        'const g = (await response.json().catch(log)) as State; use(g)',
        'const h = await response.json().then((value) => value.id); use(h)',
        'const i = await response.json().then(takeState); use(i)',
        "const j = await ky.get<State>('x').json().catch(log); use(j)",
        'const o: State = await response.json().then(); use(o)',
        'const p = (await response.json().catch()) as State; use(p)',
      ]
      expect(reported([...accepted, ...statements])).toEqual(statements)
    })
  })

  describe('copies', () => {
    test('accepts a copy where the destination accepts the original', () => {
      expect(
        reported([
          'const a = JSON.parse(JSON.stringify(state)) as State; use(a)',
          'const b: { id: number | string } = JSON.parse(JSON.stringify(state)); use(b)',
          'const c = <T,>(value: T): T => JSON.parse(JSON.stringify(value)); use(c)',
          'takeState(JSON.parse(JSON.stringify(state)))',
          'const d: unknown = JSON.parse(JSON.stringify(state)); use(d as State)',
          'use(<T,>(value: T): T => { const v: unknown = JSON.parse(JSON.stringify(value)); return v as T })',
          'const e = JSON.parse(JSON.stringify([state] as ReadonlyArray<State>)) as Array<State>; use(e)',
        ]),
      ).toEqual([])
    })

    test('accepts a copy of a generic value after null was ruled out', () => {
      const start = `${prelude}type Kinds = { a: { id: number }; b: { name: string } }
declare function read<K extends keyof Kinds>(kind: K): Kinds[K] | null
`
      const statement =
        'use(<K extends keyof Kinds>(kind: K) => { const value = read(kind); if (value === null) return; const copy: Kinds[K] = JSON.parse(JSON.stringify(value)); return copy })'
      expect(reported([statement], { start })).toEqual([])
    })

    test('reports a copy that becomes something else', () => {
      const start = `${prelude}declare const value: unknown
declare const untyped: any
declare function replace(key: string, value: unknown): unknown
`
      const statements = [
        'const a: State = JSON.parse(JSON.stringify(value)); use(a)',
        'const b: State = JSON.parse(JSON.stringify(untyped)); use(b)',
        'const c = JSON.parse(JSON.stringify(state)); use(c)',
        'const d: State = JSON.parse(JSON.stringify(state, replace)); use(d)',
        'const e: State = JSON.parse(JSON.stringify(state), replace); use(e)',
        'const f: unknown = JSON.parse(JSON.stringify(42))\nuse(f as State)',
        'const g = JSON.parse(JSON.stringify([1] as ReadonlyArray<number>)) as Array<State>; use(g)',
      ]
      expect(reported(statements, { start })).toEqual(statements)
    })
  })

  describe('tokens and lines', () => {
    test('reports a payload type, also when it is inferred', () => {
      const statements = [
        'const a: Token<State> = decodeSignedToken(text); use(a)',
        'const b: Token<State> = await verifyToken({ token: text }); use(b)',
        'const f = await verifyToken<State>({ token }); use(f)',
        'const g = await verifyToken({ token: tokenOrText }); use(g)',
        'use(async <T extends Token<State> | string,>(x: T) => verifyToken<State>({ token: x }))',
        'const h: any = await verifyToken({ token: text }); use(h)',
        'takeAny(decodeSignedToken(text))',
        'let j: any; j = await verifyToken({ token: text }); use(j)',
        'let k = [] as any; k = await verifyToken({ token: text }); use(k)',
        'const i = await verifyToken({ token })\nuse(i as Token<State & { name: string }>)',
        'const c = decodeSignedToken(text) as Token<State>; use(c)',
        'const d = (await verifyToken({ token: text })) as unknown as State; use(d)',
        'const e = decodeSignedToken(text)\nuse(e as Token<State>)',
        'const l: Token = decodeSignedToken(text)\nuse(l as Token<State>)',
        'const m: Token = await verifyToken({ token: text })\nuse(m as Token<State>)',
        'let n: Token | undefined\nn = decodeSignedToken(text)\nuse(n as Token<State>)',
        'const o = decodeSignedToken(text)\nuse(o as Token<any>)',
        'const p = decodeSignedToken(text)\nuse(p as Token<{ n?: number }>)',
        'const q = decodeSignedToken(text) as Token<{ n?: number }>; use(q)',
        'const r: Token<{ n?: number }> = await verifyToken({ token: openToken }); use(r)',
        'const s: any = decodeSignedToken(text) as Token; use(s)',
        'const t = verifyToken({ token: text })\nuse((await t) as Token<State>)',
        'const u: Promise<Token> = verifyToken({ token: text })\nuse((await u) as Token<State>)',
        'const v: Promise<Token> = verifyToken({ token: text })\nuse(v as Promise<Token<State>>)',
      ]
      expect(reported(statements)).toEqual(statements)
    })

    test('accepts a token without a payload type', () => {
      expect(
        reported([
          'const a: Token = decodeSignedToken(text); use(a)',
          'const b = await verifyToken<Record<string, unknown>>({ token: text }); use(b)',
          'const c = decodeSignedToken(text) as Token; use(c as Token)',
          'const d: unknown = await verifyToken({ token: text }); use(d)',
          'const e = await verifyToken({ token }); use(e.payload.id)',
          'const f: Token<{ id: number }> = await verifyToken({ token }); use(f as Token)',
          'const g: Token = decodeSignedToken(text); use(g as Token)',
          'const h: Token = decodeSignedToken(text); use(h as { payload: unknown })',
          'use(async <T extends Token<State>,>(x: T) => verifyToken({ token: x }))',
        ]),
      ).toEqual([])
    })

    test('a pattern without a type claims nothing', () => {
      const accepted = [
        'const { payload } = decodeSignedToken(text); use(payload)',
        "const { payload: a } = await verifyToken({ token: text, keyPurpose: 'write' }); use(a)",
        "const { payload: b } = await verifyToken({ token, keyPurpose: 'write' }); use(b.id)",
        'const { payload: c, header } = decodeSignedToken(text); use([c, header])',
        'const { payload: { iss } } = decodeSignedToken(text); use(iss)',
        'const { data, ...rest } = decodeSignedToken(text); use([data, rest])',
        'const { payload: d } = decodeSignedToken(text) as SignedToken; use(d)',
        'const { payload: { sub = 1 } = {} } = decodeSignedToken(text); use(sub)',
        'const { payload: e }: Token = decodeSignedToken(text); use(e)',
        'const { readable } = fromJSONLines(); use(readable)',
        'use(({ payload } = decodeSignedToken(text)) => payload)',
        'use(verifyToken({ token: text }).then(({ payload }) => payload))',
        'const { f: { payload: f } = decodeSignedToken(text) }: { f?: SignedToken } = {}; use(f)',
        'let g: unknown; ({ payload: { iss: g } } = decodeSignedToken(text)); use(g)',
        "let i2: unknown; ({ payload: i2 } = await verifyToken({ token, keyPurpose: 'write' })); use(i2)",
        'const [m2, n2] = [decodeSignedToken(text), 1]; use([m2.payload.iss, n2])',
        'const [{ payload: o2 }] = [decodeSignedToken(text)]; use(o2)',
        'const { p2: { payload: p2 } } = { p2: decodeSignedToken(text) }; use(p2)',
        'const [{ payload: q2 }, r2] = await Promise.all([verifyToken({ token: text }), response.text()]); use([q2, r2])',
        'const [s2] = await Promise.all([verifyToken({ token })]); use(s2.payload.id)',
        'for (const { payload: t2 } of [decodeSignedToken(text)]) use(t2)',
        'const l2 = decodeSignedToken(text); use(l2 as SignedToken<{ id?: unknown }>)',
        'let h: unknown; ({ payload: h } = decodeSignedToken(text)); use(h)',
      ]
      const statements = [
        'const { id } = JSON.parse(text); use(id)',
        'const [i] = JSON.parse(text); use(i)',
        'use(({ id }: any = JSON.parse(text)) => id)',
        'const { payload: j }: { payload: State } = decodeSignedToken<State>(text); use(j)',
        'const { payload: k }: { payload: { iss: string; n?: number } } = await verifyToken({ token: openToken }); use(k)',
        'const { payload: l }: any = decodeSignedToken(text); use(l)',
        'const [r]: [any] = [decodeSignedToken(text)]; use(r)',
        'const { s }: { s: any } = { s: decodeSignedToken(text) }; use(s)',
        'const [t] = [JSON.parse(text)]; use(t)',
        'let p: any; ({ payload: p } = decodeSignedToken(text)); use(p)',
        "let q: any; ({ payload: q } = await verifyToken({ token, keyPurpose: 'write' })); use(q)",
        'const { payload: m }: { payload: any } = decodeSignedToken(text); use(m)',
        "const { payload: n } = await verifyToken<State>({ token: text, keyPurpose: 'write' }); use(n)",
        'const { payload: o } = decodeSignedToken(text) as SignedToken<State>; use(o)',
      ]
      expect(reported([...accepted, ...statements])).toEqual(statements)
    })

    test('reports lines that are typed but not decoded', () => {
      const statements = [
        'const a: TransformStream<string, State> = fromJSONLines(); use(a)',
        'use(fromJSONLines<State>({ maxSize: 1 }))',
        'use(fromJSONLines<State>({ decode: undefined }))',
        'use(fromJSONLines(lineOptions))',
        'use(fromJSONLines() as TransformStream<string, State>)',
        'const b = fromJSONLines()\nuse(b as TransformStream<string | Uint8Array, any>)',
        'const c = fromJSONLines() as TransformStream<string, any>; use(c)',
      ]
      const accepted = [
        'const d = bytes.pipeThrough(fromJSONLines()); use(d)',
        'const e = fromJSONLines(); use(e as TransformStream<string, unknown>)',
        'use(fromJSONLines())',
        'use(fromJSONLines<State>({ decode: decodeState }))',
        'use(fromJSONLines<State>({ ...lineOptions, decode: (line) => decodeState(line) }))',
      ]
      expect(reported([...statements, ...accepted])).toEqual(statements)
    })
  })

  describe('variables', () => {
    test('a cast in an inner function of the variable’s function is reported', () => {
      const statement =
        'const a: unknown = JSON.parse(text)\nuse(() => { const inner = () => a as State; return inner })'
      expect(reported([statement])).toEqual([statement])
    })

    test('reports a cast that skips the check', () => {
      const statements = [
        'let a: unknown; try { a = JSON.parse(text) } catch { return }\nuse(a as State)',
        'const b: unknown = JSON.parse(text)\nuse(b as unknown as State)',
        'const c: unknown = JSON.parse(text)\nuse((c as Record<string, unknown>) as State)',
        'const d: unknown = JSON.parse(text)\nuse((d ?? {}) as State)',
        'const e: unknown = JSON.parse(text)\nuse(<State>e)',
        "const f: unknown = JSON.parse(text)\nif (typeof f === 'object') use(f as State | null)",
        'const g = response.json() as Promise<unknown>\nuse(await (g as Promise<State>))',
        'const h = parse(text)\nuse(h as State)',
        'const i: unknown = JSON.parse(text)\nuse(i! as State)',
        'const j: unknown = JSON.parse(text)\nuse(j as any)',
        'const k: unknown = JSON.parse(text)\nuse(k as { id: unknown; state: State })',
        'const l: unknown = JSON.parse(text)\nuse(l as Record<string, State>)',
        'const m: unknown = JSON.parse(text)\nuse(m as Array<unknown>)',
        'const n: unknown = JSON.parse(text)\nuse(n as () => void)',
        'const o = client.json()\nuse((await o) as State)',
        'const p = (value: unknown = JSON.parse(text)) =>\nvalue as State; use(p)',
        'const { value = JSON.parse(text) }: { value?: unknown } = {}\nuse(value as State)',
        'const q: unknown = JSON.parse(text)\nuse(q as null)',
        'const r: unknown = JSON.parse(text)\nuse(r as null | undefined)',
        'const s: unknown = JSON.parse(text)\nuse(s as Promise<unknown>)',
        'const t: unknown = await response.json()\nuse(t as Promise<unknown>)',
        'const u: Promise<unknown> = response.json()\nuse((await u) as Promise<unknown>)',
      ]
      expect(reported(statements)).toEqual(statements)
    })

    test('accepts a cast that claims nothing, or comes after a guard', () => {
      expect(
        reported([
          'const a: unknown = JSON.parse(text); use(a as Record<string, unknown> | null)',
          'const b: unknown = JSON.parse(text); use(b as { id?: unknown; name: unknown } | undefined)',
          'const c: unknown = JSON.parse(text); use(c as object)',
          "const d: unknown = JSON.parse(text); if (typeof d === 'string') use(d as 'a' | 'b')",
          'const e: unknown = JSON.parse(text); if (!isState(e)) return; use(e as State & { id: 1 })',
          'const f = response.json() as Promise<unknown>; use(f as Promise<Record<string, unknown>>)',
          'const g: unknown = JSON.parse(text); use((g as { id?: unknown }).id === 1)',
        ]),
      ).toEqual([])
    })

    test('follows the variable and not its name', () => {
      expect(
        reported([
          'const a: unknown = JSON.parse(text); use((a: unknown) => a as State); use(a)',
          'const b: unknown = state; use(b as State)',
        ]),
      ).toEqual([])
    })
  })

  describe('findings', () => {
    test('names the start of the code, on one line', () => {
      const root = sources({
        ...packages,
        'src/a.ts': `${prelude}export const a = (await ky
  .get<State>('https://example.com/a/long/path/to/the/state')
  .json()) as State
`,
      })
      expect(checkFile(root)).toEqual([
        {
          file: 'src/a.ts',
          line: prelude.split('\n').length,
          rule: RULE,
          message: message("ky .get<State>('https://example.com/a/long/path/to/the/state"),
        },
      ])
    })

    test('keeps what was found when the check stops', () => {
      const root = sources({ 'src/a.ts': 'export const a = JSON.parse("1")\n' })
      const config = join(root, 'tsconfig.json')
      const missing = join(root, 'missing.json')
      const projects = new Map([
        [config, [join(root, 'src/a.ts')]],
        [missing, []],
      ])
      let error
      try {
        checkInput({ api, compiler, root, projects })
      } catch (thrown) {
        error = thrown
      }
      expect(error.message).toBe(
        `Could not open the project ${missing}, check that the file exists`,
      )
      expect(error.findings).toEqual([
        { file: 'src/a.ts', line: 1, rule: RULE, message: message('JSON.parse("1")') },
      ])
    })
  })
})
