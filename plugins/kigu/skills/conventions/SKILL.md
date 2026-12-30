---
name: conventions
description: Use when writing or editing code in any shared repo - canonical TypeScript, formatting, build, testing, planning, and agent-conduct conventions shared across the stack.
---

# Conventions

Canonical coding conventions for every TairuFramework stack repo. Single source of truth -- repos point here instead of restating rules.

## Quick Reference

| Rule | Do | Don't |
|------|----|----|
| Type definitions | `type Foo = {...}` | `interface Foo {...}` |
| Arrays | `Array<T>` | `T[]` |
| Unknown shapes | `unknown`, `Record<string, unknown>` | `any` |
| Class privacy | `#field` + getter | `private`, `readonly`, `protected` |
| Constructor params | single `ClassNameParams` object | positional params |
| Function params | single `FunctionNameParams` object at 3+ params | 3+ positional params |
| Derived types | named, exported `type` | `ReturnType<typeof f>`, `Parameters<typeof f>[0]` |
| Blank lines | between statements, functions, methods | inside one object, type or field group |
| Abbreviations | `threadID`, `HTTP`, `JWT` | `threadId`, `Http`, `Jwt` |
| Type imports | `import type { Foo }` | `import('...').Foo` |
| Function bodies | `{}` when multi-line | multi-line implicit-return arrow |
| Comments | tool directives only | code comments |
| Expected failures | `Result<V, E>` from `@sozai/result` | hand-written `{ ok: false }` unions, `catch` with class checks for our own errors |
| Errors | `CodedError` with a reason from `error-registry.ts` | plain `Error` subclasses, checks on `name` or `message` |
| Platform access | the `Runtime` that you are given | `globalThis`, `crypto.randomUUID()`, bare `fetch`, `Date.now()` |
| Notifications | events from `@sozai/event` | `onX` callback options |
| Timers in packages | a scope of `getScheduler(runtime)` | `setTimeout`, `setInterval` |
| Repeated attempts | the piece that fits, see section 1.6 | a hand-written loop with a delay |
| Parsed input | `readJSON({ text, check })`, `checkInput(value, check)` or a guard | `JSON.parse(text) as State` |
| Placeholder values | real value, optional field, or throw | `{ id: '' }` to satisfy typecheck |
| Scope of change | only what the request requires | drive-by refactors and "improvements" |
| Build/tooling config | leave untouched unless the request is about it | "fixing" package.json scripts, lint config, `.npmrc` |
| Bulk rename/codemod | Node script, or `find` + `perl -pi -e` | `sed -i` on macOS (BSD sed silently no-ops) |
| Dependencies | stack packages (`kigu:stack-packages`) | third-party when a stack package fits |

Details and rationale below.

## 1. TypeScript Conventions

### Type Definitions
- **Always use `type` instead of `interface`** for all type definitions
- **Always use `Array<T>` instead of `T[]`** for array types
- **Never use `any` type** -- use `unknown`, `Record<string, unknown>`, or a more specific type
- Use union types and discriminated unions over enums
- Use descriptive generic type parameter names beyond single letters (e.g., `TData`, `TError`)
- Leverage conditional types and mapped types for complex transformations
- Use intersection types for composition
- **Name the types you need.** Do not derive a type from a value with `ReturnType<typeof f>`,
  `Awaited<ReturnType<typeof f>>`, `Parameters<typeof f>[n]`, `ConstructorParameters` or
  `InstanceType`. Give the function a named params or return type, export it, and import it.
  Derive a type only when its owning package exports no named type, or for platform values such
  as `ReturnType<typeof setTimeout>`.

```typescript
// Correct
export type MemoryBus = {
  publish: (topic: string, data: Uint8Array) => void
}
export function createMemoryBus(): MemoryBus {}

let bus: MemoryBus

// Incorrect
let bus: ReturnType<typeof createMemoryBus>
```

```typescript
// Correct
type ApiResponse<TData> = {
  data: TData
  errors: Array<ApiError>
}

// Incorrect
interface ApiResponse<T> {
  data: T
  errors: ApiError[]
}
```

### Class Conventions
- **Use ES private fields (`#field`), never the TypeScript `private` modifier**
- **Never use the TypeScript `readonly` modifier.** Use a `#field` for the value, and expose a getter when external read access is needed. This enforces immutability at runtime, not only at compile time
- Avoid the `protected` modifier. Prefer composition over inheritance that relies on it
- Constructor params: single object parameter with a `ClassNameParams` type

```typescript
type ConnectionManagerParams = {
  transport: Transport
  maxRetries: number
}

class ConnectionManager {
  #transport: Transport
  #maxRetries: number

  constructor(params: ConnectionManagerParams) {
    this.#transport = params.transport
    this.#maxRetries = params.maxRetries
  }

  // Expose read-only access via a getter instead of `readonly`
  get maxRetries(): number {
    return this.#maxRetries
  }
}
```

```typescript
// Incorrect -- TS-only modifiers, no runtime enforcement
class ConnectionManager {
  private transport: Transport
  readonly maxRetries: number
}
```

### Function Parameters
- **A function or method with 3 or more parameters takes one named parameters object.** Name its
  type `FunctionNameParams`, define it with `type` next to the function, and destructure it in
  the signature. Optional trailing parameters become optional properties.
- One or two positional parameters are fine.
- Keep positional parameters only when an external contract fixes the signature: an interface
  from another library, a platform callback, a `Proxy` trap.

```typescript
// Correct
type SealRecoveryParams = {
  groupInfo: Uint8Array
  publicKey: Uint8Array
  requestID: string
}

function sealRecovery({ groupInfo, publicKey, requestID }: SealRecoveryParams): Uint8Array {}

// Incorrect
function sealRecovery(groupInfo: Uint8Array, publicKey: Uint8Array, requestID: string) {}
```

### Naming
- Always use capital `ID` not `Id` (e.g., `threadID`, `spaceID`, `flowID`, `userID`)
- Apply the same pattern for similar abbreviations: `HTTP` not `Http`, `DID` not `Did`, `JWT` not `Jwt`
- Types use PascalCase, variables and functions use camelCase, constants use UPPER_SNAKE_CASE

### General Style
- Target ES2025 with strict mode enabled
- Use `const` assertions where appropriate
- Prefer template literals over string concatenation
- Export types alongside implementation when needed
- Use `type` keyword for type-only imports: `import type { Foo } from './foo.js'`
- **Wrap multi-line function bodies in `{}`.** Implicit-return arrows are for single expressions only. Never wrap a multi-line expression in parentheses to keep the implicit return.

```typescript
// Correct
const getName = (user: User) => user.name

const format = (user: User) => {
  const name = getName(user)
  return `${name} <${user.email}>`
}

// Incorrect -- multi-line implicit return
const format = (user: User) =>
  `${getName(user)} <${user.email}> ` +
  `(${user.role})`
```

### Comments
- **No code comments, only tool directives.** `kigu-check-comments check` enforces `comments-baseline.json`. Use `kigu:cleanup-comments` to pay down the baseline.
- **No plan/implementation-specific references** in code, comments, `describe`/`test` names, or identifiers -- no internal task numbers, plan item labels (e.g. `G7`, `Task 6`), or ticket IDs. Reference the durable concept or external spec (e.g. `SEP-2243`, `x-mcp-header`) instead. Plan labels are ephemeral, and they are meaningless once the plan is archived.

### Placeholder Values
- **NEVER use placeholder values to satisfy the type checker.** This is a MAJOR source of bugs that pass typecheck but fail at runtime.
- If a type expects a real value (UUID, URL, ID, token), provide a real one. Or refactor so that the call site does not require the value
- Do not write `{ id: '' }`, `{ url: 'TODO' }`, `{ token: 'xxx' }`, or similar just to make types compile
- If you genuinely cannot supply a real value, make the field optional, use `null`/`undefined` explicitly, or throw. Do not lie to the type system

```typescript
// Incorrect -- passes typecheck, breaks at runtime
const user: User = { id: '', name: 'Alice' }

// Correct -- generate or accept a real value
const user: User = { id: runtime.getRandomID(), name: 'Alice' }

// Correct -- make field optional if absence is meaningful
type User = { id?: string; name: string }
```

---

## 1.1. Errors

A code combines the repo namespace and a two-digit category.
For example, `KB06` means a conflict in Kubun.
The reason in `data.reason` identifies the exact case.

| No. | Name | Meaning | Usual action |
|---|---|---|---|
| 01 | `internal` | Unexpected failure | Report |
| 02 | `invalid` | The input, state or proof is not acceptable | Do not retry unchanged |
| 03 | `unauthenticated` | Credentials are missing, expired or rejected | Sign in |
| 04 | `denied` | The caller is known but not allowed | Stop, or request access |
| 05 | `notFound` | The target does not exist or is not visible | Treat as absent |
| 06 | `conflict` | The caller's view is stale or incomplete | Refresh or supply what is missing, then decide whether to retry |
| 07 | `limited` | A quota, rate or capacity limit was reached | Back off |
| 08 | `unavailable` | The operation did not run and may work later | Retry |
| 09 | `outcomeUnknown` | The operation was sent and may or may not have run | Check before retrying |
| 10 | `cancelled` | The caller or its owner stopped the operation, which may already have run | Ignore, or check first if it was a write |
| 11 | `unsupported` | The feature or operation does not exist here | Fall back |

| Prefix | Repo | Prefix | Repo |
|---|---|---|---|
| `SZ` | sozai | `TJ` | tejika |
| `HZ` | hozon | `KM` | kumiai |
| `KK` | kokuin | `MK` | mokei |
| `EK` | enkaku | `KB` | kubun |
| `TK` | teikyo | `YS` | yosura |

Kigu and Sakui have no namespace.

Call `defineErrors` only in `error-registry.ts`.
Use a literal namespace and a literal object of reasons.
Give each reason a unique `UPPER_SNAKE` name within its namespace, up to 59 characters.
Keep literal codes inside `defineErrors` arguments in `error-registry.ts`.
In Rust, keep literal codes in `error_registry.rs`.

### Create an error
- Use `Registry.create(reason, { message, cause, data })` by default.
- Write a subclass of `CodedError` only if the error has typed fields of its own, or if the class is already public API.
  Pass `Registry.params(reason, options)` whole to `super`.
- Give every thrown error that a caller, a log or a peer can see a reason. A plain `Error` is for a bug that nobody handles.

### Recognise an error

| Need | Use |
|---|---|
| The typed error, if it was made in this process | `Registry.match(error, ...reasons)` |
| The typed error, also if it came from a peer | `Registry.matchAny(error, ...reasons)` |
| A yes or no for a reason, also inside wrapped errors | `Registry.is(error, ...reasons)` |
| A yes or no for a category in one namespace | `Registry.hasCategory(error, ...categories)` |
| A yes or no for a category in all namespaces | `hasCategory(error, ...categories)` |

`match` and `matchAny` return the error or `undefined`, and ignore wrapped errors. Use them to declare a failure.

Never check the namespace alone.
Do not recognise our own errors by class or `name`. Two installed copies of a package have different classes.
WARNING -- never branch on `message`. Its text can change.

WARNING -- review every addition to `public` in `error-codes.json` because public reasons are visible to peers.
Pass registry parameters directly to `super` to preserve visibility.
Spreading or serialising the parameters drops the public marker.
Never mark an error rebuilt from a peer as public.

---

## 1.2. Promises and results

`kigu-check-code` fails on unhandled promises, incomplete switches, ignored results and unchecked input.
Handle the failure first. Write an exception only when the code is right and the check is wrong.
WARNING -- never add `void` or an empty `catch` only to silence the check. The failure stays and nobody sees it.

### Promises
- Wait with `await`, or return the promise.
- When nothing can wait, handle the error with `.catch(handler)`.
- Use `void` only if the function called handles its own errors. The same applies in a callback.

```typescript
// Correct
await load()
load().catch(reportError)

// Correct only if refresh() handles its own errors
onClick(() => void refresh())

// Incorrect
load()
onClick(async () => { await load() })
```

### Switches
- For our own types, list every case and write no `default`. A new case then fails the check at every `switch` that must change.
- For values from another device, raw payloads and parsed documents, write a `default`.
  A newer version can send a case that the type does not list, and the check cannot see that.
  A parser that maps unknown values first also works.

### Results
A `Result`, `AsyncResult` or `Execution` carries its failure in the value. `void`, `await` alone and `.catch()` do not handle it.

- **Use it.** Return it, or check it before you read the value. Check `ok`: if it is `false`, `error` holds the failure.
- **Drop it** only if the failure does not matter, and say so in the code:
  - `save().or(undefined)`, with `await` for an `AsyncResult`.
  - `await execution.recover(() => Result.ok(undefined))` for an `Execution`.
- These two forms, and the check of `ok`, need `@sozai/result` and `@sozai/execution` 0.3.0.
  In earlier versions, use `isOK()` or `isError()`. There is no `recover()` and `or()` takes only a value of the same type, such as `await execution.or(0)`.
- A `Result` with the failure type `never` may be ignored. An `AsyncResult` or `Execution` must always be awaited or returned, even if it cannot fail: nobody knows when an `AsyncResult` ends, and an `Execution` may not run at all.

```typescript
// Correct
const saved = await saveAsync()
if (!saved.ok) return saved

// Incorrect -- the failure is lost
await saveAsync()
void saveAsync()
onClick(() => save())
```

### Exceptions
Write the comment on the line before the code, with the reason why the code is safe:

```typescript
// kigu-allow ignored-result: <reason>
// oxlint-disable-next-line typescript/no-floating-promises -- <reason>
```

The `oxlint` form also takes `typescript/no-misused-promises` and `typescript/switch-exhaustiveness-check`, one rule per comment.
If one line needs both forms, write `kigu-allow` first.
The check rejects other forms, missing reasons and comments that are no longer needed.

---

## 1.3. Expected failures

Return a failure that the caller should act on, so that its type is visible. Throw everything else.

This section needs `@sozai/result` 0.3.0, `@sozai/execution` 0.3.0 and `@sozai/error` 0.1.1.
In a repository with earlier versions, keep throwing.

| Situation | Use |
|-----------|-----|
| The caller should act on a failure | `Result` or `AsyncResult` from `@sozai/result` |
| I/O that needs a retry, a timeout or cancellation, or that may not be needed | `Execution` from `@sozai/execution`. For other retries, see section 1.6 |
| More than two states, such as `idle`, `running`, `failed` | A plain union |
| Data sent over RPC, to a worker or to storage | A plain type described by the schema |

- Name the failure type in every signature.
  - Use a coded error if the failure may be thrown, logged or sent on: `RegistryError<typeof Registry, 'REASON'>`.
  - Use a literal such as `'not-finite'` for a local verdict.
- Do not declare plain `Error` subclasses side by side as failures. TypeScript cannot tell two of them apart if they have the same shape.
- For a generic subclass of `CodedError`, follow the `@sozai/error` README. Otherwise `instanceof` turns its reason into `any`.
- To declare a thrown error, recognise it in the second function of `Result.attempt` or `AsyncResult.attempt`.
  - Use `Registry.match(cause, ...reasons)`, or `Registry.matchAny` if the error can come from a peer. Unlike `Registry.is`, both ignore wrapped errors.
  - Use a class check only for errors from outside the stack.
  - Return `undefined` for any other error. `attempt` then throws it again.
- Always write the branch for a failure. TypeScript only makes you check `ok` before you read the value.
- If the result itself may be missing, compare with `false`: `if (check?.ok === false)`. `!check?.ok` treats a missing result as a failure.
- An `Execution` retries only declared failures and timed-out attempts. A thrown error ends it at once. Do not retry a timed-out attempt if the operation is not safe to repeat. Before you replace a retry loop, list every failure that it must still retry.
- Do not use an `Execution` where the caller must wait until the work has ended. After a timeout or an abort, the step may still run.
- Do not return `{ ok: true } | { ok: false }` unions by hand.

Keep throwing, with `orThrow()` at the edge:

- for bugs and unexpected failures;
- out of a transaction callback, because a returned failure commits;
- to a caller that only sees thrown errors, such as `retry()` or `withSpan`;
- from an RPC handler, which sends errors by throwing.

Coded errors do not survive JSON. Before you send or store a result, convert its coded error with `toErrorObject`.
WARNING -- check `isPublicError(error)` before you send one to a peer. `toErrorObject` does not check, and the message and data can be private.

If you change state before an `await`, reset it with `try/finally` or a `catch` that throws again. An unexpected error skips the code after the `await`, also with an `AsyncResult`.

---

## 1.4. Input

Data from outside the program is `unknown` until something has checked it: JSON text, HTTP bodies, stored rows, decoded tokens and messages.
`kigu-check-code` reports parsed input that gets a type without a check. This section needs `@sozai/json` 0.4.2 and `@sozai/schema` 0.1.11.

- `readJSON({ text, check })` parses the text and checks the value.
- `checkInput(value, check)` checks a value that is already parsed.

`check` is a type guard or a validator from `@sozai/schema`. Both functions return a `Result`, and the error never contains the value.
At an edge that throws, use `.orThrow()`. Do not use `asType` or `assertType` for input, because their error holds the whole value.
Build a validator at module level with `createLazyValidator`, never for each message.

```typescript
// Correct
const state = readJSON({ text, check: isState })
if (!state.ok) return state

// Correct
const value: unknown = JSON.parse(text)
if (isState(value)) start(value)

// Incorrect
const state = JSON.parse(text) as State
```

---

## 1.5. Runtime and events

### Runtime
- Take a `Runtime` from `@sozai/runtime` as a parameter, and pass it on.
- Use `runtime.fetch`, `runtime.getRandomID`, `runtime.getRandomValues` and `runtime.now`. Do not use the global functions.
- Only an application entry point or a test calls `createRuntime()`. Never call it at module level.

### Events
- Tell others that something happened with an `EventEmitter` from `@sozai/event`. Do not add `onX` callback options.
- Expose only the `EventsSource`, which can listen. Keep the emitter, or its `EventsSink`, for the code that emits.
- A function whose return value the code needs, such as `classify` or `resolveHost`, is a parameter and not an event.

---

## 1.6. Timers and retries

This section needs `@sozai/scheduler` 0.1.1 and `@sozai/runtime` 0.1.3.

### Timers
- In a package, take a scope of the shared scheduler: `getScheduler(runtime).scope('<name>')`.
- Dispose that scope with its owner. Never dispose the scheduler that you were given.
- WARNING -- a scope stops waiting for running callbacks after 5 seconds by default, and they may still run.
  If they use a resource that you close, such as a database, set `disposeTimeoutMs: false` on the scope.
  Wait for its `dispose()` before you close the resource, and make each callback stop when its signal aborts.
- To limit how much work runs at once, look at the lanes of the scheduler before you write a queue. The limit counts for the whole application.
- In a test, use `createTestClock()`. After the shutdown, check that `pending()` is empty.

### Which piece repeats an attempt

| Work | Use |
|------|-----|
| Runs in the background until it works | `job` of the scheduler |
| A caller waits, and the failures are declared | `Execution` with `retry` |
| A caller waits, and the failures are thrown | `retry()` from `@sozai/async` |
| The time of the next attempt is stored, so that it survives a restart | `getBackoffDelay()` from `@sozai/async` |
| A stream or connection that keeps its own state | `getBackoffDelay()` from `@sozai/async` |

The application wakes waiting jobs when the network returns or the computer resumes. The other pieces do not notice that,
unless your code listens to the `wake` event of its scope.

### Rules
- Decide in each place which failures it repeats, and prove it with a test.
  The category alone is not a safe rule: a device can be refused now and admitted a minute later.
- WARNING -- never send a write again if its outcome is unknown. It may have run, so find out first what happened.
  The category for this is `outcomeUnknown`.
- Only work that is safe to start again from the beginning may be a `job`.
- If a job ends as expected, for example because the owner closed or the request was refused, return from `run`.
  `'stop'` reports a failure.
- If an event can start an attempt early, do not count that attempt. Otherwise a few events make the next wait very long.
- Merge events that arrive together into one more attempt, not one for each event.
- When you replace a hand-written loop, keep its first delay, its longest delay and its reasons to stop.

```typescript
// Correct
const scheduler = getScheduler(runtime).scope('sync', { disposeTimeoutMs: false })
const syncing = scheduler.job({
  name: 'sync',
  lane: 'background',
  classify: (error): JobDecision => (SyncErrors.match(error, 'PEER_BUSY') ? 'retry' : 'stop'),
  run: ({ signal }) => sync(signal),
})
syncing.trigger()

// Incorrect
while (!stopped) {
  try {
    await sync()
    break
  } catch {
    await sleep(5_000)
  }
}
```

### When input is wrong

| From | Then |
|---|---|
| Another device or a hub | Refuse the smallest part that stands alone, and apply its valid neighbours. Never retry the same bytes |
| A web service, reading | Fail with the service's own error for a bad response. No automatic retry |
| A web service, writing | The write may have happened: category `outcomeUnknown` |
| Our storage, needed | Throw at the edge. Do not treat it as absent, overwrite it or delete it |
| Our storage, cache | Treat it as absent and fetch it again |
| Permission and approval records | Refuse access |
| A file, setting or command argument | Tell the user which file and field are wrong |

- Check every field that the code reads. Accept and keep unknown extra fields.
- Check signed data too, after its signature. A signature proves who wrote it, not that it has the right shape.
- Where callers decide by error type, turn `INVALID_INPUT` into the refusal that they already know. An unknown error is often tried again.

### Exceptions to the input check
Write the comment on the line before the code:

```typescript
// kigu-allow unchecked-input: <reason>
```

It holds if the same function wrote the text, or if a published signature must stay. "Trusted source" is not a reason.

### What the check cannot see
- Data that does not come from a call it knows: a database row, `event.data`, a parser from another library. The README of `@kigu/dev` lists the calls.
- A guard or schema that claims more than it tests.
- A value that goes through another function, a field or a second variable before it is cast.
- A date in a direct copy: `JSON.parse(JSON.stringify(state))` turns it into text, but its type stays.

---

## 2. Formatting

All repos use **Biome** for linting and formatting. Configuration lives in the repo root.

- **Indentation**: 2 spaces
- **Line width**: 100 characters
- **Quotes**: single quotes for strings, double quotes for JSX attributes
- **Trailing commas**: in all contexts
- **Semicolons**: as needed (not required everywhere)
- **Arrow functions**: always use parentheses -- `(param) => result`
- **JSX brackets**: same line
- **Imports**: Biome auto-organises imports
- **Blank lines**: use them to separate statements into logical steps, and between functions,
  methods and classes. Never put one inside a single object literal, type literal, call argument
  list, or run of class fields. Never put one right after an opening brace or right before a
  closing one. Biome does not enforce this.

Run `pnpm run lint` to format and lint all packages. Run before committing.

---

## 3. File Naming

| Category | Convention | Example |
|----------|-----------|---------|
| React components | PascalCase | `UserProfile.tsx` |
| React hooks | camelCase, as the hook | `useProfile.ts` |
| All other modules | kebab-case | `message-transport.ts` |
| Configuration files | kebab-case | `vite.main.config.ts` |
| Test files | `.test.ts` suffix | `tokenizer.test.ts` |
| Generated files | Never edit manually | `lib/`, `__generated__/`, `.gen.ts` |

---

## 4. Import Conventions

- Prefer **named imports** over default imports
- Two groups, separated by a blank line: **external** (Node builtins and all packages, including
  scoped `@scope/` ones) then **internal** (relative paths). Sorting within each group is
  alphabetical. Biome's `organizeImports` assist applies this on every `check --write` -- do not
  hand-sort
- Use workspace protocol for internal packages (e.g., `@sozai/schema`, `@kokuin/token`)
- Use **`type` keyword** for type-only imports
- **Always import types via module-level `import type`, never via dynamic `import()`** -- dynamic `import()` type annotations defeat tree-shaking, hurt readability, and bypass import organisation

```typescript
// Correct
import type { Transport } from '@enkaku/transport'

function connect(transport: Transport) {}

// Incorrect
function connect(transport: import('@enkaku/transport').Transport) {}
```

```typescript
import { readFile } from 'node:fs/promises'
import { Client } from '@enkaku/client'
import type { Transport } from '@enkaku/transport'
import { describe, expect, test } from 'vitest'

import { createHandler } from './handler.js'
import type { HandlerConfig } from './types.js'
```

---

## 5. Agent Conduct

How an agent should behave when writing or editing code in any stack repo. These apply to every change, not just feature work. For trivial tasks, use judgment -- they bias toward caution over speed.

### Think Before Coding
- State assumptions explicitly. If uncertain, ask before implementing.
- If multiple interpretations exist, surface them -- do not pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop and name what is confusing.

### Simplicity First
Write the minimum code that solves the problem. Nothing speculative.

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that was not requested.
- No error handling for impossible scenarios.
- If 200 lines could be 50, rewrite it.
- Before adding a third-party dependency or writing new utility code, check the `kigu:stack-packages`
  skill and prefer a stack package when one fits (e.g. `@sozai/schema` over Zod).

This is the same ethos as the Placeholder Values rule (section 1): do not add structure to satisfy an imagined requirement any more than you add fake values to satisfy the type checker.

### Surgical Changes
Touch only what the request requires. Every changed line should trace directly to the user's request.

- Do not "improve" adjacent code, comments, or formatting.
- Do not refactor things that are not broken.
- Match existing style, even if you would do it differently.
- Remove imports/variables/functions that **your** changes made unused. Do not delete pre-existing dead code -- flag it instead.
- **Never modify `package.json` scripts, lint/build configuration, or `.npmrc`.** The only exception is a request that is explicitly about them. If one looks wrong, flag it. Do not fix it in passing.

### Bulk Edits and Codemods
Development happens on macOS, where BSD `sed` differs from GNU sed in ways that fail silently.

- **Never use `sed -i` for bulk edits.** BSD sed's `-i` takes a mandatory backup suffix, multi-file
  invocations misbehave, and `\b` word boundaries are unsupported -- the command exits 0 having
  changed nothing.
- Write a small Node script, or use `find <dir> -name '*.ts' -exec perl -pi -e 's/old/new/g' {} +`.
- After any bulk edit, verify with `git diff --stat` that the expected files actually changed --
  a zero-file diff after a "successful" codemod means it no-opped.

### Goal-Driven Execution
Turn tasks into verifiable goals, then loop until verified.

- "Add validation" -> "Write tests for invalid inputs, then make them pass"
- "Fix the bug" -> "Write a test that reproduces it, then make it pass"
- "Refactor X" -> "Ensure tests pass before and after"

Strong success criteria let the agent loop independently. Weak criteria ("make it work") force constant clarification. This complements the TDD and verification-before-completion workflows, and the multi-stage `kigu:dev-loop` lifecycle documented in the `kigu:development` skill.

## 6. Root AGENTS.md shape

Every repo's root `AGENTS.md` is thin and repo-specific. It never restates the guardrails -- those
live in this skill -- and `CLAUDE.md` is just `@AGENTS.md`. Changing a shared rule then touches
only this skill, never every repo.

Shape:

```markdown
# <repo>

> Conventions: `kigu:conventions` skill (canonical -- do not restate).
> Stack map / sibling docs: `kigu:stack-map` skill.

## What this repo is
<one paragraph, repo-specific>

## Guardrails
See the `kigu:conventions` skill. Repo-specific only: <anything genuinely local, e.g. pnpm only>.
```

## 7. Canonical repo layout

Every stack repo matches one shape. Shared guidance is sourced from kigu skills, not copied.

### Root files
- `AGENTS.md` -- thin pointer (see §6). Source of truth for repo context.
- `CLAUDE.md` -- single line `@AGENTS.md`.
- `README.md` -- human-facing.
- `.changeset/` -- present where the repo publishes packages: pending `pnpm change` intents plus
  the `ledger.yaml` written by `pnpm version -r`. No `config.json` -- release settings live under
  `versioning:` in `pnpm-workspace.yaml`.

### docs/ tree
```
docs/
  index.md              # repo doc entry; links the stack overview (TairuFramework/kigu/docs/stack.md)
  agents/
    architecture.md     # repo-specific
    development.md       # thin: pointer to the `kigu:development` skill + repo-specific deltas only
    audits/             # read-only audit reports (`kigu:audit`), created on demand
    plans/              # permanent planning -- project-loop/dev-loop/complete/archive operate here
      next/ backlog/ completed/ archive/   # created on demand (no placeholder dirs)
      milestones/                          # optional
      roadmap.md  project-loop-state.md    # created on first project-loop write
  reference/            # domain docs
  guides/               # optional, user-facing
  superpowers/          # EPHEMERAL -- specs/ + plans/, branch-only, deleted before merge
```

### Rules
- Conventions are NOT duplicated per repo -- this skill is canonical. No `docs/agents/conventions.md`.
- Shared build/test workflow lives in the `kigu:development` skill, versioning and publishing in
  `kigu:releasing`. Each repo's `docs/agents/development.md` is a thin pointer plus
  repo-specific notes only.
- Domain reference docs live under `docs/reference/` (one name -- not `domains/` or `capabilities/`).
- Plan folders are created on demand. Never scaffold empty ones.
- The shared skills load because each repo's committed `.claude/settings.json` enables the
  kigu marketplace and the `kigu` plugin.

## 8. Writing docs, comments, and skills

Applies to Markdown prose in `docs/`, `AGENTS.md`, skill files, and to code comments. Code blocks,
identifiers, and CLI commands are exempt from every rule below. A skill's frontmatter
`description:` field is also exempt -- it stays one line and carries the routing triggers, whatever
its length.

The primary reader is an agent. Ambiguity is the failure mode, not vocabulary. These rules cut
ambiguity at a fixed, checkable cost.

### Quick reference

| Rule | Do | Don't |
|------|----|----|
| Spelling | British (`summarise`, `prioritised`) | American (`summarize`, `prioritized`) |
| Dashes | ` -- ` for parenthetical breaks | `—` (em dash), mixed styles in one repo |
| Semicolons | two sentences | `Do A; then do B` |
| Instruction sentences | one instruction, max 20 words | a step that chains grep, judge, fix, delete |
| Descriptive sentences | max 25 words, max 6 per paragraph | one 60-word paragraph-sentence |
| Voice | active, imperative for steps | "the file is written by the skill" |
| Terms | one term per concept, repo-wide | `spec` / `design doc` / `brief` for one thing |
| Warnings | risk word, then command, then reason | a bare "be careful" |

### Two modes

**Procedural** -- numbered steps, checklists, any text that tells the agent what to do.
- Imperative form. One instruction per sentence, unless the actions are simultaneous.
- Max 20 words per sentence. Split a longer step into lettered substeps.
- State the condition first, then the command, divided by a comma:
  `When the plan file has no Stage field, treat it as executing.`

**Descriptive** -- rationale, architecture notes, "what this repo is".
- No imperative. Max 25 words per sentence, max 6 sentences per paragraph, one topic per paragraph.
- Give information gradually. One subject per sentence.

### Warnings and guardrails

Write a warning in three parts, in this order:
1. A risk word that names the level (`CRITICAL`, `WARNING`, `NOTE`).
2. The command or condition.
3. The reason or consequence.

```markdown
CRITICAL: never reference a `docs/superpowers/` path from a persistent file.
Such a link dangles the moment the ephemeral files are deleted.
```

### Consistency

- Pick one term per concept and never vary it for style. Do not alternate `subagent` and `sub-agent`,
  or `spec` and `design doc`.
- Do not introduce a new abbreviation. Write the full word.
- Keep punctuation style uniform across a repo. Mixed dash styles across sibling files are a bug.
- British spelling applies to prose only. Keep the American form when it belongs to an identifier,
  an API name, or an external spec: `organizeImports`, `serialize()`, "Decentralized Identifier".
- `artifact` keeps its American form. It is the established term for build output and for CI
  uploads, so `artefact` would fight every tool the docs describe.

### Source

These rules are adapted from ASD-STE100 Simplified Technical English (Issue 9, 2025-01-15),
sections 2 thru 9 -- an international controlled-language standard for technical documentation:
<https://www.asd-ste100.org>.

Adapted, not adopted. The specification is ASD copyright and the name is a registered trademark.
Reproduction requires ASD's written authority, and the free-use grant covers aerospace and defence
organisations plus universities -- not this stack. So: do not copy rule text or the ~900-word
approved dictionary into any repo, and never claim STE compliance.

Deliberately not adopted: the controlled dictionary, the ban on using nouns as verbs (software
English needs `commit`, `merge`, `diff` as both), and the restricted verb tenses (agent docs are
conditional by nature).
