import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkContractModules,
  DEFAULT_ALLOWLIST_PATH,
  DEFAULT_CONTRACTS_ROOT,
  loadAllowlist,
} from "../../scripts/ci/check-contract-modules.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/ci/check-contract-modules.mjs", import.meta.url));
const EMPTY_ALLOWLIST = { undeclaredTestModules: [], missingModuleFunctions: [] };

function withTempWorkspace(
  files: Record<string, string>,
  fn: (rootDir: string) => void,
): void {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "mimir-contract-mods-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(tmpDir, relPath);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, "utf8");
    }
    fn(tmpDir);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("check-contract-modules", () => {
  it("passes on a clean synthetic crate with declared tests and valid module calls", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": [
          "mod fees;",
          "mod storage;",
          "#[cfg(test)]",
          "mod test_fees;",
        ].join("\n"),
        "demo-crate/src/fees.rs": [
          "pub fn calc_fee(amount: i128) -> i128 { amount / 100 }",
          "pub use crate::storage::read_bps;",
        ].join("\n"),
        "demo-crate/src/storage.rs": "pub fn read_bps() -> u32 { 100 }\n",
        "demo-crate/src/test_fees.rs": [
          "#[test]",
          "fn checks_fee() {",
          "    let _ = crate::fees::calc_fee(1000);",
          "    let _ = fees::read_bps();",
          "    // fees::nonexistent_in_comment();",
          '    let _msg = "fees::nonexistent_in_string()";',
          "}",
        ].join("\n"),
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlist: { undeclaredTestModules: [], missingModuleFunctions: [] },
        });
        assert.equal(report.ok, true);
        assert.deepEqual(report.crates, ["demo-crate"]);
        assert.equal(report.findings.length, 0);
        assert.equal(report.checkedCalls, 2);
      },
    );
  });

  it("reports undeclared test_*.rs files including commented-out declarations", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": [
          "mod fees;",
          "// mod test_orphan;",
          "/* #[cfg(test)] mod test_block_comment; */",
        ].join("\n"),
        "demo-crate/src/fees.rs": "pub fn ok() {}\n",
        "demo-crate/src/test_orphan.rs": "#[test] fn a() {}\n",
        "demo-crate/src/test_block_comment.rs": "#[test] fn b() {}\n",
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlist: { undeclaredTestModules: [], missingModuleFunctions: [] },
        });
        assert.equal(report.ok, false);
        assert.equal(report.findings.length, 2);
        assert.deepEqual(
          report.findings.map((f) => ({ code: f.code, module: f.module })),
          [
            { code: "UNDECLARED_TEST_MODULE", module: "test_block_comment" },
            { code: "UNDECLARED_TEST_MODULE", module: "test_orphan" },
          ],
        );
      },
    );
  });

  it("reports module::fn( calls whose target module lacks that function", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod fees;\n#[cfg(test)]\nmod test_calls;\n",
        "demo-crate/src/fees.rs": "pub fn existing_fn() -> u32 { 1 }\n",
        "demo-crate/src/test_calls.rs": [
          "fn run() {",
          "    let _ = fees::existing_fn();",
          "    let _ = fees::missing_fn();",
          "    let _ = crate::fees::missing_generic::<u64>();",
          "}",
        ].join("\n"),
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlist: { undeclaredTestModules: [], missingModuleFunctions: [] },
        });
        assert.equal(report.ok, false);
        assert.equal(report.findings.length, 2);
        assert.equal(report.findings[0].code, "MISSING_MODULE_FUNCTION");
        assert.equal(report.findings[0].module, "fees");
        assert.equal(report.findings[0].function, "missing_fn");
        assert.equal(report.findings[0].line, 3);
        assert.equal(report.findings[1].function, "missing_generic");
        assert.equal(report.findings[1].line, 4);
      },
    );
  });

  it("honors allowlist entries for intentional exceptions and rejects entries without reason", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod fees;\n#[cfg(test)]\nmod test_calls;\n",
        "demo-crate/src/fees.rs": "pub fn ok() {}\n",
        "demo-crate/src/test_orphan.rs": "#[test] fn a() {}\n",
        "demo-crate/src/test_calls.rs": "fn run() { fees::macro_generated(); }\n",
        "allowlist.json": JSON.stringify({
          undeclaredTestModules: [
            {
              crate: "demo-crate",
              module: "test_orphan",
              reason: "Intentional fixture module",
            },
          ],
          missingModuleFunctions: [
            {
              crate: "demo-crate",
              file: "demo-crate/src/test_calls.rs",
              module: "fees",
              function: "macro_generated",
              reason: "Generated by macro",
            },
          ],
        }),
        "bad-allowlist.json": JSON.stringify({
          undeclaredTestModules: [{ crate: "demo-crate", module: "test_orphan", reason: "  " }],
        }),
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlistPath: path.join(root, "allowlist.json"),
        });
        assert.equal(report.ok, true);
        assert.equal(report.findings.length, 0);

        assert.throws(
          () => loadAllowlist(path.join(root, "bad-allowlist.json")),
          /requires crate, module, and non-empty reason/,
        );
      },
    );
  });

  it("does not report calls into a module with a glob re-export", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod util;\nmod helpers;\n#[cfg(test)]\nmod test_util;\n",
        "demo-crate/src/helpers.rs": "pub fn from_helpers() {}\n",
        "demo-crate/src/util.rs": "pub use crate::helpers::*;\n",
        "demo-crate/src/test_util.rs": "fn run() { util::from_helpers(); }\n",
      },
      (root) => {
        const report = checkContractModules({ contractsRoot: root, repoRoot: root, allowlist: EMPTY_ALLOWLIST });
        assert.deepEqual(report.findings, []);
      },
    );
  });

  it("ignores calls into external crates and modules that are not declared locally", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod fees;\n",
        "demo-crate/src/fees.rs": [
          "use soroban_sdk::{token, Env};",
          "pub fn pay(env: &Env) { let _ = token::Client::new(env, &x); let _ = core::cmp::max(1, 2); let _ = vec::from_elem(0, 1); }",
        ].join("\n"),
      },
      (root) => {
        const report = checkContractModules({ contractsRoot: root, repoRoot: root, allowlist: EMPTY_ALLOWLIST });
        assert.deepEqual(report.findings, []);
        assert.equal(report.checkedCalls, 0);
      },
    );
  });

  it("fails on allowlist entries that no longer match anything", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod fees;\n#[cfg(test)]\nmod test_fees;\n",
        "demo-crate/src/fees.rs": "pub fn ok() {}\n",
        "demo-crate/src/test_fees.rs": "fn run() { fees::ok(); }\n",
      },
      (root) => {
        const report = checkContractModules({
          contractsRoot: root,
          repoRoot: root,
          allowlist: {
            undeclaredTestModules: [{ crate: "demo-crate", module: "test_gone", reason: "was a WIP fixture" }],
            missingModuleFunctions: [
              { crate: "demo-crate", module: "fees", function: "ok", reason: "now defined, entry is stale" },
            ],
          },
        });
        assert.equal(report.ok, false);
        assert.deepEqual(
          report.findings.map((f) => [f.code, f.allowlist]),
          [
            ["STALE_ALLOWLIST_ENTRY", "undeclaredTestModules"],
            ["STALE_ALLOWLIST_ENTRY", "missingModuleFunctions"],
          ],
        );
      },
    );
  });

  it("CLI exits 1 with a findings report, then 0 once the module is declared", () => {
    withTempWorkspace(
      {
        "demo-crate/src/lib.rs": "mod fees;\n",
        "demo-crate/src/fees.rs": "pub fn ok() {}\n",
        "demo-crate/src/test_orphan.rs": "fn run() { fees::gone(); }\n",
        "allowlist.json": JSON.stringify(EMPTY_ALLOWLIST),
      },
      (root) => {
        const args = [SCRIPT, "--root", root, "--allowlist", path.join(root, "allowlist.json")];
        const before = spawnSync(process.execPath, args, { encoding: "utf8" });
        assert.equal(before.status, 1);
        assert.match(before.stderr, /\[UNDECLARED_TEST_MODULE\] Test module "test_orphan"/);
        assert.match(before.stderr, /contract-modules-allowlist\.json/);

        writeFileSync(path.join(root, "demo-crate/src/lib.rs"), "mod fees;\n#[cfg(test)]\nmod test_orphan;\n");
        const middle = spawnSync(process.execPath, args, { encoding: "utf8" });
        assert.equal(middle.status, 1);
        assert.match(middle.stderr, /\[MISSING_MODULE_FUNCTION\] .*test_orphan\.rs:1 calls fees::gone/);

        writeFileSync(path.join(root, "demo-crate/src/fees.rs"), "pub fn ok() {}\npub fn gone() {}\n");
        const after = spawnSync(process.execPath, args, { encoding: "utf8" });
        assert.equal(after.status, 0, after.stderr);
        assert.match(after.stdout, /contract modules check passed \(1 crate\(s\)/);
      },
    );
  });

  it("passes on the repository's real contracts-soroban workspace", () => {
    const report = checkContractModules({
      contractsRoot: DEFAULT_CONTRACTS_ROOT,
      allowlistPath: DEFAULT_ALLOWLIST_PATH,
    });
    assert.equal(report.ok, true, JSON.stringify(report.findings, null, 2));
    assert.ok(report.crates.includes("mimir-market"));
    assert.ok(report.crates.includes("mimir-squad"));
  });
});
