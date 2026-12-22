/**
 * Parse and validate the query params that pre-fill a
 * challenge ticket from the pending-mirror list.
 *
 * The PendingMirrors table links each row to the VS detail page
 * with `side` and `amount` query params. Those params are user
 * controlled (anyone can edit the URL), so the ticket must treat them
 * as untrusted input: a bad side is dropped, and an amount is clamped
 * to the subscription's per-market cap so a link cannot pre-fill a
 * stake larger than the user agreed to when they followed the basket.
 *
 * ADR-0008 requires every stake to be user-signed, so this only pre-fills
 * the form — it never submits or signs anything.
 */

export type ChallengeSide = "yes" | "no";

export interface MirrorPrefill {
  /** The side to pre-select, if valid. */
  side?: ChallengeSide;
  /** The exact 7-decimal USDC amount to pre-fill, already clamped in atomic units. */
  amount?: number;
}

export interface MirrorPrefillInput {
  side?: string | null;
  amount?: string | number | null;
}

/** Stellar Testnet USDC SAC decimals (7, not 6). */
const USDC_DECIMALS = 7;

/** 1 USDC in atomic units (10^7). */
const USDC_UNIT = 10_000_000n;

/**
 * The maximum amount a mirror link may pre-fill.
 *
 * This is the subscriber's per-market cap for the basket. When it is
 * unknown or non-positive we fall back to the queue's default (2 USDC),
 * matching `pendingMirrorsFor`.
 */
export const DEFAULT_PER_MARKET_USDC = 2;

const DEFAULT_PER_MARKET_ATOMIC = BigInt(DEFAULT_PER_MARKET_USDC) * USDC_UNIT;

/** Minimum pre-fillable stake in atomic units (0.01 USDC). */
const MIN_AMOUNT_ATOMIC = 100_000n;

const EXACT_USDC_PATTERN = /^\d+(?:\.\d{1,7})?$/;

function normalizeSide(raw: unknown): ChallengeSide | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  if (value === "yes" || value === "true" || value === "1") return "yes";
  if (value === "no" || value === "false" || value === "0") return "no";
  return undefined;
}

/**
 * Parse a non-negative decimal USDC value into exact 7-decimal atomic units.
 *
 * Rejects exponent notation (e.g. `1e2`, `1e-5`), more than 7 fractional
 * digits, signs, non-decimal prefixes, and non-finite numbers instead of
 * passing untrusted input through `Number(...)`.
 */
function parseUsdcAtomicAmount(raw: unknown): bigint | undefined {
  let normalized: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return undefined;
    normalized = String(raw);
  } else if (typeof raw === "string") {
    normalized = raw.trim();
  } else {
    return undefined;
  }

  if (!EXACT_USDC_PATTERN.test(normalized)) return undefined;
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole) * USDC_UNIT + BigInt(fraction.padEnd(USDC_DECIMALS, "0"));
}

function atomicToUsdcNumber(atomic: bigint): number {
  return Number(atomic) / Number(USDC_UNIT);
}

function resolvePerMarketCapAtomic(raw: unknown): bigint {
  const parsed = parseUsdcAtomicAmount(raw);
  if (parsed === undefined || parsed <= 0n) return DEFAULT_PER_MARKET_ATOMIC;
  return parsed;
}

/**
 * Resolve the effective per-market cap from a subscription value.
 *
 * Parses the input as exact 7-decimal USDC (rejecting exponent notation and
 * more than 7 fractional digits) and falls back to `DEFAULT_PER_MARKET_USDC`
 * when invalid or non-positive.
 */
export function resolvePerMarketCap(raw: unknown): number {
  return atomicToUsdcNumber(resolvePerMarketCapAtomic(raw));
}

/**
 * Parse the `side` and `amount` query params into a safe prefill.
 *
 * - Invalid side values are dropped.
 * - Amounts are parsed as exact 7-decimal USDC (rejecting exponent notation
 *   and more than 7 fractional digits); invalid or non-positive amounts are dropped.
 * - Amounts are clamped against the per-market cap in atomic units.
 * - Amounts below the minimum stake (0.01 USDC) are dropped.
 */
export function parseMirrorPrefill(
  input: MirrorPrefillInput,
  perMarketCap: unknown = DEFAULT_PER_MARKET_USDC,
): MirrorPrefill {
  const result: MirrorPrefill = {};

  const side = normalizeSide(input.side);
  if (side) result.side = side;

  const capAtomic = resolvePerMarketCapAtomic(perMarketCap);
  const amountAtomic = parseUsdcAtomicAmount(input.amount);
  if (amountAtomic !== undefined && amountAtomic > 0n) {
    const clampedAtomic = amountAtomic < capAtomic ? amountAtomic : capAtomic;
    if (clampedAtomic >= MIN_AMOUNT_ATOMIC) {
      result.amount = atomicToUsdcNumber(clampedAtomic);
    }
  }

  return result;
}
