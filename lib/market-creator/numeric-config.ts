/**
 * Strict startup validation for market-creator numeric environment settings.
 *
 * Uses `readEnvNumber` so malformed or out-of-range values fail closed at boot
 * instead of silently coercing to `NaN`, `0`, or `Infinity`.
 */

import { readEnvNumber, type EnvNumberEnvironment, type ReadEnvNumberOptions } from "../config/env-number";
import { CONTRACT_MAX_CHALLENGERS } from "./max-challengers";

/** Minimum creator stake in display USDC, matching on-chain `MIN_STAKE = 2`. */
export const MIN_CREATOR_STAKE_USDC = 2;

export interface MarketCreatorNumericConfig {
  creatorStakeUsdc: number;
  maxClaimsPerRun: number;
  maxActiveClaims: number;
  runIntervalHours: number;
  defaultMaxChallengers: number;
  cryptoMinThresholdRatio: number;
  cryptoMaxThresholdRatio: number;
  createDelayMs: number;
  cancelDelayMs: number;
  preflightMinScore: number;
  preflightCapUsdc: number;
  preflightDelayMs: number;
}

export type MarketCreatorNumericConfigResult =
  | { ok: true; config: MarketCreatorNumericConfig }
  | { ok: false; error: string };

function parsePositiveEnvNumber(
  env: EnvNumberEnvironment,
  name: string,
  defaultValue: number,
): { ok: true; value: number } | { ok: false; error: string } {
  const result = readEnvNumber(env, name, { default: defaultValue, min: 0 });
  if (!result.ok) return result;
  if (result.value <= 0) {
    return { ok: false, error: `${name} must be greater than 0.` };
  }
  return result;
}

function parseField(
  env: EnvNumberEnvironment,
  name: string,
  options: ReadEnvNumberOptions,
): { ok: true; value: number } | { ok: false; error: string } {
  return readEnvNumber(env, name, options);
}

/**
 * Parse and validate all market-creator numeric environment variables.
 */
export function parseMarketCreatorNumericConfig(
  env: EnvNumberEnvironment,
): MarketCreatorNumericConfigResult {
  const creatorStakeUsdc = parseField(env, "CREATOR_STAKE_USDC", {
    default: 2,
    min: MIN_CREATOR_STAKE_USDC,
  });
  if (!creatorStakeUsdc.ok) return creatorStakeUsdc;

  const maxClaimsPerRun = parseField(env, "MAX_CLAIMS_PER_RUN", {
    default: 5,
    min: 1,
    integer: true,
  });
  if (!maxClaimsPerRun.ok) return maxClaimsPerRun;

  const maxActiveClaims = parseField(env, "MAX_ACTIVE_CLAIMS", {
    default: 30,
    min: 1,
    integer: true,
  });
  if (!maxActiveClaims.ok) return maxActiveClaims;

  const runIntervalHours = parsePositiveEnvNumber(env, "RUN_INTERVAL_HOURS", 6);
  if (!runIntervalHours.ok) return runIntervalHours;

  const defaultMaxChallengers = parseField(env, "MARKET_CREATOR_MAX_CHALLENGERS", {
    default: 10,
    min: 1,
    max: CONTRACT_MAX_CHALLENGERS,
    integer: true,
  });
  if (!defaultMaxChallengers.ok) return defaultMaxChallengers;

  const cryptoMinThresholdRatio = parsePositiveEnvNumber(
    env,
    "CRYPTO_MIN_THRESHOLD_RATIO",
    0.65,
  );
  if (!cryptoMinThresholdRatio.ok) return cryptoMinThresholdRatio;

  const cryptoMaxThresholdRatio = parsePositiveEnvNumber(
    env,
    "CRYPTO_MAX_THRESHOLD_RATIO",
    1.35,
  );
  if (!cryptoMaxThresholdRatio.ok) return cryptoMaxThresholdRatio;

  if (cryptoMinThresholdRatio.value > cryptoMaxThresholdRatio.value) {
    return {
      ok: false,
      error: `CRYPTO_MIN_THRESHOLD_RATIO (${cryptoMinThresholdRatio.value}) must be less than or equal to CRYPTO_MAX_THRESHOLD_RATIO (${cryptoMaxThresholdRatio.value}).`,
    };
  }

  const createDelayMs = parseField(env, "MARKET_CREATE_DELAY_MS", {
    default: 600_000,
    min: 0,
    integer: true,
  });
  if (!createDelayMs.ok) return createDelayMs;

  const cancelDelayMs = parseField(env, "MARKET_CANCEL_DELAY_MS", {
    default: 60_000,
    min: 0,
    integer: true,
  });
  if (!cancelDelayMs.ok) return cancelDelayMs;

  const preflightMinScore = parseField(env, "MARKET_CREATOR_PREFLIGHT_MIN_SCORE", {
    default: 60,
    min: 0,
    max: 100,
  });
  if (!preflightMinScore.ok) return preflightMinScore;

  const preflightCapUsdc = parseField(env, "MARKET_CREATOR_PREFLIGHT_CAP_USDC", {
    default: 0.005,
    min: 0,
  });
  if (!preflightCapUsdc.ok) return preflightCapUsdc;

  const preflightDelayMs = parseField(env, "MARKET_CREATOR_PREFLIGHT_DELAY_MS", {
    default: 30_000,
    min: 0,
    integer: true,
  });
  if (!preflightDelayMs.ok) return preflightDelayMs;

  return {
    ok: true,
    config: {
      creatorStakeUsdc: creatorStakeUsdc.value,
      maxClaimsPerRun: maxClaimsPerRun.value,
      maxActiveClaims: maxActiveClaims.value,
      runIntervalHours: runIntervalHours.value,
      defaultMaxChallengers: defaultMaxChallengers.value,
      cryptoMinThresholdRatio: cryptoMinThresholdRatio.value,
      cryptoMaxThresholdRatio: cryptoMaxThresholdRatio.value,
      createDelayMs: createDelayMs.value,
      cancelDelayMs: cancelDelayMs.value,
      preflightMinScore: preflightMinScore.value,
      preflightCapUsdc: preflightCapUsdc.value,
      preflightDelayMs: preflightDelayMs.value,
    },
  };
}

/**
 * Validate market-creator numeric settings or throw an actionable boot error.
 */
export function requireMarketCreatorNumericConfig(
  env: EnvNumberEnvironment,
): MarketCreatorNumericConfig {
  const result = parseMarketCreatorNumericConfig(env);
  if (!result.ok) {
    throw new Error(`[market-creator] ${result.error}`);
  }
  return result.config;
}
