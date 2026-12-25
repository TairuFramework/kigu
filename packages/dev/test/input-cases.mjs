const declaredPackage = (name, declarations) => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({
    name,
    type: 'module',
    types: './index.d.ts',
  }),
  [`node_modules/${name}/index.d.ts`]: declarations,
})

export const packages = {
  ...declaredPackage(
    '@sozai/json',
    `export declare function parse<T = unknown>(json: string): T
export declare function b64uToJSON<T = Record<string, unknown>>(text: string): T
`,
  ),
  ...declaredPackage(
    '@sozai/http-client',
    `export type HTTPResponse = { json<T>(): T }
export type HTTPClient = { json<T>(request: { url: string }): Promise<T> }
`,
  ),
  ...declaredPackage(
    '@sozai/stream',
    `export type Options<T> = { maxSize?: number; decode?: (text: string) => T }
export declare function fromJSONLines<T = unknown>(options?: Options<T>): TransformStream<Uint8Array | string, T>
`,
  ),
  ...declaredPackage(
    '@enkaku/transport',
    `export declare function decodeMessage<T = unknown>(message: unknown): T
export declare function parseMessage<T = unknown>(text: string, decode?: (text: string) => T): T
`,
  ),
  ...declaredPackage(
    '@kokuin/token',
    `type Claims = Record<string, unknown>
type SignedHeader = { [name: string]: unknown; typ: 'JWT'; alg: string }
type SignedPayload = { [name: string]: unknown; iss: string; sub?: string; exp?: number }
export type SignedToken<P extends Claims = Claims, H extends Claims = Claims> = {
  data: string
  header: SignedHeader & H
  payload: SignedPayload & P
  signature: string
}
export type UnsignedToken<P extends Claims = Claims, H extends Claims = Claims> = {
  data?: string
  header: { [name: string]: unknown; alg: 'none' } & H
  payload: P
  signature?: undefined
}
export type VerifiedToken<P extends Claims = Claims, H extends Claims = Claims> = SignedToken<P, H> & {
  verifiedFor: 'read' | 'write'
  verifiedPublicKey: Uint8Array
}
export type Token<P extends Claims = Claims, H extends Claims = Claims> =
  | UnsignedToken<P, H>
  | SignedToken<P, H>
  | VerifiedToken<P, H>
type Params<P extends Claims> = { token: Token<P> | string; keyPurpose?: 'read' | 'write' }
export declare function decodeSignedToken<P extends Claims = Claims, H extends Claims = Claims>(token: string): SignedToken<P, H>
export declare function verifyToken<P extends Claims = Claims>(params: Params<P> & { allowUnsigned?: false }): Promise<VerifiedToken<P>>
export declare function verifyToken<P extends Claims = Claims>(params: Params<P> & { allowUnsigned: true }): Promise<Token<P>>
`,
  ),
  ...declaredPackage(
    '@kubun/db-adapter',
    'export declare function decodeJSON<T = unknown>(kind: string, value: unknown): T | null\n',
  ),
  ...declaredPackage(
    '@kubun/store-connector',
    'export declare function decodeJSONColumn(adapter: { kind: string }, value: unknown): unknown\n',
  ),
  ...declaredPackage(
    'ky',
    `export type Schema<T> = { validate(value: unknown): T }
export type ResponsePromise<T = unknown> = Promise<Response> & {
  json: {
    <J = T>(schema?: undefined): Promise<J>
    <T>(schema: Schema<T>): Promise<T>
  }
}
declare const ky: { get<T = unknown>(url: string): ResponsePromise<T> }
export default ky
`,
  ),
}

export const prelude = `import { decodeMessage, parseMessage } from '@enkaku/transport'
import { decodeSignedToken, type SignedToken, type Token, verifyToken } from '@kokuin/token'
import { decodeJSON } from '@kubun/db-adapter'
import { decodeJSONColumn } from '@kubun/store-connector'
import type { HTTPClient, HTTPResponse } from '@sozai/http-client'
import { b64uToJSON, parse, parse as parseJSON } from '@sozai/json'
import * as json from '@sozai/json'
import { fromJSONLines, type Options } from '@sozai/stream'
import ky, { type ResponsePromise, type Schema } from 'ky'
type State = { id: number }
declare const text: string
declare const ok: boolean
declare const state: State
declare const response: Response
declare const client: ResponsePromise
declare const http: HTTPClient
declare const reply: HTTPResponse
declare const schema: Schema<State>
declare const lineOptions: Options<State>
declare const token: Token<State>
declare const openToken: Token
declare const bytes: ReadableStream<Uint8Array | string>
declare const tokenOrText: Token<State> | string
declare const adapter: { kind: string }
declare const maybe: ResponsePromise | undefined
declare const maybeKy: typeof ky | undefined
declare const maybeDecode: ((text: string) => State) | undefined
type Message = { type: string; body: unknown }
declare function use(value: unknown): void
declare function take(value: unknown): void
declare function takeAny(value: any): void
declare function takeState(value: State): void
declare function isState(value: unknown): value is State
declare function decodeState(text: string): State
declare function toState(value: unknown): State
declare function log(error: unknown): void
`

export const good = [
  'const a: unknown = JSON.parse(text); use(a)',
  'take(JSON.parse(text))',
  'const b = JSON.parse(text) as unknown; use(b)',
  'const c: unknown = await response.json(); use(c)',
  'const d: Promise<unknown> = response.json(); use(d)',
  'const e = await client.json<unknown>(); use(e)',
  'const f: State = JSON.parse(JSON.stringify(state)); use(f)',
  'const g: unknown = JSON.parse(text); if (isState(g)) use(g)',
  'const h: unknown = JSON.parse(text); const r = h as Record<string, unknown>; use(r)',
  'const i = decodeSignedToken(text); use(i.payload.sub)',
  'const j = fromJSONLines({ decode: decodeState }); use(j)',
]

export const bad = [
  'const a: State = JSON.parse(text); use(a)',
  'const b = JSON.parse(text) as State; use(b)',
  'const c = JSON.parse(text) as unknown as State; use(c)',
  'const d = JSON.parse(text); use(d)',
  'const { id } = JSON.parse(text); use(id)',
  'const e = (await response.json()) as State; use(e)',
  'const f: Promise<unknown> = JSON.parse(text); use(f)',
  'const g: unknown = JSON.parse(text)\nuse(g as State)',
  'const h: unknown = JSON.parse(text)\nif (h != null) use(h as State)',
  "const i: unknown = JSON.parse(text)\nif (typeof i === 'object' && i !== null) use(i as State)",
  'const j: Promise<unknown> = response.json()\nuse((await j) as State)',
  'const k = JSON.parse(JSON.stringify(42)) as State; use(k)',
  'const l = parse<State>(text); use(l)',
  'const m: State = parse(text); use(m)',
  'const n = decodeSignedToken<State>(text); use(n)',
  'const o = await verifyToken<State>({ token: text }); use(o)',
  'const p = fromJSONLines<State>(); use(p)',
  'const q = b64uToJSON(text); use(q)',
  'class R { #c: unknown; load(): State { return (this.#c ??= JSON.parse(text)) } }; use(R)',
  'class S { #c: unknown; async load(): Promise<State> { return (this.#c = await response.json()) } }; use(S)',
  'let t: unknown; const t2: State = (t = JSON.parse(text)); use(t2)',
  'let u: unknown; use(() => (u = JSON.parse(text)) as State)',
]
