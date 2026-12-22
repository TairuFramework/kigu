# @kigu/dev

One devDependency that brings the whole toolchain (Biome, SWC, TypeScript,
Turbo, Vitest, tsx, del-cli) and the shared configs in one package, so the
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
