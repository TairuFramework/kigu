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
    return checkFile(root).map(({ file, line, rule }) => {
      expect({ file, rule }).toEqual({ file: 'src/a.ts', rule: RULE })
      return statements[line - first]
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
        'use(decodeJSONColumn<State>(text))',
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
          'use(decodeJSONColumn(text))',
          'use(reply.json())',
          "use(await http.json({ url: 'x' }))",
          "use(await ky.get('x').json())",
          'const rest: unknown = b64uToJSON(text); use(rest)',
        ]),
      ).toEqual([])
    })

    test('accepts json() of ky with a schema', () => {
      expect(reported(["takeState(await ky.get('x').json(schema))"])).toEqual([])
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
        'const c: unknown = await response.json(); use(c as State)',
      ]

      test('json() is recognised with types from @types/node and without lib.dom', () => {
        expect(
          reported([...casts, ...accepted, 'const d = await response.json(); use(d)'], {
            start,
            compilerOptions: NODE,
          }),
        ).toEqual(casts)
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
      ]
      expect(reported(statements)).toEqual(statements)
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
      ]
      expect(reported(statements)).toEqual(statements)
    })

    test('a result that nobody uses is accepted', () => {
      expect(reported(['JSON.parse(text)', 'void response.json()'])).toEqual([])
    })

    test('looks at where the promise goes after a handler', () => {
      const accepted = [
        'const a: unknown = await response.json().catch(() => undefined); use(a)',
        'const b: unknown = await response.json().then(undefined, log).finally(() => log(1)); use(b)',
        'const c: State = await response.json().then(toState); use(c)',
        'const d = await response.json().then((value: unknown) => toState(value)); use(d)',
        'const e: Promise<unknown> = response.json() as Promise<unknown>; use(e)',
      ]
      const statements = [
        'const f: State = await response.json().catch(() => undefined); use(f)',
        'const g = (await response.json().catch(log)) as State; use(g)',
        'const h = await response.json().then((value) => value.id); use(h)',
        'const i = await response.json().then(takeState); use(i)',
        "const j = await ky.get<State>('x').json().catch(log); use(j)",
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
        'const f: unknown = JSON.parse(JSON.stringify(42)); use(f as State)',
        'const g = JSON.parse(JSON.stringify([1] as ReadonlyArray<number>)) as Array<State>; use(g)',
      ]
      expect(reported(statements, { start })).toEqual(statements)
    })
  })

  describe('tokens and lines', () => {
    test('reports a payload type, also when it is inferred', () => {
      const statements = [
        'const a: Token<State> = decodeSignedToken(text); use(a)',
        'const b = await verifyToken(token); use(b)',
        'const c = decodeSignedToken(text) as Token<State>; use(c)',
        'const d = (await verifyToken(text)) as unknown as State; use(d)',
        'const e = decodeSignedToken(text); use(e as Token<State>)',
      ]
      expect(reported(statements)).toEqual(statements)
    })

    test('accepts a token without a payload type', () => {
      expect(
        reported([
          'const a: Token = decodeSignedToken(text); use(a)',
          'const b = await verifyToken<Record<string, unknown>>(text); use(b)',
          'const c = decodeSignedToken(text) as Token; use(c as Token)',
          'const d: unknown = await verifyToken(text); use(d)',
        ]),
      ).toEqual([])
    })

    test('reports lines that are typed but not decoded', () => {
      const statements = [
        'const a: ReadableStream<State> = fromJSONLines(); use(a)',
        'use(fromJSONLines<State>({ maxSize: 1 }))',
        'use(fromJSONLines<State>({ decode: undefined }))',
        'use(fromJSONLines(lineOptions))',
        'use(fromJSONLines() as ReadableStream<State>)',
      ]
      const accepted = [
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
        'const a: unknown = JSON.parse(text); use(() => { const inner = () => a as State; return inner })'
      expect(reported([statement])).toEqual([statement])
    })

    test('reports a cast that skips the check', () => {
      const statements = [
        'let a: unknown; try { a = JSON.parse(text) } catch { return }; use(a as State)',
        'const b: unknown = JSON.parse(text); use(b as unknown as State)',
        'const c: unknown = JSON.parse(text); use((c as Record<string, unknown>) as State)',
        'const d: unknown = JSON.parse(text); use((d ?? {}) as State)',
        'const e: unknown = JSON.parse(text); use(<State>e)',
        "const f: unknown = JSON.parse(text); if (typeof f === 'object') use(f as State | null)",
        'const g = response.json() as Promise<unknown>; use(await (g as Promise<State>))',
        'const h = parse(text); use(h as State)',
        'const i: unknown = JSON.parse(text); use(i! as State)',
        'const j: unknown = JSON.parse(text); use(j as any)',
        'const k: unknown = JSON.parse(text); use(k as { id: unknown; state: State })',
        'const l: unknown = JSON.parse(text); use(l as Record<string, State>)',
        'const m: unknown = JSON.parse(text); use(m as Array<unknown>)',
        'const n: unknown = JSON.parse(text); use(n as () => void)',
        'const o = client.json(); use((await o) as State)',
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
