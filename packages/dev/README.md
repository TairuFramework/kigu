# @kigu/dev

One devDependency that brings the whole toolchain (Biome, SWC, TypeScript, tsrs,
oxlint, Turbo, Vitest, tsx, del-cli) and the shared configs in one package, so the
tools and the configs they drive stay in sync.

```jsonc
// a repo's package.json
{
  "devDependencies": { "@kigu/dev": "^0.4.0" }
}
```

Then extend the configs:

- **TypeScript** — `"extends": "@kigu/dev/tsconfig.json"`
- **Biome** — `"extends": ["@kigu/dev/biome.json"]`
- **SWC** — `"extends": "@kigu/dev/swc.json"`

Note: the tsconfig sets `"types": []`, so ambient type packages are opt-in —
add e.g. `"types": ["node"]` in a package that uses Node.js globals.

## TypeScript 7

`tsc` is TypeScript 7. The `typescript` module only exports the version. The compiler API is in
`typescript/sync` (`new API()`, then `createProgram`, `createSourceFile` or `transpileModule`; close
it when done) and `typescript/ast` (node types, guards and the scanner). A tool that still needs the
TypeScript 6 API must declare `@typescript/typescript6` itself. That package also provides `tsc6`.

TypeScript 7 rejects `baseUrl` and `moduleResolution: node`. Write `paths` entries relative to
the tsconfig (`"./packages/*"`) and use `nodenext` or `bundler`.

## Type checks

`kigu-types` checks types with tsrs, a faster compiler that follows one TypeScript version.
It passes its arguments on. Use it in `test:types` and keep `tsc` in the build scripts:

```json
{
  "scripts": {
    "build:types": "tsc --emitDeclarationOnly",
    "test:types": "kigu-types --noEmit"
  }
}
```

Run the package's own `build:types` before `test:types`, so that `tsc` still checks all sources.
With Turbo, `test:types` depends on `["^build:types", "build:types"]`.

`@kigu/dev` pins the versions of both compilers.
`kigu-types` fails if the `tsc` on the `PATH` has another version than tsrs follows. A repo that declares
`typescript` itself must use the version that the message names.
A new TypeScript version has to wait until a tsrs version follows it.

If tsrs has a bug, a release of `@kigu/dev` moves every repo back to TypeScript itself:

1. In `toolchain.mjs`, change the default compiler from `tsrs` to `typescript`.
2. In `package.json`, move `oxlint-tsgolint` from `devDependencies` to `dependencies`.

This changes both `kigu-types` and `kigu-check-code`. To compare the two compilers in one package,
run `KIGU_COMPILER=typescript kigu-types --noEmit`. The variable does not work for
`kigu-check-code` in other repos, because `oxlint-tsgolint` is not installed there.

## Code check

`kigu-check-code` finds failures that code ignores and that the compiler accepts.

```
kigu-check-code [paths...] [--also <dir>]... [--root <dir>]
```

Without paths, it checks `packages/*/src` and `apps/*/src`. Paths replace these folders, and
`--also` adds to them. Both accept folders, files and globs relative to the root.
`--root` defaults to the current directory. The old option `--input` is still accepted and changes
nothing. Only `.ts`, `.tsx`, `.mts` and `.cts` files are checked, so
JavaScript is not, even with `allowJs`. Tests (`*.test.*`), stories (`*.stories.*`),
declaration files and generated files (`*.gen.ts`, `*.gen.tsx`, `__generated__`) are left out.

Build the packages first, because the check needs current types. Add a `check:code` script at the
repo root that runs `kigu-check-code`, and run it before committing.
Enable `code-check: true` on the reusable build-test workflow to run the script in CI.

### What it reports

Each finding is one line with the file, line, rule and what to do. Any finding fails the command.

| Rule | Reports | Fix |
|------|---------|-----|
| `typescript/no-floating-promises` | A promise that nobody waits for: `load()` | `await` it, return it, or handle the error with `.catch(handler)` |
| `typescript/no-misused-promises` | An `async` function where the caller does not wait: `onClick={async () => …}` | Handle the errors in the function, then pass `() => void load()` |
| `typescript/switch-exhaustiveness-check` | A `switch` without all cases and without a `default` | Add the missing cases |
| `ignored-result` | A dropped `Result`, `AsyncResult` or `Execution`: `save()`, `await saveAsync()`, `void execution`, `onClick={save}` | Return it, check it, or drop it with `or()` or `recover()` |
| `unchecked-input` | Parsed input that gets a type without a check: `JSON.parse(text) as State` | Check it with `readJSON()`, `checkInput()` or a guard, see [Unchecked input](#unchecked-input) |
| `type-error` | A type error in a checked file, because the other rules find nothing without types | Build the packages, then fix what is left |
| `no-project`, `typescript/tsconfig-error` | A file outside every TypeScript project, a `tsconfig.json` with an error or `noCheck`, or a `jsconfig.json` nearer to the file than the `tsconfig.json` | Fix the `tsconfig.json`, or remove the `jsconfig.json` |
| `exception` | An exception comment that is wrong or no longer needed | Do what the message says |

`void load()` passes, and is right only if `load` handles its own errors. `void` does not help for
a result, because the failure is in the value. A `Result` whose failure type is `never` may be
dropped. An `AsyncResult` or `Execution` must always be awaited or returned, even if it cannot
fail: nobody knows when an `AsyncResult` ends, and an `Execution` may not run at all.
The `kigu:conventions` skill has examples of the right code. It says when a `switch` needs a
`default`, and what to do if the installed version has no `recover()`.

An oxlint configuration or ignore file in the repo changes nothing.

### Unchecked input

Data from outside the program is `unknown` until something has checked it. The value that
these calls decode must go into `unknown`. The rule needs `strictNullChecks`, which `strict` turns on:

- `JSON.parse`, and `json()` without arguments if it returns `any` or `unknown`, or if the caller chooses its type
- `parse` and `b64uToJSON` of `@sozai/json`, and `json` of `@sozai/http-client`
- `fromJSONLines` of `@sozai/stream` without `decode`. The stream keeps its type, with `unknown` lines
- `decodeMessage` of `@enkaku/transport`, and its `parseMessage` without a decoder
- `decodeSignedToken` and `verifyToken` of `@kokuin/token`. The token keeps its type, with an unknown payload. It must
  not go into `any` or get a payload type, unless all fields of that type are `unknown`: `{ id?: unknown }` claims nothing.
  `verifyToken` may keep the payload type of a token that is already a typed object
- `decodeJSON` of `@kubun/db-adapter` and `decodeJSONColumn` of `@kubun/store-connector`

```ts
const value: unknown = JSON.parse(text)
if (isState(value)) start(value)
```

A type argument other than `unknown`, a typed or `any` destination, destructuring and a cast are reported.
`as unknown` is accepted, but the value must not go into `any` after it. A library parameter of type `any` counts too,
such as `console.log(await response.json())`: put the value into an `unknown` variable first. A guard may take it as
`any`: `Array.isArray(JSON.parse(text))`. A method that returns `this is State` does not check its argument, so it is
no guard for it. A result that nobody uses is accepted.
An assignment that is used as a value counts twice: `return (this.#state ??= JSON.parse(text))` needs an `unknown` field
and an `unknown` return type. An `unknown` that comes only from `satisfies` does not count, because the value stays `any`.
A variable that holds the result must not be cast before a guard has narrowed it. Ruling out `null` or testing
`typeof value === 'object'` is not enough. A cast of the variable to a type whose fields are all `unknown`, such as
`Record<string, unknown>`, is accepted, because guards need it. So is a direct copy,
`JSON.parse(JSON.stringify(state))`, where the destination accepts the type of `state`.

### Exceptions

Fix the code first. If it is right as it is, write a comment on the line before, with a reason:

```ts
// kigu-allow ignored-result: <reason>
// kigu-allow unchecked-input: <reason>
// oxlint-disable-next-line typescript/no-floating-promises -- <reason>
```

The `oxlint-disable-next-line` form works for the three `typescript/` rules that check promises and
switches, with one rule in each comment. It covers every finding of that rule on the next line.
The `kigu-allow` form covers every finding of the named rule that starts on the next line.
If one line needs both forms, write `kigu-allow` first. An exception for `unchecked-input` holds if the same function wrote the text, or if a published signature must stay.
"Trusted source" is not a reason.

These fail: a missing reason or one without a letter or digit, a comment that is no longer needed, any other form for these rules
(such as `eslint-disable` or a block comment), and a disable comment that names no rule.
Comments about other rules are left alone. A file with an exception must not contain U+2028, U+2029 or
a carriage return without a line feed, because they shift the line numbers. `kigu-check-comments` accepts both forms.

While there are type or project errors, or a part of the check could not run, the check does not say
that an exception is no longer needed, because the finding that it covers can be hidden.

### What it does not find

- **Values that are used in some way.** A result that is stored and never read, or that stays inside an
  array or object: `await Promise.all([saveAsync()])`. A result that is only checked for success, without
  code for the failure. `saveAsync().then(() => {}, () => {})`, `save() as unknown` and `save() && log()`.
- **Promises in unusual places.** In the header of a `for` loop, and before a comma when the
  value is used: `const next = (load(), 1)`.
- **Callbacks that do not go straight to a call or an attribute.** One in an object that is stored first
  or spread into JSX, an array, a parameter default, a class property and a returned callback:
  `onX: () => void = () => save()`. A callback that is assigned later, such as `target.onDone = save`:
  only `on…` properties of the platform's own types are checked, such as `window.onload`.
  A cast hides a promise too: `on(load as () => void)`.
- **Callbacks whose result the callee ignores.** `items.map(() => save())` as a statement. A callback passed
  to a timer under another name, such as `const later = setTimeout`, and sometimes `addEventListener`.
  An `async` callback of a timer when only browser types are present.
- **Unchecked input on a longer way.** A value that goes through a field, another function or a second variable before
  it is cast: `const copy = value; copy as State`. A field of a decoded token:
  `const { payload } = decodeSignedToken(text)` is accepted, and a cast of `payload` after it is not found. A source that is passed on without a call,
  such as `lines.map(JSON.parse)`, a function or a spread object inside `satisfies`, an object or array around the input
  when its assignment is used as a value, `return (this.#state = { value: JSON.parse(text) })`, and a guard that claims
  more than it tests.
- **Hidden type errors.** `// @ts-ignore`, `// @ts-nocheck`, and a broken import inside the declaration
  file of a dependency: what they hide has no type, so the other rules find nothing.

Some cases are reported although they are right. The first is a callback that only stores its result, such as
`() => (ref.current = save())`, when it is imported or a class member. The check follows names only inside
the file. Pass an inline function, or write an exception. The second is input that reaches `unknown` through a
generic function, because the call itself gives `any`:
`const values: Array<unknown> = lines.map((line) => JSON.parse(line))`. Write the return type: `(line): unknown =>`.
The third is a cast of a variable that holds parsed input at another time. The check does not look at the order of
assignments, so a cast before the parse, or after the variable got a checked value, is reported. Use a second variable.
The fourth is `let payload` without a type that gets its value from a pattern, `({ payload } = decodeSignedToken(text))`.
Write `let payload: unknown`.

## Skills check

`kigu-check-skills` validates a repo's Claude Code plugin under `plugins/<name>/skills`.
Run it from the repo root, in a pre-commit hook and in CI.

Always checked: every skill has a `SKILL.md` with frontmatter; `name` matches the
directory and is bare (the plugin supplies the namespace, so `name: sozai:dataflow`
would resolve as `/sozai:sozai:dataflow`); `description` is present; `` `reference/*.md` ``
pointers resolve; `<own>:<skill>` references name a real skill; scoped package names
exist under `packages/`; and cross-repo skill references are limited to an allowlist.
Skill references inside fenced code blocks are exempt — they illustrate a shape rather
than point at anything.

Opt in per repo: `cap` (maximum lines per `.md` file) and `forbidCodeBlocks` (keep
`SKILL.md` a thin routing layer, with code in `reference/`).

State the policy once in `skills-check.json` at the repo root:

```json
{
  "cap": 120,
  "forbidCodeBlocks": true,
  "allow": ["kigu"]
}
```

Flags override the file — `kigu-check-skills --help` lists them.

## Comment ratchet

`kigu-check-comments` counts and removes code comments while preserving tool directives and literal contents.
It discovers tracked and untracked source files through Git and honours ignored files.

For first adoption, run `kigu-check-comments baseline --init`, then commit `comments-baseline.json`.
Run `kigu-check-comments check` in CI to reject increases in each file.
After removing comments, run `baseline` again to lower allowances.
Only `baseline --init` can reset allowances upwards.

Use `count [paths...] --json` for a report and `strip [paths...] --dry-run` to preview removals.
Use `kigu-check-comments list [paths...] [--root dir] [--json]` to inspect every non-allowlisted comment.
Paths narrow discovery to files or directories relative to the root.
Text output uses `file:line:endLine: text`, with verbatim comment text including delimiters and whitespace.
Line numbers are 1-based and inclusive.
JSON output has this shape:

```json
{
  "comments": [
    { "file": "src/example.ts", "line": 2, "endLine": 2, "text": "// existing comment" }
  ]
}
```

`list` leaves files unchanged and excludes allowlisted directives, just like `count` and `strip`.
Run `strip [paths...]` to rewrite source files.
Every command accepts `--root <dir>`, which defaults to the current directory.
Optional `ignore` globs in the baseline customise discovery.
Never add per-repo `allow` entries. Fix missed directives in the tool with a test.

The tool automatically keeps these comments:

- Tool directives, including `@vitest-environment` and `@jest-environment` pragmas.
- Bare `/** @internal */`, which drives tsc `stripInternal` and TypeDoc `excludeInternal`.
  Strip rewrites `@internal` with prose to the bare tag.
- Rust `// SAFETY:` comments and their continuation lines.
- Whole Rust doc blocks containing `# Safety`, `# Panics`, `# Errors`, or a triple-backtick doctest.
- Whole embedded-language tags: `/* GraphQL */`, `/* graphql */`, `/* gql */`, `/* sql */`, `/* SQL */`, `/* html */`, `/* css */`.

A comment merely mentioning GraphQL in prose is still removed.
Generated files are skipped. Check that the diff never touches generated files.

After stripping, run `biome check --write <paths>`.
An import used only by a deleted `{@link X}` becomes unused and needs removing.
Biome's `noUnusedImports` fix requires `--unsafe`.
Empty `catch { // ignore }` bodies collapse to `catch {}`, which is fine.
Run typecheck and targeted tests per changed package. For Rust, run `cargo check --tests` for touched crates.
Separate strip-caused failures from pre-existing failures in unchanged files or missing declarations.

For repos with open work, use ledger-only mode: categorise comments and write the backlog without stripping.
Adopt the ratchet with `baseline --init` to freeze counts at today's level, then strip later.
Backlog line numbers refer to the pre-cleanup commit. State that commit in the backlog file.
Split big repos by package so each agent's scope fits. Use one agent per scope, without nested agents.

Wire the ratchet through a `check:comments` script running `kigu-check-comments check`.
Enable `comments-check: true` on the Kigu reusable build-test workflow, or add a step to an existing CI job.
Never create a new workflow file for this check.
Consumers need a published `@kigu/dev` version that ships the `kigu-check-comments` bin.

## Error codes

Create `error-codes.json` at the repo root with the repo namespace and a sorted list of public reasons.

```json
{ "namespace": "EK", "public": ["ACCESS_DENIED"] }
```

Declare reasons in `error-registry.ts` with literal arguments.

```ts
export const E = defineErrors('EK', {
  ACCESS_DENIED: { category: 'denied', public: true },
  FAILED: 'internal',
})
```

Run `kigu-check-error-codes check [--root dir]` to check tracked source files.
The command scans TypeScript and TSX under `packages/*/src` and `apps/*/src`, and Rust under `crates/*/src`.
It rejects duplicate reasons, namespace mismatches and changes to the public list.
The optional `extraSources` array adds globs such as `studio/src/**/*.ts` and `packages/native-core/rust/**/*.rs`.
The guard checks whole codes in strings, templates and regular expressions, plus exact identifiers in TypeScript.
Only `defineErrors` arguments in `error-registry.ts` and Rust literals in `error_registry.rs` may contain codes.

The guard rejects `as const` and `satisfies` on registry arguments and rejects renamed imports.
It cannot follow aliases of `defineErrors`, reconstruct codes from concatenation or `split`, or detect namespace-only checks.

After an intentional visibility change, run `kigu-check-error-codes update [--root dir]`.
Review the sorted list before committing because peers can see public reasons.
Enable `error-codes-check: true` in the reusable build-test workflow to run the check in CI.
