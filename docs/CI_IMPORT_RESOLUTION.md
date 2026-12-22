# Import resolution gate

`npm run check:imports` fails when a relative (`./`, `../`) or alias (`@/`)
import names a file that does not exist. `tsc --noEmit` reports the same
problem as a TS2307, but only after typechecking the whole tree and only as one
line in a long log. This gate reads the files, resolves their specifiers, and
exits in seconds, naming the file, the line and the specifier:

```
check-import-resolution: 1 unresolved import

✗ app/[locale]/explorer/ExploreClient.tsx:12  @/lib/explorer/cursor
    tried: lib/explorer/cursor.ts, lib/explorer/cursor.tsx, lib/explorer/cursor/index.ts
```

It runs in `.github/workflows/ci.yml` (`npm run check:imports`) immediately
before `npm run typecheck`, in both the tiered suites job and the browser job,
so the first failure a pull request reports is the readable one.

## What it judges

- `./` and `../` specifiers, and anything mapped by `compilerOptions.paths`
  (this repository maps `@/*` to `./*`).
- Static imports, type-only imports, side-effect imports, `export ... from`,
  dynamic `import("...")` and `require("...")`.
- Bare package specifiers (`next`, `@stellar/stellar-sdk`, `node:fs`) are not
  resolved. `node_modules` layout is npm's business, not this gate's.

Resolution follows the TypeScript rules that matter here: the specifier as
written, then the same path with each of `compilerOptions`' source extensions,
then a directory through its `index` file. An ESM-style `.js` specifier resolves
onto its `.ts`/`.tsx` source, which is what `moduleResolution: bundler` does.

The scan respects `include` and `exclude` in the tsconfig it is pointed at.
Comments, string literals and template literals are lexed, not regex-matched:
a file that merely documents `import { a } from "./a"` in a string is not
reported.

## The baseline

The repository already carries unresolved imports from before this gate
existed. `scripts/ci/import-resolution-baseline.json` records them by file and
specifier, so the gate is green on the commit that introduces it and fails on
anything new. Entries are keyed by `file::specifier`, not by line: moving an
import around a file does not rewrite the baseline.

The baseline belongs to the project being checked. With the repository
tsconfig that is `scripts/ci/import-resolution-baseline.json`; with
`--tsconfig tests/fixtures/import-resolution/missing/tsconfig.json` it is
looked up under that fixture, which has none, so fixtures never inherit the
repository's debt.

- Fixing a baseline entry is always welcome: the gate reports entries that no
  longer fail as stale, so `--update-baseline` prunes them and the file shrinks.
- Adding to the baseline is a deliberate act: `npm run check:imports --
  --update-baseline`. Review the diff. A new entry means a module that does not
  exist, not a module that is untested.
- A missing baseline allows nothing: every unresolved import is then a failure.
  A malformed baseline exits 2 with the parse error rather than passing.

## Options

```
--tsconfig <path>   tsconfig to read (default: ./tsconfig.json)
--baseline <path>   known-unresolved baseline (default: <project root>/scripts/ci/import-resolution-baseline.json)
--strict            fail on every unresolved import, baseline included
--update-baseline   rewrite the baseline from the current tree, then exit 0
--json              print a machine-readable report
```

`--strict` is the way to answer "is the tree clean yet". It reports all
unresolved imports, including the recorded ones, and exits 1 for any of them.

Exit codes: `0` clean (or only known entries), `1` new unresolved imports,
`2` the check could not run (unreadable tsconfig or malformed baseline).

## Fixtures and tests

`tests/fixtures/import-resolution/` holds two synthetic projects:

- `valid/`: static, type-only, side-effect, dynamic, `require`, nested,
  extensionless, directory-index, `.js`-onto-`.ts` and alias imports that all
  resolve, plus an import-shaped string that must be ignored.
- `missing/`: a renamed module, an unknown alias and a directory with no index
  file, which must all be reported and nothing else.

Both are excluded from the root `tsconfig.json` because they intentionally
contain broken imports. `tests/node/import-resolution.test.ts` pins the
behaviour, the fixture verdicts, the baseline semantics and the CLI:

```sh
node --import tsx --test tests/node/import-resolution.test.ts
```

## What the gate does not claim

It does not typecheck, lint, or check that an import is used. It answers one
question: does every relative and alias import in this tree point at a file
that exists. The typecheck, the contract checks and the full Node suite remain
their own gates and remain enabled.
