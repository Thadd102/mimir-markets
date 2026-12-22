/**
 * Pins the contract of `scripts/ci/check-import-resolution.mjs`.
 *
 * The gate exists so a missing module is the first thing CI says, not one
 * TS2307 buried in a typecheck log. What has to stay true for that to be
 * useful:
 *   - it only judges specifiers the repository owns (`./`, `../`, `@/`),
 *     because a bare package name is the typechecker's question;
 *   - it follows the resolution rules that hide real files — `.js` rewritten
 *     onto `.ts`, directory `index.*`, extensionless specifiers;
 *   - it does not report imports that are commented out;
 *   - it fails on a missing module, and stays quiet on a fixture where every
 *     import resolves;
 *   - pre-existing debt recorded in the baseline cannot hide a NEW unresolved
 *     import, and `--strict` still fails on all of it.
 *
 * The fixtures are excluded from the root `tsconfig.json` on purpose: they
 * contain imports with no target file, which is exactly what the checker is
 * meant to report (and what a typecheck must not fail on).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  baselineKey,
  classifyAgainstBaseline,
  defaultBaselinePath,
  extractSpecifiers,
  findUnresolvedImports,
  globToRegExp,
  isOwnedSpecifier,
  loadProjectConfig,
  readBaseline,
  resolveSpecifier,
  serializeBaseline,
} from "../../scripts/ci/check-import-resolution.mjs";

const ROOT = process.cwd();
const SCRIPT = path.join(ROOT, "scripts/ci/check-import-resolution.mjs");
const FIXTURES = path.join(ROOT, "tests/fixtures/import-resolution");
const VALID_TSCONFIG = path.join(FIXTURES, "valid/tsconfig.json");
const MISSING_TSCONFIG = path.join(FIXTURES, "missing/tsconfig.json");
const BASELINE = path.join(ROOT, "scripts/ci/import-resolution-baseline.json");

function runCli(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });
}

// ── Specifier extraction ─────────────────────────────────────────────────────

test("extracts static, type-only, side-effect, dynamic and require specifiers", () => {
  const source = [
    'import { a } from "./a";',
    'import type { B } from "@/types/b";',
    'import "./side-effect";',
    'export { c } from "../c";',
    'export * from "./d";',
    'const lazy = () => import("./lazy");',
    'const legacy = require("./legacy");',
    "",
  ].join("\n");

  assert.deepEqual(
    extractSpecifiers(source).map((entry) => entry.specifier),
    ["./a", "@/types/b", "./side-effect", "../c", "./d", "./lazy", "./legacy"],
  );
});

test("ignores an import-shaped string, a template literal and a regex with quotes", () => {
  const source = [
    '// `const a = "/"` inside a comment must not shift the lexer',
    "/* const re = /['\"]/; */",
    'const described = \'import { gone } from "./described-only";\';',
    "const template = `sum ${1 + 2} and ${`nested ${3}`}`;",
    "const pattern = /[\"']/g;",
    'import { found } from "./found";',
    "",
  ].join("\n");

  assert.deepEqual(extractSpecifiers(source).map((entry) => entry.specifier), ["./found"]);
});

test("ignores commented-out imports and keeps the reported line numbers", () => {
  const source = [
    "// import { gone } from \"./commented-line\";",
    "/* import { alsoGone } from \"@/commented-block\"; */",
    "// the string \"./not-a-comment-break\" below is still code",
    'import { real } from "./real";',
    "",
  ].join("\n");

  const specifiers = extractSpecifiers(source);
  assert.deepEqual(specifiers.map((entry) => entry.specifier), ["./real"]);
  assert.equal(specifiers[0].line, 4);
});

// ── Ownership boundary ───────────────────────────────────────────────────────

test("judges relative and alias specifiers, and leaves bare packages alone", () => {
  const config = loadProjectConfig(VALID_TSCONFIG);
  for (const owned of ["./x", "../x", "@/lib/x", ".", ".."]) {
    assert.equal(isOwnedSpecifier(owned, config), true, `${owned} must be owned`);
  }
  for (const bare of ["next", "node:fs", "@stellar/stellar-sdk", "some-installed-package"]) {
    assert.equal(isOwnedSpecifier(bare, config), false, `${bare} must not be owned`);
  }
});

// ── Resolution rules ─────────────────────────────────────────────────────────

test("resolves ESM .js specifiers onto their TypeScript source", () => {
  const config = loadProjectConfig(VALID_TSCONFIG);
  const fromFile = path.join(FIXTURES, "valid/app.ts");
  const result = resolveSpecifier("./lib/rewritten.js", fromFile, config);
  assert.equal(result.resolved, path.join(FIXTURES, "valid/lib/rewritten.ts"));
});

test("resolves a directory through its index file", () => {
  const config = loadProjectConfig(VALID_TSCONFIG);
  const fromFile = path.join(FIXTURES, "valid/app.ts");
  assert.equal(
    resolveSpecifier("./components/nested", fromFile, config).resolved,
    path.join(FIXTURES, "valid/components/nested/index.ts"),
  );
});

test("does not treat a directory without an index file as a module", () => {
  const config = loadProjectConfig(MISSING_TSCONFIG);
  const fromFile = path.join(FIXTURES, "missing/app.ts");
  assert.equal(resolveSpecifier("./empty-dir", fromFile, config).resolved, null);
});

test("include globs match nested files and exclude globs match their subtree", () => {
  assert.equal(globToRegExp("**/*.ts").test("lib/a.ts"), true);
  assert.equal(globToRegExp("**/*.ts").test("a.ts"), true);
  assert.equal(globToRegExp("**/*.ts").test("lib/a.tsx"), false);
  assert.equal(globToRegExp("deploy").test("deploy/scripts/deploy.ts"), true);
  assert.equal(globToRegExp("deploy").test("lib/deploy.ts"), false);
});

// ── Fixture coverage: the positive case and the failure case ─────────────────

test("the baseline is looked up next to the project being checked", () => {
  const repository = loadProjectConfig(path.join(ROOT, "tsconfig.json"));
  assert.equal(defaultBaselinePath(repository), BASELINE);

  const fixture = loadProjectConfig(MISSING_TSCONFIG);
  assert.equal(
    defaultBaselinePath(fixture),
    path.join(FIXTURES, "missing/scripts/ci/import-resolution-baseline.json"),
    "a fixture must not inherit the repository's recorded debt",
  );
});

test("a fixture where every import resolves reports nothing", () => {
  const config = loadProjectConfig(VALID_TSCONFIG);
  const report = findUnresolvedImports({ config });
  assert.deepEqual(report.unresolved, []);
  assert.ok(report.checkedFiles > 0, "the fixture must actually be walked");
  assert.equal(report.checkedSpecifiers, report.resolvedSpecifiers);
  assert.ok(
    report.checkedSpecifiers >= 9,
    `expected the fixture's owned imports to be checked, got ${report.checkedSpecifiers}`,
  );
});

test("a fixture with a missing module reports every unresolved import and nothing else", () => {
  const config = loadProjectConfig(MISSING_TSCONFIG);
  const report = findUnresolvedImports({ config });
  assert.deepEqual(
    report.unresolved.map((entry) => [entry.file, entry.line, entry.specifier]),
    [
      ["app.ts", 4, "./renamed-away"],
      ["app.ts", 5, "@/lib/gone"],
      ["app.ts", 6, "./empty-dir"],
    ],
  );
  // The commented-out import in the same file, the resolving one, and the
  // directory that only holds non-source files must not be reported.
  assert.equal(report.unresolved.some((entry) => entry.specifier === "./also-missing"), false);
  assert.equal(report.unresolved.some((entry) => entry.specifier === "./lib/present"), false);
});

// ── CLI behaviour ────────────────────────────────────────────────────────────

test("CLI exits 0 on the resolving fixture", () => {
  const result = runCli(["--tsconfig", VALID_TSCONFIG]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^✓ \d+\/\d+ relative and alias imports resolve across \d+ files$/m);
});

test("CLI exits 1 and names the specifier and location on the missing-module fixture", () => {
  const result = runCli(["--tsconfig", MISSING_TSCONFIG]);
  assert.equal(result.status, 1);
  for (const specifier of ["./renamed-away", "@/lib/gone", "./empty-dir"]) {
    assert.match(result.stderr, new RegExp("app\\.ts:\\d+  " + specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(result.stderr, /3 unresolved imports/);
});

test("CLI --json emits a machine-readable report with the same verdict", () => {
  const failing = runCli(["--tsconfig", MISSING_TSCONFIG, "--json"]);
  assert.equal(failing.status, 1);
  const report = JSON.parse(failing.stdout);
  assert.equal(report.unresolved.length, 3);
  assert.deepEqual(Object.keys(report.unresolved[0]).sort(), ["expected", "file", "line", "specifier"]);

  const passing = runCli(["--tsconfig", VALID_TSCONFIG, "--json"]);
  assert.equal(passing.status, 0);
  assert.deepEqual(JSON.parse(passing.stdout).unresolved, []);
});

test("CLI rejects an unknown option instead of guessing", () => {
  const result = runCli(["--nope"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown option: --nope/);
});

// ── Baseline behaviour: known debt cannot mask a new break ───────────────────

test("baseline classifies known debt, new failures and stale entries", () => {
  const entries = [
    { file: "app.ts", line: 4, specifier: "./renamed-away" },
    { file: "app.ts", line: 5, specifier: "@/lib/gone" },
    { file: "app.ts", line: 6, specifier: "./empty-dir" },
  ];
  const baseline = new Map([
    [baselineKey(entries[0]), entries[0]],
    [baselineKey(entries[1]), entries[1]],
    // No longer broken in the tree: recorded, therefore stale, therefore prunable.
    [baselineKey({ file: "app.ts", specifier: "./fixed-since" }), { file: "app.ts", line: 0, specifier: "./fixed-since" }],
  ]);

  const { newFailures, known, stale } = classifyAgainstBaseline(entries, baseline);
  assert.deepEqual(newFailures.map((entry) => entry.specifier), ["./empty-dir"]);
  assert.deepEqual(known.map((entry) => entry.specifier), ["./renamed-away", "@/lib/gone"]);
  assert.deepEqual(stale, ["app.ts::./fixed-since"]);
});

test("CLI fails only on the import the baseline does not account for", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "mimir-import-baseline-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const baselinePath = path.join(directory, "baseline.json");

  writeFileSync(
    baselinePath,
    serializeBaseline([
      { file: "app.ts", specifier: "./renamed-away" },
      { file: "app.ts", specifier: "@/lib/gone" },
    ]),
  );
  const partial = runCli(["--tsconfig", MISSING_TSCONFIG, "--baseline", baselinePath]);
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /1 unresolved import:/);
  assert.match(partial.stderr, /\.\/empty-dir/);
  assert.doesNotMatch(partial.stderr, /✗ app\.ts:\d+  \.\/renamed-away/);

  const absent = runCli([
    "--tsconfig",
    MISSING_TSCONFIG,
    "--baseline",
    path.join(directory, "absent.json"),
  ]);
  assert.equal(absent.status, 1, "an absent baseline allows nothing");
  assert.match(absent.stderr, /no baseline at/);

  writeFileSync(
    path.join(directory, "complete.json"),
    serializeBaseline([
      { file: "app.ts", specifier: "./renamed-away" },
      { file: "app.ts", specifier: "@/lib/gone" },
      { file: "app.ts", specifier: "./empty-dir" },
    ]),
  );
  const allowed = runCli(["--tsconfig", MISSING_TSCONFIG, "--baseline", path.join(directory, "complete.json")]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /3 known-unresolved recorded in the baseline/);

  const strict = runCli(["--tsconfig", MISSING_TSCONFIG, "--baseline", path.join(directory, "complete.json"), "--strict"]);
  assert.equal(strict.status, 1, "--strict must ignore the baseline");
});

test("--update-baseline records the current tree and prunes stale entries", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "mimir-import-update-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const baselinePath = path.join(directory, "baseline.json");
  writeFileSync(baselinePath, serializeBaseline([{ file: "app.ts", specifier: "./long-gone" }]));

  const updated = runCli(["--tsconfig", MISSING_TSCONFIG, "--baseline", baselinePath, "--update-baseline"]);
  assert.equal(updated.status, 0, updated.stderr);

  const written = readBaseline(baselinePath);
  assert.deepEqual(
    [...written.entries.values()].map((entry) => entry.specifier).sort(),
    ["./empty-dir", "./renamed-away", "@/lib/gone"].sort(),
  );
  assert.equal(runCli(["--tsconfig", MISSING_TSCONFIG, "--baseline", baselinePath]).status, 0);
});

// ── Repository guard ─────────────────────────────────────────────────────────

test("the repository's own tsconfig has no unresolved import outside the baseline", () => {
  const config = loadProjectConfig(path.join(ROOT, "tsconfig.json"));
  const observed = findUnresolvedImports({ config }).unresolved;
  const baseline = readBaseline(BASELINE);
  assert.equal(baseline.exists, true, "the reviewed baseline must be committed");

  const { newFailures } = classifyAgainstBaseline(observed, baseline.entries);
  assert.deepEqual(
    newFailures.map((entry) => `${entry.file} ${entry.specifier}`),
    [],
    "a new unresolved import must be added to the fix, not to the baseline",
  );
});

test("the committed baseline is exactly what the tree reports", () => {
  const config = loadProjectConfig(path.join(ROOT, "tsconfig.json"));
  const observed = findUnresolvedImports({ config }).unresolved;
  assert.equal(
    readFileSync(BASELINE, "utf8"),
    serializeBaseline(observed),
    "regenerate with: npm run check:imports -- --update-baseline",
  );
});

test("npm run check:imports passes on this commit", () => {
  const result = runCli([]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^✓ \d+\/\d+ relative and alias imports resolve/);
});
