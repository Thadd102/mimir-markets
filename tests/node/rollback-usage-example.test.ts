/**
 * Rollback module usage example tests (#1224).
 *
 * The header of lib/rollback/index.ts shows how to import and drive the
 * rollback library from a script or a test. These tests keep that example
 * honest:
 *  - every import path in the example resolves to lib/rollback from the
 *    directory the example says it is written in;
 *  - every name the example imports is a real runtime export;
 *  - the scripts/ path matches what scripts/rollback-rehearsal.ts really uses;
 *  - the example's own calls run end to end on a synthetic env, and fail
 *    (so `process.exit(1)` would fire) when a deployment-critical key is missing.
 *
 * All tests are deterministic: no network, no secrets, read-only file access.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

// Exactly the names shown in the usage example, from the tests/node/ path it gives.
import { captureSnapshot, buildRollbackPlan, rehearse } from "../../lib/rollback";
import * as rollback from "../../lib/rollback";

const root = process.cwd();
const ROLLBACK_DIR = resolve(root, "lib/rollback");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

interface ExampleImport {
  /** Directory the example says the importing file lives in, e.g. "scripts". */
  callerDir: string;
  names: string[];
  specifier: string;
}

/** Pull the annotated import lines out of the lib/rollback/index.ts header comment. */
function exampleImports(): ExampleImport[] {
  const source = read("lib/rollback/index.ts");
  const header = source.slice(0, source.indexOf("*/"));
  const pattern =
    /\/\/ From a (?:script|test) in ([\w./-]+?)\/? \(.*\):\s*\n\s*\*\s*import \{([^}]+)\} from "([^"]+)";/g;
  const found: ExampleImport[] = [];
  for (const match of header.matchAll(pattern)) {
    found.push({
      callerDir: match[1],
      names: match[2].split(",").map((name) => name.trim()).filter(Boolean),
      specifier: match[3],
    });
  }
  return found;
}

/** A synthetic deployment env with every deployment-critical key set. No real values. */
function syntheticEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID:
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACT2X",
    NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID:
      "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ",
    NEXT_PUBLIC_STELLAR_USDC_SAC_ID:
      "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCD",
    NEXT_PUBLIC_STELLAR_NETWORK: "testnet",
    NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
    NEXT_PUBLIC_STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    NEXT_PUBLIC_STELLAR_USDC_ISSUER: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    STELLAR_PLATFORM_FEE_BPS: "200",
    STELLAR_AGENT_OWNER_FEE_BPS: "0",
    ...overrides,
  };
}

/** The usage example's calls, verbatim apart from the env it is given. */
function runUsageExample(env: Record<string, string | undefined>) {
  const snapshot = captureSnapshot(env, { label: "pre-deploy" });
  const plan = buildRollbackPlan(snapshot, "v1.2.0 rollback", {
    pauseCapabilities: ["stake", "create_market"],
    revertFeatures: ["fee_policy", "byoa_funded_actions"],
    restoreEnvKeys: ["*"],
  });
  return rehearse(plan);
}

// ── Import paths in the example ───────────────────────────────────────────────

test("usage example shows an import for scripts/ and for tests/node/", () => {
  const dirs = exampleImports().map((example) => example.callerDir);
  assert.ok(dirs.includes("scripts"), `no scripts/ import in the example, found: ${JSON.stringify(dirs)}`);
  assert.ok(dirs.includes("tests/node"), `no tests/node/ import in the example, found: ${JSON.stringify(dirs)}`);
});

test("every example import path resolves to lib/rollback from its stated directory", () => {
  const examples = exampleImports();
  assert.ok(examples.length > 0, "no annotated import found in the lib/rollback/index.ts header");
  for (const { callerDir, specifier } of examples) {
    const target = resolve(root, callerDir, specifier);
    assert.equal(target, ROLLBACK_DIR, `"${specifier}" from ${callerDir}/ resolves to ${target}`);
    assert.ok(existsSync(join(target, "index.ts")), `${target}/index.ts does not exist`);
  }
});

test("the scripts/ example path is the one scripts/rollback-rehearsal.ts actually uses", () => {
  const scriptsExample = exampleImports().find((example) => example.callerDir === "scripts");
  assert.ok(scriptsExample, "no scripts/ import in the example");
  const scriptSource = read("scripts/rollback-rehearsal.ts");
  assert.match(
    scriptSource,
    new RegExp(`from "${scriptsExample.specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}";`),
    "scripts/rollback-rehearsal.ts does not import from the path the example shows",
  );
});

test("boundary: the scripts/ path does not resolve from tests/node/", () => {
  // This is why the example has to name the caller's directory.
  assert.notEqual(resolve(root, "tests/node", "../lib/rollback"), ROLLBACK_DIR);
  assert.equal(resolve(root, "tests/node", "../../lib/rollback"), ROLLBACK_DIR);
});

// ── Named exports in the example ──────────────────────────────────────────────

test("every name the example imports is a runtime function export of lib/rollback", () => {
  const examples = exampleImports();
  assert.ok(examples.length > 0, "no annotated import found in the lib/rollback/index.ts header");
  for (const { names } of examples) {
    assert.deepEqual([...names].sort(), ["buildRollbackPlan", "captureSnapshot", "rehearse"]);
    for (const name of names) {
      assert.equal(
        typeof (rollback as Record<string, unknown>)[name],
        "function",
        `lib/rollback does not export a function named ${name}`,
      );
    }
  }
});

// ── The example's calls ───────────────────────────────────────────────────────

test("the usage example runs end to end and succeeds on a complete synthetic env", () => {
  const result = runUsageExample(syntheticEnv());
  assert.equal(result.status, "success", result.summary);
  assert.equal(result.failedSteps, 0);
});

test("failure: the usage example does not succeed when a deployment-critical key is missing", () => {
  // The example exits 1 whenever status !== "success"; a missing market contract id must trip it.
  const result = runUsageExample(syntheticEnv({ NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID: undefined }));
  assert.notEqual(result.status, "success", result.summary);
  assert.ok(result.failedSteps > 0, result.summary);
});
