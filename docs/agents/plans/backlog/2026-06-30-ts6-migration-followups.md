# TS 6 Migration Follow-ups

> **Relocated from enkaku** (0.18 stack split, 2026-06-30). Toolchain (catalog, tsconfig, swc, biome) is now owned by `@kigu/dev`. Downstream sub-items touch sibling repos: the `esnext.disposable`/es2025 lib override affects `@sozai/*` packages (async/execution/etc.).

## Move Disposable types to es2025 lib

`esnext.disposable` is used for `Disposable`/`AsyncDisposable` in `async`, `flow`, `execution`, `generator`. When a future TS version includes these in `es2025` or `es2026`, remove the `esnext.disposable` overrides.

## @electron-forge/plugin-vite Vite 8 deprecation warning

`@electron-forge/plugin-vite` v7.11.1 uses `inlineDynamicImports: true` in its internal preload config, which is deprecated in Vite 8/Rolldown (should be `codeSplitting: false`). This produces a warning at build time. Only alpha versions of v8 exist (`8.0.0-alpha.6`). Wait for a stable release and bump in the pnpm catalog.
