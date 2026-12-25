---
name: cleanup-comments
description: Use when removing code comments or paying down comments-baseline.json in any stack repo.
---

# Cleanup Comments

The stack bans code comments. Comments become tautologies, go stale, or excuse hacks that then spread.
Tool directives remain because tools consume them.

## Categories and actions

| Category | Definition and example | Action |
|----------|------------------------|--------|
| Tautology | Restates visible code. `// Increment count` above `count++`. | Delete. |
| Stale | Describes behaviour the code no longer has. `// Returns null` above a function that throws. | Delete. |
| Excuse | Justifies a hack instead of fixing it. `// Retry twice because initialisation races`. | Delete and add one backlog bullet per hack. |
| Decision Record | Explains a non-obvious design constraint. `// Sort keys before hashing to keep IDs stable`. | Delete and assess the decision below. |

For Decision Records, surface contradictions with current architecture or conventions to the user.
For rare decisions whose loss would cause a bug, propose a documentation home to the user.
Examples include `docs/agents/architecture.md` for invariants and `docs/reference/<topic>.md` for domain constraints.
Do not preserve decisions as code comments.

## Procedure

1. Read the repo's `AGENTS.md`, architecture, and conventions.
2. Identify packages and the commands for formatting, typechecking, and targeted tests.
3. From the repo root, run `kigu-check-comments list <package-path> --json` for each package.
   Without a package layout, run `kigu-check-comments list --json` for the repo.
   From another working directory, supply `--root <repo>`.
4. Read every comment in context before classifying it.
5. Write a ledger to `docs/agents/plans/backlog/YYYY-MM-DD-comment-ledger.json` before stripping.
   Use this JSON shape, with counts covering every classified comment:

```json
{
  "counts": { "Tautology": 0, "Stale": 0, "Excuse": 0, "Decision Record": 0 },
  "excuses": [{ "file": "src/example.ts", "line": 12, "problem": "Initialisation races", "fix": "Await readiness" }],
  "decisionsAgainstArchitecture": [{ "file": "src/example.ts", "line": 20, "decision": "Mutable IDs", "conflict": "IDs are immutable" }],
  "decisionsWorthKeepingAsDocs": [{ "file": "src/example.ts", "line": 30, "decision": "Canonical key order", "bugRisk": "Unstable IDs", "docHome": "docs/agents/architecture.md" }]
}
```

6. Write excuses to `docs/agents/plans/backlog/YYYY-MM-DD-comment-excuses.md`.
   Write one bullet per hack: `path:line -- problem -- proposed fix`.
   State the pre-cleanup commit in the backlog file, since line numbers refer to that commit.
   When no excuses exist, record that explicitly without inventing backlog items.
7. Surface architectural contradictions and proposed documentation homes to the user.
8. Run `kigu-check-comments strip <paths>` for the reviewed scope.
9. Run `biome check --write <paths>` to lint and format changed source.
   Remove imports used only by deleted `{@link X}` references. Biome `noUnusedImports` requires an unsafe fix.
10. Run the repo's typecheck before tests.
11. Run targeted tests for changed packages.
    For Rust, run `cargo check --tests` for touched crates.
    Separate strip-caused failures from pre-existing failures in unchanged files or missing declarations.
12. Run `kigu-check-comments baseline` to tighten the ratchet.
13. Run `kigu-check-comments check` and review the diff against the ledger. Check that no generated files changed.
14. Commit separately per repo when the user's instructions permit commits.

## Ratchet and adoption

`comments-baseline.json` lives at the repo root and records per-file comment counts.
`kigu-check-comments check` fails when a file gains comments beyond its allowance, including new files.
`kigu-check-comments baseline` only lowers existing allowances and refuses increases.
For first adoption, run `kigu-check-comments baseline --init` and commit the baseline.
Do not use `--init` to hide regressions.
Add a `check:comments` script running `kigu-check-comments check`.
In the Kigu reusable build-test workflow, enable the CI input `comments-check: true`.
Alternatively, add a step to an existing CI job. Never create a new workflow file.
Consumers need a published `@kigu/dev` version that ships the `kigu-check-comments` bin.
Baseline `ignore` globs customise discovery.
Never add per-repo `allow` entries. Fix missed directives in the tool with a test.

For repos with open work, use ledger-only mode: categorise comments and write the backlog without stripping.
Adopt the ratchet with `baseline --init` to freeze counts at today's level. Strip later.

## Allowlisted directives

The tool keeps these directives and executable documentation:

- Biome ignore variants, TypeScript `@ts-*`, triple-slash reference and AMD module directives.
- Pure and no-side-effects annotations, JSX pragmas, Istanbul/c8/v8 coverage ignores.
- Vite ignores, webpack annotations, ESLint and oxlint disables, Prettier ignores.
- `// kigu-allow ignored-result: <reason>`, an exception of `kigu-check-code`.
- Vitest/Jest environment pragmas (`@vitest-environment`, `@jest-environment`).
- Bare `/** @internal */`, which drives tsc `stripInternal` and TypeDoc `excludeInternal`.
  Strip rewrites `@internal` plus prose to the bare tag.
- Whole embedded-language tag comments: `/* GraphQL */`, `/* graphql */`, `/* gql */`, `/* sql */`, `/* SQL */`, `/* html */`, `/* css */`.
- Licence and preserve annotations (`@license`, `@preserve`, `/*!`), plus shebangs.
- Rust `// SAFETY:` comments with continuation lines, plus `rustfmt::` directives.
- Rust doc blocks containing `# Safety`, `# Panics`, `# Errors`, or a triple-backtick doctest, kept whole.
- SwiftLint, Swift format ignores, and Kotlin lint disables.

## Large repos

Split big repos by package so each agent's scope fits.
Use one agent per scope. Do not use nested agents.
Give each agent exclusive paths and require a ledger for its package.
Merge ledgers and deduplicate backlog items before tightening the repo baseline.
Run typecheck before tests to catch structural failures early.

## Pitfalls

- Generated files are skipped, including `.gen.*`, `__generated__/`, and built declarations under `lib/` or `dist/`.
- WARNING: stripping JSDoc changes published `.d.ts` documentation. Review the declaration impact before committing.
- Rust doctests are kept because removing executable documentation would remove tests.
- Stripping collapses blank lines. Run Biome formatting afterwards through `biome check --write`.
- Empty `catch { // ignore }` bodies become `catch {}`, which is fine.
- GraphQL mentioned in prose is removable. Only whole embedded-language tag comments are kept.
