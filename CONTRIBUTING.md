# Contributing

Contributor quick start for this repository. This guide covers the common iteration loop: installing dependencies, running a single test file, and checking types before opening a PR.

## Prerequisites

This repo pins its toolchains so that local and CI environments match.

- **Node.js 22+** — use the version in [`.nvmrc`](.nvmrc). If you use [nvm](https://github.com/nvm-sh/nvm), run `nvm use` in the repo root.
- **Rust** — use the toolchain in [`rust-toolchain.toml`](rust-toolchain.toml). If you use [rustup](https://rustup.rs/), `rustup show` should report the pinned version and `rustup toolchain install` will fetch it if needed.

## Install

From the repo root:

```bash
npm install
cargo fetch
```

The first command installs the JavaScript/TypeScript dependencies; the second warms the Rust crate cache so the contract tests run quickly on the next invocation.

## Running a single node test

The full suite is driven by `scripts/run-node-tests.mjs`, which executes tests under `tests/node/` and fails if any orphaned `*.test.ts(x)` files exist outside `tests/node/`. You don't need the full runner while iterating—to run one test file directly:

```bash
node --import tsx --test tests/node/<file>.test.ts
```

Replace `<file>` with the test file you are working on, for example:

```bash
node --import tsx --test tests/node/example.test.ts
```

To run a single named test within a file, pass Node's test name pattern flag:

```bash
node --import tsx --test --test-name-pattern="<pattern>" tests/node/<file>.test.ts
```

## Docs diagram IDs

Inline SVG IDs share the page's document scope. Give each docs diagram marker a
distinct ID and update its `markerEnd` references together. Run
`node --import tsx --test tests/node/docs-contents.test.ts` after editing docs
diagrams; this checks every literal ID for duplicates and verifies marker
references resolve within their own SVG.

## Running a single contract test

Contract tests are Rust tests in the `mimir-market` crate. To run one test by name:

```bash
cargo test -p mimir-market <name>
```

Replace `<name>` with the test function name (substring matches are supported), for example:

```bash
cargo test -p mimir-market my_test_name
```

To run all tests in the crate:

```bash
cargo test -p mimir-market
```

## Typecheck

Before opening a PR, run the TypeScript typechecker:

```bash
npm run typecheck
```

## Before packaging

`npm pack` runs `npm run prepack` to check tracked files and directories in the
Git index for:

- **Case-only collisions**: for example, tracking both `Docs/a.md` and
  `docs/b.md` reports `Case-only tracked path collision: "Docs" / "docs"`.
- **Root-level scratch files**: ad-hoc scripts and stray notes at the repository
  root (such as `search*.js`, `scratch*.ts`, `tmp*`, `temp*`, `debug*`,
  `branch_structure.*`, or `*.py` / `*.tmp` / `*.bak` / `*.orig` / `*.swp` /
  `*.log`) report `Disallowed root-level scratch file: "<file>"`.

Rename or remove the conflicting paths in Git (or move reusable scripts into
`scripts/` and notes into `docs/`) and rerun the check.

## Verified package script contract

All contributor, CI, and release scripts in `package.json` are pinned against real targets on disk by [`lib/ops/package-script-contract.ts`](lib/ops/package-script-contract.ts) and verified offline by:

```bash
npm run verify:package-scripts
```

Common verified commands:

```bash
npm run dev                  # Local Next.js dev server
npm run build                # Production Next.js build
npm run check:terms          # Forbidden-terms guardrail (alias: npm run lint)
npm run check:toolchains     # Rust toolchain / MSRV / CI matrix parity
npm run check:schema-snapshot # Postgres schema snapshot gate (-- --write to update)
npm run verify:migration-rehearsal # Migration up/down rehearsal from a synthetic read-index snapshot
npm run check:locales:strict # Locale completeness check (non-strict: npm run check:locales)
npm run check:driver-parity  # CI path-scope parity check
npm run check:contract-modules # Contract test module declaration & local module::fn( check
npm run check:imports        # Unresolved ./ and @/ imports (see docs/CI_IMPORT_RESOLUTION.md)
npm run check:openapi        # Agent OpenAPI contract check (-- --write to regenerate)
npm run verify:cache-backup -- tests/fixtures/cache-backup/valid.json
npm run verify:release-readiness # Release checklist (-- --manifest <file> for revision-bound evidence)
npm run report:support-bundle # Offline artifact and schema support bundle
npm run report:rollback-readiness # Offline rollback readiness report (artifacts, schema assumptions, blockers)
npm run test:node            # Full Node test suite (alias: npm run test:smoke)
npm run test:coverage        # Money-moving module coverage thresholds via c8
npm run smoke:browser        # Secret-free Playwright browser smoke
npm run test:contracts       # Soroban Rust contract test suite
```

`npm run check:imports` runs before `typecheck` in CI: a `./` or `@/` import
with no target file fails there first, with the file and line. Pre-existing
unresolved imports are recorded in `scripts/ci/import-resolution-baseline.json`;
see [docs/CI_IMPORT_RESOLUTION.md](docs/CI_IMPORT_RESOLUTION.md) before adding
an entry.

Single-command scripts forward trailing arguments via `npm run <script> -- <args...>` (for example `npm run check:openapi -- --write`, `npm run verify:cache-backup -- tests/fixtures/cache-backup/valid.json`, or `npm run test:node -- --no-cache`).

## Wave PR conventions

- Base your branch on the latest `main`.
- Keep the change focused on the issue being fixed; avoid unrelated refactors.
- Link the PR to the issue with `Closes #<issue>`.
- List the commands you ran and verified in the PR description.

## Environment doctor

Before running the web app or any worker locally, check `.env.local` with the
environment doctor (`lib/env-doctor.ts`, CLI in `scripts/doctor.ts`). It
validates Stellar address/seed/contract-id shapes, network passphrase pairs and
shared-secret strength, and reports problems by variable name without ever
printing a value:

```bash
npx tsx scripts/doctor.ts
```

See `docs/STELLAR_NETWORK.md` for the checked variables and exit behaviour.
