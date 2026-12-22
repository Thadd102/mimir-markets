/**
 * Canonical stake display formatting (USDC, 7 decimals on-chain — see lib/usdc.ts).
 * All UI money rendering for markets goes through here.
 */

import { USDC_UNIT, formatAtomicUsdc } from "./usdc";

function trimFixed(value: number, decimals: number): string {
  return value.toFixed(decimals).replace(/\.?0+$/, "");
}

function formatAtomicWholeAndHundredths(units: bigint | string): string {
  const value = typeof units === "bigint" ? units : BigInt(units);
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  const hundredths = (absolute + 50_000n) / 100_000n;
  const whole = hundredths / 100n;
  const fraction = (hundredths % 100n).toString().padStart(2, "0");
  const groupedWhole = whole.toLocaleString("en-US");
  return `${sign}${groupedWhole}.${fraction}`;
}

/** Full display string for on-chain atomic USDC units. */
export function formatUsdcAtomic(units: bigint | string): string {
  let value: bigint;
  try {
    value = typeof units === "bigint" ? units : BigInt(units);
  } catch {
    return "0 USDC";
  }
  if (value === 0n) return "0 USDC";
  const absolute = value < 0n ? -value : value;
  if (absolute < 10n) return "<0.000001 USDC";
  if (absolute < USDC_UNIT) {
    return `${formatAtomicUsdc(value, 6)} USDC`;
  }
  return `${formatAtomicWholeAndHundredths(value)} USDC`;
}

/** Bare display string for on-chain atomic USDC units. */
export function formatUsdcBareAtomic(units: bigint | string): string {
  let value: bigint;
  try {
    value = typeof units === "bigint" ? units : BigInt(units);
  } catch {
    return "0";
  }
  if (value === 0n) return "0";
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  const hundredths = (absolute + 50_000n) / 100_000n;
  if (hundredths === 0n) return "0";
  const whole = hundredths / 100n;
  const fraction = hundredths % 100n;
  const groupedWhole = whole.toLocaleString("en-US");
  if (fraction === 0n) return `${sign}${groupedWhole}`;
  if (fraction % 10n === 0n) return `${sign}${groupedWhole}.${fraction / 10n}`;
  return `${sign}${groupedWhole}.${fraction.toString().padStart(2, "0")}`;
}

/** Full display string with unit: "1,234.56 USDC", "<0.000001 USDC", "0 USDC". */
export function formatUsdc(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0 USDC";
  const abs = Math.abs(value);
  if (abs < 0.000001) return "<0.000001 USDC";
  if (abs < 1) return `${trimFixed(value, 6)} USDC`;
  return `${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} USDC`;
}

/** Bare number ("1,234.56", "12") for layouts that render the unit separately. */
export function formatUsdcBare(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(amount);
}

/**
 * Validates basis points as an integer-safe math value (0-10,000).
 * Protects against floating-point dust that would break contract logic.
 */
export function isValidBps(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 10_000;
}
