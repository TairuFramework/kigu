---
name: deslop
description: Use when cleaning up, reviewing or deslopping agent-written TypeScript or React code in any stack repo, or when a diff shows vacuous comments, effects that copy state, sequential awaits, positional parameters, ReturnType chains, type casts, callback options, globalThis access, plain Error subclasses, unchecked JSON input, hand-rolled retries, timers or helpers, or sleep-based tests.
---

# Deslop

Slop is code that works but carries agent habits: noise, needless state, casts and hand-rolled helpers.
A deslop removes slop and preserves behaviour.
The `kigu:conventions` skill is canonical. This skill lists the slop patterns and their fixes.

## Scope contract

A deslop changes the shape of code, never what it does.
The output is the same code with each slop pattern below replaced by its fix.

- Apply every pattern fix, including fixes that change behaviour, such as concurrency, thrown errors or absent values.
- Keep the delays, attempt limits and stop reasons of a retry when you replace its loop.
- Outside the pattern fixes, keep every observable behaviour: return values, retry counts, indices, URLs, headers and request bodies.
- Add code only where a fix requires it, such as a named type, a params object or an injected runtime.
- List the behaviour changes caused by pattern fixes in the report.
- Report behaviour bugs you notice as findings. Fix them only when the user asks.
- Edit tests only to delete vanity tests, replace sleep waits, and follow API changes from the deslop.

Out of scope: new constants for literals, new headers, URL encoding, new helpers and new test cases.
Input checks and new error paths are also out of scope, with one exception: add what `kigu-check-code` requires, and nothing more.

## Procedure

1. Scope the run to a diff, a package or the files the user names.
2. Grep the scope with the detection column of the table below.
3. Read each hit in context, then apply the fix.
4. For comments, follow `kigu:cleanup-comments`. Never write a new comment.
5. Run Biome, then the repo typecheck, then targeted tests for touched files only.
   Then run `kigu-check-code` on the touched paths, or `pnpm run check:code`. If the repo has a `check:error-codes` script, run it too.
6. Report fixes per pattern, plus the behaviour bugs you found and left.

## Slop patterns

| Slop | Detection | Fix |
|------|-----------|-----|
| Vacuous comment or JSDoc paraphrase | `//`, `/**` | Delete, per `kigu:cleanup-comments`. |
| 3+ positional parameters | signatures with 3+ params | One `FunctionNameParams` object type, per conventions. |
| Type utility chains | `ReturnType<typeof`, `Awaited<`, `Parameters<` | Export a named type from the source module. |
| Double cast or `never` cast | `as unknown as`, `as never` | Type the source correctly, or narrow with a guard. If a stack package type lacks the member, stop and report the upstream gap. Never invent a local stand-in type. |
| Nested await | `await (await` | Split into two named awaits. |
| Sequential independent awaits | consecutive `await` lines, `await` inside `for` | `Promise.all` when no call needs another's result. |
| Callback option | `onX:` in options or params types | `EventEmitter` from `@sozai/event`. Delete the option, without adding events, if no caller uses it. |
| Global runtime access | `globalThis.crypto`, `crypto.randomUUID`, bare `fetch(`, `Date.now()` | Take a `Runtime` from `@sozai/runtime` and call `runtime.fetch`, `runtime.getRandomID`, `runtime.now`. Thread it from the caller or the app's existing runtime source. Never call `createRuntime()` at module level. |
| Hand-rolled async helper | `new Promise((resolve) => setTimeout` | `sleep` and `defer` from `@sozai/async`. |
| Hand-rolled retry | a loop with `catch` and a delay, `attempts++`, `2 ** attempt` | Choose the piece with the table in section 1.6 of the conventions. Never repeat a write whose outcome is unknown. If the loop does that, report a behaviour bug. |
| Raw timer in a package | `setTimeout(`, `setInterval(` | A scope of `getScheduler(runtime)`, disposed with its owner. |
| Plain error class | `extends Error` | A reason in `error-registry.ts` and `Registry.create`. Keep the class, as a subclass of `CodedError`, only if it is public API or has typed fields. |
| Error recognised by text or class | `error.name ===`, `.message.includes`, `instanceof` on our own errors | `Registry.match`, or `Registry.matchAny` if it can come from a peer. |
| Hand-written result | `{ ok: false`, `{ success: false` | `Result` or `AsyncResult` from `@sozai/result`. Keep a plain union for more than two states, and for data sent over RPC or stored. |
| Unchecked input | `JSON.parse(` or `.json()` followed by `as` or a typed variable | `readJSON` or `checkInput` from `@sozai/json`. |
| `void` that hides a failure | `void save()`, `onClick={async` | Handle the error in the function or with `.catch(handler)`. Check or return a `Result`. |
| Default no-op callback | `= () => {}` | Make the parameter optional and call it with `?.()`. |
| Compat re-export | `export { x as y }`, re-export-only modules | Delete it and update the importers. |
| Silent swallow | `.catch(() => {})`, empty `catch {}`, `void load()` when `load` does not handle its own errors | Await and propagate, or handle the error explicitly. An empty `catch` inside a retry loop is a hand-rolled retry. |
| Placeholder value | `?? ''`, `?? 0`, `'x'` | Model absence with `null` or a missing branch, per conventions. |

## React

Effects exist only for external subscriptions, imperative DOM or native work, timers and resource lifetime.

| Slop | Fix |
|------|-----|
| Effect that sets state from props or state | Compute the value in render. Do not wrap a cheap computation in `useMemo`. |
| Effect that resets state on a prop change | Reset with a `key` on the component. |
| Effect that reacts to a flag set by a handler | Move the work into the handler. |
| `useRef` plus an effect to keep the latest callback | `useEffectEvent`. |
| Object created in an effect and stored in state | Derive it in render or with `useMemo` on its real inputs. |
| Several `useState` calls that change together | One named state type. Use a discriminated union with `useReducer` for workflows. |
| Data loading in a `useEffect` with `loading`, `error` and data states | The repo request hook for local reads, or a jotai async atom with `loadable` for shared reads. |
| Shared app data in context or copied state | A jotai atom that is the source itself, never a copy filled by an effect. |
| Platform branches inside a shared component | A `.web.tsx` file for web-only code. |

Never add state to reproduce an old loading or flashing quirk. Accept the hook's behaviour and list the change.

Search for the repo's request hook before keeping a loader effect. A cancelled flag in a loader effect is still a loader effect.

## Tests

- Replace `setTimeout` waits with awaiting the promise, or with fake timers.
- Await calls that the test asserts on. A floating call followed by a sleep is a race.
- Delete vanity tests that assert only `toBeDefined` or that a function exists.
- Inject the runtime instead of `vi.stubGlobal('fetch')`.
- Never import from another package's test files. Shared helpers go in a test-utils package.

## Rationalisations

| Excuse | Reality |
|--------|---------|
| "I could not verify the `@sozai` API" | Read `kigu:stack-packages`, or the package source under `stack/sozai/packages`. |
| "My own `Runtime` type is close enough" | Import `Runtime` from `@sozai/runtime`. A local copy is a hand-rolled helper. |
| "A local `sleep` is one line" | One line still duplicates `@sozai/async`. Import it. |
| "The loader effect is fine with a cancelled flag" | The repo request hook already guards stale responses. Use it. |
| "`useMemo` is safer than computing in render" | Cheap derivations go in render. The React Compiler handles memoisation. |
| "The fix changes behaviour, so I will leave the slop" | Pattern fixes may change behaviour. Apply them and list the change. |
| "`retry` throws on exhaustion, so I keep the loop" | Silent exhaustion is the slop. Throwing is the fix. |
| "Every loop becomes `retry`" | `retry` is only for a caller that waits. Background work is a `job`, and a stored attempt uses `getBackoffDelay`. |
| "`void` makes the check pass" | The failure is still lost. Handle it. |
| "The peer always sends valid data" | It can be another version, or hostile. Check the input. |
| "No runtime source, so I create one in the module" | A module-level runtime is global access again. Take it as a parameter or prop. |
| "A local type replaces the cast" | A stand-in hides the upstream gap. Report it. |
| "The callback option is simple" | Callback options are the pattern the stack replaced with events. |
| "While I am here, I will add a header or a check" | That is a behaviour change. Report it as a finding. |
| "More tests make the cleanup safer" | New cases widen the diff. Keep tests to the scope contract. |
| "The magic number deserves a constant" | Out of scope. Leave literals as they are. |
