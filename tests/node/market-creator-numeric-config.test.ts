import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { StrKey } from "@stellar/stellar-sdk";

import {
  MIN_CREATOR_STAKE_USDC,
  parseMarketCreatorNumericConfig,
  requireMarketCreatorNumericConfig,
} from "../../lib/market-creator/numeric-config";
import { CONTRACT_MAX_CHALLENGERS } from "../../lib/market-creator/max-challengers";

const EXPECTED_DEFAULTS = {
  creatorStakeUsdc: 2,
  maxClaimsPerRun: 5,
  maxActiveClaims: 30,
  runIntervalHours: 6,
  defaultMaxChallengers: 10,
  cryptoMinThresholdRatio: 0.65,
  cryptoMaxThresholdRatio: 1.35,
  createDelayMs: 600_000,
  cancelDelayMs: 60_000,
  preflightMinScore: 60,
  preflightCapUsdc: 0.005,
  preflightDelayMs: 30_000,
};

test("parseMarketCreatorNumericConfig returns defaults when env is empty or blank", () => {
  assert.deepEqual(parseMarketCreatorNumericConfig({}), {
    ok: true,
    config: EXPECTED_DEFAULTS,
  });

  assert.deepEqual(
    parseMarketCreatorNumericConfig({
      CREATOR_STAKE_USDC: "  ",
      MAX_CLAIMS_PER_RUN: "\t",
      MAX_ACTIVE_CLAIMS: "",
      RUN_INTERVAL_HOURS: " ",
      MARKET_CREATOR_MAX_CHALLENGERS: "",
      CRYPTO_MIN_THRESHOLD_RATIO: " ",
      CRYPTO_MAX_THRESHOLD_RATIO: "",
      MARKET_CREATE_DELAY_MS: " ",
      MARKET_CANCEL_DELAY_MS: "",
      MARKET_CREATOR_PREFLIGHT_MIN_SCORE: " ",
      MARKET_CREATOR_PREFLIGHT_CAP_USDC: "",
      MARKET_CREATOR_PREFLIGHT_DELAY_MS: " ",
    }),
    {
      ok: true,
      config: EXPECTED_DEFAULTS,
    },
  );
});

test("parseMarketCreatorNumericConfig accepts valid custom and boundary values", () => {
  const result = parseMarketCreatorNumericConfig({
    CREATOR_STAKE_USDC: " 2.5 ",
    MAX_CLAIMS_PER_RUN: "1",
    MAX_ACTIVE_CLAIMS: "1",
    RUN_INTERVAL_HOURS: "0.5",
    MARKET_CREATOR_MAX_CHALLENGERS: String(CONTRACT_MAX_CHALLENGERS),
    CRYPTO_MIN_THRESHOLD_RATIO: "1.0",
    CRYPTO_MAX_THRESHOLD_RATIO: "1.0",
    MARKET_CREATE_DELAY_MS: "0",
    MARKET_CANCEL_DELAY_MS: "0",
    MARKET_CREATOR_PREFLIGHT_MIN_SCORE: "100",
    MARKET_CREATOR_PREFLIGHT_CAP_USDC: "0",
    MARKET_CREATOR_PREFLIGHT_DELAY_MS: "0",
  });

  assert.deepEqual(result, {
    ok: true,
    config: {
      creatorStakeUsdc: 2.5,
      maxClaimsPerRun: 1,
      maxActiveClaims: 1,
      runIntervalHours: 0.5,
      defaultMaxChallengers: CONTRACT_MAX_CHALLENGERS,
      cryptoMinThresholdRatio: 1.0,
      cryptoMaxThresholdRatio: 1.0,
      createDelayMs: 0,
      cancelDelayMs: 0,
      preflightMinScore: 100,
      preflightCapUsdc: 0,
      preflightDelayMs: 0,
    },
  });

  const minBounds = parseMarketCreatorNumericConfig({
    CREATOR_STAKE_USDC: String(MIN_CREATOR_STAKE_USDC),
    MARKET_CREATOR_MAX_CHALLENGERS: "1",
    MARKET_CREATOR_PREFLIGHT_MIN_SCORE: "0",
  });
  assert.equal(minBounds.ok, true);
});

const invalidCases: Array<{
  name: string;
  env: Record<string, string | undefined>;
  expectedFragment: string;
}> = [
  {
    name: "rejects malformed CREATOR_STAKE_USDC",
    env: { CREATOR_STAKE_USDC: "2usdc" },
    expectedFragment: "CREATOR_STAKE_USDC",
  },
  {
    name: "rejects CREATOR_STAKE_USDC below minimum",
    env: { CREATOR_STAKE_USDC: "1.99" },
    expectedFragment: "CREATOR_STAKE_USDC",
  },
  {
    name: "rejects Infinity for CREATOR_STAKE_USDC",
    env: { CREATOR_STAKE_USDC: "Infinity" },
    expectedFragment: "CREATOR_STAKE_USDC",
  },
  {
    name: "rejects non-integer MAX_CLAIMS_PER_RUN",
    env: { MAX_CLAIMS_PER_RUN: "2.5" },
    expectedFragment: "MAX_CLAIMS_PER_RUN",
  },
  {
    name: "rejects zero MAX_CLAIMS_PER_RUN",
    env: { MAX_CLAIMS_PER_RUN: "0" },
    expectedFragment: "MAX_CLAIMS_PER_RUN",
  },
  {
    name: "rejects non-integer MAX_ACTIVE_CLAIMS",
    env: { MAX_ACTIVE_CLAIMS: "10.5" },
    expectedFragment: "MAX_ACTIVE_CLAIMS",
  },
  {
    name: "rejects zero MAX_ACTIVE_CLAIMS",
    env: { MAX_ACTIVE_CLAIMS: "0" },
    expectedFragment: "MAX_ACTIVE_CLAIMS",
  },
  {
    name: "rejects zero RUN_INTERVAL_HOURS",
    env: { RUN_INTERVAL_HOURS: "0" },
    expectedFragment: "RUN_INTERVAL_HOURS must be greater than 0",
  },
  {
    name: "rejects negative RUN_INTERVAL_HOURS",
    env: { RUN_INTERVAL_HOURS: "-1" },
    expectedFragment: "RUN_INTERVAL_HOURS",
  },
  {
    name: "rejects NaN RUN_INTERVAL_HOURS",
    env: { RUN_INTERVAL_HOURS: "NaN" },
    expectedFragment: "RUN_INTERVAL_HOURS",
  },
  {
    name: "rejects MARKET_CREATOR_MAX_CHALLENGERS above contract max",
    env: { MARKET_CREATOR_MAX_CHALLENGERS: String(CONTRACT_MAX_CHALLENGERS + 1) },
    expectedFragment: "MARKET_CREATOR_MAX_CHALLENGERS",
  },
  {
    name: "rejects non-integer MARKET_CREATOR_MAX_CHALLENGERS",
    env: { MARKET_CREATOR_MAX_CHALLENGERS: "5.5" },
    expectedFragment: "MARKET_CREATOR_MAX_CHALLENGERS",
  },
  {
    name: "rejects zero CRYPTO_MIN_THRESHOLD_RATIO",
    env: { CRYPTO_MIN_THRESHOLD_RATIO: "0" },
    expectedFragment: "CRYPTO_MIN_THRESHOLD_RATIO must be greater than 0",
  },
  {
    name: "rejects malformed CRYPTO_MIN_THRESHOLD_RATIO",
    env: { CRYPTO_MIN_THRESHOLD_RATIO: "abc" },
    expectedFragment: "CRYPTO_MIN_THRESHOLD_RATIO",
  },
  {
    name: "rejects zero CRYPTO_MAX_THRESHOLD_RATIO",
    env: { CRYPTO_MAX_THRESHOLD_RATIO: "0" },
    expectedFragment: "CRYPTO_MAX_THRESHOLD_RATIO must be greater than 0",
  },
  {
    name: "rejects min ratio above max ratio (both set)",
    env: { CRYPTO_MIN_THRESHOLD_RATIO: "1.4", CRYPTO_MAX_THRESHOLD_RATIO: "1.2" },
    expectedFragment: "CRYPTO_MIN_THRESHOLD_RATIO (1.4) must be less than or equal to CRYPTO_MAX_THRESHOLD_RATIO (1.2)",
  },
  {
    name: "rejects min ratio above default max ratio",
    env: { CRYPTO_MIN_THRESHOLD_RATIO: "1.5" },
    expectedFragment: "CRYPTO_MIN_THRESHOLD_RATIO (1.5) must be less than or equal to CRYPTO_MAX_THRESHOLD_RATIO (1.35)",
  },
  {
    name: "rejects max ratio below default min ratio",
    env: { CRYPTO_MAX_THRESHOLD_RATIO: "0.5" },
    expectedFragment: "CRYPTO_MIN_THRESHOLD_RATIO (0.65) must be less than or equal to CRYPTO_MAX_THRESHOLD_RATIO (0.5)",
  },
  {
    name: "rejects malformed MARKET_CREATE_DELAY_MS",
    env: { MARKET_CREATE_DELAY_MS: "10ms" },
    expectedFragment: "MARKET_CREATE_DELAY_MS",
  },
  {
    name: "rejects negative MARKET_CREATE_DELAY_MS",
    env: { MARKET_CREATE_DELAY_MS: "-1" },
    expectedFragment: "MARKET_CREATE_DELAY_MS",
  },
  {
    name: "rejects fractional MARKET_CANCEL_DELAY_MS",
    env: { MARKET_CANCEL_DELAY_MS: "1.5" },
    expectedFragment: "MARKET_CANCEL_DELAY_MS",
  },
  {
    name: "rejects MARKET_CREATOR_PREFLIGHT_MIN_SCORE above 100",
    env: { MARKET_CREATOR_PREFLIGHT_MIN_SCORE: "101" },
    expectedFragment: "MARKET_CREATOR_PREFLIGHT_MIN_SCORE",
  },
  {
    name: "rejects negative MARKET_CREATOR_PREFLIGHT_CAP_USDC",
    env: { MARKET_CREATOR_PREFLIGHT_CAP_USDC: "-0.01" },
    expectedFragment: "MARKET_CREATOR_PREFLIGHT_CAP_USDC",
  },
  {
    name: "rejects fractional MARKET_CREATOR_PREFLIGHT_DELAY_MS",
    env: { MARKET_CREATOR_PREFLIGHT_DELAY_MS: "100.5" },
    expectedFragment: "MARKET_CREATOR_PREFLIGHT_DELAY_MS",
  },
];

for (const { name, env, expectedFragment } of invalidCases) {
  test(name, () => {
    const result = parseMarketCreatorNumericConfig(env);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(
        result.error.includes(expectedFragment),
        `Expected "${result.error}" to include "${expectedFragment}"`,
      );
    }
  });
}

test("requireMarketCreatorNumericConfig throws with [market-creator] prefix on invalid input", () => {
  assert.throws(
    () => requireMarketCreatorNumericConfig({ MAX_CLAIMS_PER_RUN: "not-a-number" }),
    /\[market-creator\] MAX_CLAIMS_PER_RUN/,
  );
});

test("market-creator entrypoint fails fast at startup on malformed or inverted numeric settings", () => {
  const repoRoot = path.resolve(__dirname, "../..");
  const entryPath = path.join(repoRoot, "agents/market-creator/index.ts");
  const syntheticContractId = StrKey.encodeContract(Buffer.alloc(32, 1));

  const runStartup = (overrides: Record<string, string>) =>
    spawnSync(process.execPath, ["--import", "tsx", entryPath], {
      cwd: repoRoot,
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID: syntheticContractId,
        ...overrides,
      },
      encoding: "utf8",
      timeout: 15_000,
    });

  const malformed = runStartup({ CREATOR_STAKE_USDC: "not-a-number" });
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /\[market-creator\] CREATOR_STAKE_USDC/);

  const inverted = runStartup({
    CRYPTO_MIN_THRESHOLD_RATIO: "1.5",
    CRYPTO_MAX_THRESHOLD_RATIO: "1.2",
  });
  assert.notEqual(inverted.status, 0);
  assert.match(
    inverted.stderr,
    /\[market-creator\] CRYPTO_MIN_THRESHOLD_RATIO \(1\.5\) must be less than or equal to CRYPTO_MAX_THRESHOLD_RATIO \(1\.2\)/,
  );
});
