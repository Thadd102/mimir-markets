import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectEnvReads, findUndocumentedEnvKeys, parseDocumentedEnvKeys } from "../../scripts/check-worker-env-docs.mjs";

test("collects property, bracket, and destructured process.env reads", () => {
  const keys = collectEnvReads(`
    const a = process.env.ORACLE_CLAIM_MAX_ATTEMPTS;
    const b = process.env["TRADER_STATE_DIR"];
    const { WORKER_TOKEN } = process.env;
  `);
  assert.deepEqual([...keys].sort(), ["ORACLE_CLAIM_MAX_ATTEMPTS", "TRADER_STATE_DIR", "WORKER_TOKEN"]);
});

test("ignores dynamic indexes and writes", () => {
  const keys = collectEnvReads(`
    const key = "DYNAMIC_KEY";
    const value = process.env[key];
    process.env.RUNTIME_OVERRIDE = "value";
  `);
  assert.deepEqual([...keys], []);
});

test("commented dotenv assignments count as documentation", () => {
  assert.deepEqual([...parseDocumentedEnvKeys("# ORACLE_KEY=example\nTRADER_KEY=value\n# note")].sort(),
    ["ORACLE_KEY", "TRADER_KEY"]);
});

test("reports missing keys with source evidence", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "worker-env-docs-"));
  try {
    mkdirSync(path.join(root, "agents"));
    mkdirSync(path.join(root, "lib"));
    writeFileSync(path.join(root, ".env.example"), "# DOCUMENTED_KEY=example\n");
    writeFileSync(path.join(root, "agents", "worker.ts"),
      "const a = process.env.DOCUMENTED_KEY; const b = process.env.MISSING_KEY;");
    writeFileSync(path.join(root, "lib", "config.ts"), "const c = process.env['ALSO_MISSING'];");
    assert.deepEqual(findUndocumentedEnvKeys(root), [
      { key: "ALSO_MISSING", files: ["lib/config.ts"] },
      { key: "MISSING_KEY", files: ["agents/worker.ts"] },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("works when agents and lib directories are absent", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "worker-env-docs-empty-"));
  try {
    writeFileSync(path.join(root, ".env.example"), "# no keys\n");
    assert.deepEqual(findUndocumentedEnvKeys(root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
