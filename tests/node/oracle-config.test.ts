import assert from "node:assert/strict";
import test from "node:test";

import {
  loadOracleWorkerConfig,
  parseOracleWorkerConfig,
} from "../../agents/oracle/config";

test("defaults are applied when environment variables are unset or blank", () => {
  const result = parseOracleWorkerConfig({
    ORACLE_POLL_INTERVAL_MS: "",
    CHALLENGE_CONFIDENCE: "   ",
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.deepEqual(result.config, {
    pollIntervalMs: 60_000,
    challengeStakeUsdc: 2,
    challengeConfidence: 80,
    llmThrottleMs: 8_000,
    evidencePoolBps: 50,
    evidenceMaxUsdc: 0.05,
    evidenceMinUsdc: 0.001,
    councilVoteCapUsdc: 0.005,
    councilAlpha: 0.25,
    settlementDelayMs: 900_000,
    claimMaxAttempts: 3,
    claimRetryBackoffMs: 0,
  });
});

test("valid custom budgets and intervals at boundaries are accepted", () => {
  const result = parseOracleWorkerConfig({
    ORACLE_POLL_INTERVAL_MS: "1",
    CHALLENGE_STAKE_USDC: "0",
    CHALLENGE_CONFIDENCE: "100",
    ORACLE_LLM_THROTTLE_MS: "0",
    EVIDENCE_POOL_BPS: "10000",
    EVIDENCE_MIN_USDC: "0.02",
    EVIDENCE_MAX_USDC: "0.02",
    COUNCIL_VOTE_CAP_USDC: "0",
    COUNCIL_ALPHA: "1",
    ORACLE_SETTLEMENT_DELAY_MS: "0",
    ORACLE_CLAIM_MAX_ATTEMPTS: "1",
    ORACLE_CLAIM_RETRY_BACKOFF_MS: "0",
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.deepEqual(result.config, {
    pollIntervalMs: 1,
    challengeStakeUsdc: 0,
    challengeConfidence: 100,
    llmThrottleMs: 0,
    evidencePoolBps: 10_000,
    evidenceMaxUsdc: 0.02,
    evidenceMinUsdc: 0.02,
    councilVoteCapUsdc: 0,
    councilAlpha: 1,
    settlementDelayMs: 0,
    claimMaxAttempts: 1,
    claimRetryBackoffMs: 0,
  });
});

test("rejects EVIDENCE_MIN_USDC above EVIDENCE_MAX_USDC", () => {
  const result = parseOracleWorkerConfig({
    EVIDENCE_MIN_USDC: "0.06",
    EVIDENCE_MAX_USDC: "0.05",
  });

  assert.equal(result.ok, false);
  if (result.ok) return;

  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /EVIDENCE_MIN_USDC/);
  assert.match(result.errors[0], /EVIDENCE_MAX_USDC/);
});

test("rejects EVIDENCE_MIN_USDC above default EVIDENCE_MAX_USDC", () => {
  const result = parseOracleWorkerConfig({
    EVIDENCE_MIN_USDC: "0.1",
  });

  assert.equal(result.ok, false);
  if (result.ok) return;

  assert.match(result.errors[0], /EVIDENCE_MIN_USDC \(0\.1\) must not exceed EVIDENCE_MAX_USDC \(0\.05\)/);
});

const invalidCases: Array<{ name: string; env: Record<string, string>; expectedVar: string }> = [
  { name: "poll interval zero", env: { ORACLE_POLL_INTERVAL_MS: "0" }, expectedVar: "ORACLE_POLL_INTERVAL_MS" },
  { name: "poll interval non-integer", env: { ORACLE_POLL_INTERVAL_MS: "100.5" }, expectedVar: "ORACLE_POLL_INTERVAL_MS" },
  { name: "poll interval non-numeric", env: { ORACLE_POLL_INTERVAL_MS: "60s" }, expectedVar: "ORACLE_POLL_INTERVAL_MS" },
  { name: "challenge stake negative", env: { CHALLENGE_STAKE_USDC: "-1" }, expectedVar: "CHALLENGE_STAKE_USDC" },
  { name: "challenge confidence above 100", env: { CHALLENGE_CONFIDENCE: "101" }, expectedVar: "CHALLENGE_CONFIDENCE" },
  { name: "challenge confidence negative", env: { CHALLENGE_CONFIDENCE: "-5" }, expectedVar: "CHALLENGE_CONFIDENCE" },
  { name: "llm throttle negative", env: { ORACLE_LLM_THROTTLE_MS: "-10" }, expectedVar: "ORACLE_LLM_THROTTLE_MS" },
  { name: "evidence pool bps above 10000", env: { EVIDENCE_POOL_BPS: "10001" }, expectedVar: "EVIDENCE_POOL_BPS" },
  { name: "evidence pool bps fractional", env: { EVIDENCE_POOL_BPS: "50.5" }, expectedVar: "EVIDENCE_POOL_BPS" },
  { name: "evidence max negative", env: { EVIDENCE_MAX_USDC: "-0.01" }, expectedVar: "EVIDENCE_MAX_USDC" },
  { name: "evidence min NaN", env: { EVIDENCE_MIN_USDC: "abc" }, expectedVar: "EVIDENCE_MIN_USDC" },
  { name: "council vote cap Infinity", env: { COUNCIL_VOTE_CAP_USDC: "Infinity" }, expectedVar: "COUNCIL_VOTE_CAP_USDC" },
  { name: "council alpha above 1", env: { COUNCIL_ALPHA: "1.5" }, expectedVar: "COUNCIL_ALPHA" },
  { name: "council alpha negative", env: { COUNCIL_ALPHA: "-0.1" }, expectedVar: "COUNCIL_ALPHA" },
  { name: "settlement delay negative", env: { ORACLE_SETTLEMENT_DELAY_MS: "-1" }, expectedVar: "ORACLE_SETTLEMENT_DELAY_MS" },
  { name: "settlement delay non-integer", env: { ORACLE_SETTLEMENT_DELAY_MS: "1.5" }, expectedVar: "ORACLE_SETTLEMENT_DELAY_MS" },
  { name: "claim max attempts zero", env: { ORACLE_CLAIM_MAX_ATTEMPTS: "0" }, expectedVar: "ORACLE_CLAIM_MAX_ATTEMPTS" },
  { name: "claim retry backoff negative", env: { ORACLE_CLAIM_RETRY_BACKOFF_MS: "-1" }, expectedVar: "ORACLE_CLAIM_RETRY_BACKOFF_MS" },
];

for (const { name, env, expectedVar } of invalidCases) {
  test(`rejects invalid ${name}`, () => {
    const result = parseOracleWorkerConfig(env);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(
        result.errors.some((err) => err.includes(expectedVar)),
        `Expected error mentioning ${expectedVar}, got: ${result.errors.join("; ")}`,
      );
    }
  });
}

test("loadOracleWorkerConfig throws with all validation errors", () => {
  assert.throws(
    () =>
      loadOracleWorkerConfig({
        ORACLE_POLL_INTERVAL_MS: "bad",
        CHALLENGE_CONFIDENCE: "150",
        EVIDENCE_MIN_USDC: "0.2",
        EVIDENCE_MAX_USDC: "0.1",
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /Invalid oracle worker configuration/);
      assert.match(err.message, /ORACLE_POLL_INTERVAL_MS/);
      assert.match(err.message, /CHALLENGE_CONFIDENCE/);
      assert.match(err.message, /EVIDENCE_MIN_USDC/);
      return true;
    },
  );
});
