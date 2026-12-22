import { readEnvNumber, type EnvNumberEnvironment, type ReadEnvNumberOptions } from "../../lib/config/env-number";

export interface OracleWorkerConfig {
  pollIntervalMs: number;
  challengeStakeUsdc: number;
  challengeConfidence: number;
  llmThrottleMs: number;
  evidencePoolBps: number;
  evidenceMaxUsdc: number;
  evidenceMinUsdc: number;
  councilVoteCapUsdc: number;
  councilAlpha: number;
  settlementDelayMs: number;
  claimMaxAttempts: number;
  claimRetryBackoffMs: number;
}

export type OracleWorkerConfigResult =
  | { ok: true; config: OracleWorkerConfig }
  | { ok: false; errors: string[] };

const ORACLE_ENV_SPECS: Record<keyof OracleWorkerConfig, { envName: string; options: ReadEnvNumberOptions }> = {
  pollIntervalMs: {
    envName: "ORACLE_POLL_INTERVAL_MS",
    options: { default: 60_000, min: 1, integer: true },
  },
  challengeStakeUsdc: {
    envName: "CHALLENGE_STAKE_USDC",
    options: { default: 2, min: 0 },
  },
  challengeConfidence: {
    envName: "CHALLENGE_CONFIDENCE",
    options: { default: 80, min: 0, max: 100 },
  },
  llmThrottleMs: {
    envName: "ORACLE_LLM_THROTTLE_MS",
    options: { default: 8_000, min: 0, integer: true },
  },
  evidencePoolBps: {
    envName: "EVIDENCE_POOL_BPS",
    options: { default: 50, min: 0, max: 10_000, integer: true },
  },
  evidenceMaxUsdc: {
    envName: "EVIDENCE_MAX_USDC",
    options: { default: 0.05, min: 0 },
  },
  evidenceMinUsdc: {
    envName: "EVIDENCE_MIN_USDC",
    options: { default: 0.001, min: 0 },
  },
  councilVoteCapUsdc: {
    envName: "COUNCIL_VOTE_CAP_USDC",
    options: { default: 0.005, min: 0 },
  },
  councilAlpha: {
    envName: "COUNCIL_ALPHA",
    options: { default: 0.25, min: 0, max: 1 },
  },
  settlementDelayMs: {
    envName: "ORACLE_SETTLEMENT_DELAY_MS",
    options: { default: 900_000, min: 0, integer: true },
  },
  claimMaxAttempts: {
    envName: "ORACLE_CLAIM_MAX_ATTEMPTS",
    options: { default: 3, min: 1, integer: true },
  },
  claimRetryBackoffMs: {
    envName: "ORACLE_CLAIM_RETRY_BACKOFF_MS",
    options: { default: 0, min: 0, integer: true },
  },
};

/**
 * Parses and validates all numeric oracle worker budgets and intervals from an
 * environment object using the strict numeric env parser.
 */
export function parseOracleWorkerConfig(env: EnvNumberEnvironment): OracleWorkerConfigResult {
  const errors: string[] = [];
  const values = {} as OracleWorkerConfig;

  for (const key of Object.keys(ORACLE_ENV_SPECS) as Array<keyof OracleWorkerConfig>) {
    const { envName, options } = ORACLE_ENV_SPECS[key];
    const parsed = readEnvNumber(env, envName, options);
    if (!parsed.ok) {
      errors.push(parsed.error);
    } else {
      values[key] = parsed.value;
    }
  }

  if (
    values.evidenceMinUsdc !== undefined &&
    values.evidenceMaxUsdc !== undefined &&
    values.evidenceMinUsdc > values.evidenceMaxUsdc
  ) {
    errors.push(
      `EVIDENCE_MIN_USDC (${values.evidenceMinUsdc}) must not exceed EVIDENCE_MAX_USDC (${values.evidenceMaxUsdc}).`,
    );
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, config: values };
}

/**
 * Loads oracle worker numeric configuration from `env`, throwing a descriptive
 * error if any budget or interval is invalid.
 */
export function loadOracleWorkerConfig(env: EnvNumberEnvironment = process.env): OracleWorkerConfig {
  const result = parseOracleWorkerConfig(env);
  if (!result.ok) {
    throw new Error(`Invalid oracle worker configuration:\n- ${result.errors.join("\n- ")}`);
  }
  return result.config;
}
