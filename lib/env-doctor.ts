/**
 * Pure environment doctor for local `.env.local` pre-flight checks.
 *
 * `scripts/doctor.ts` is the CLI wrapper around this module; the logic lives
 * here so it can be unit-tested without touching the filesystem or the real
 * process environment. Everything takes a plain env record in and returns
 * plain data out.
 *
 * Value discipline: no function in this file ever returns, logs or embeds an
 * environment value. Results carry variable names, statuses and shape
 * explanations only, so a doctor report can be pasted into an issue without
 * leaking a seed, an API key or a shared secret.
 */

import { describeSecretProblem, inspectSecret } from "./ops/secrets";

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

export type EnvValues = Record<string, string | undefined>;

export type CheckSeverity = "pass" | "warn" | "fail";

export interface CheckResult {
  /** Human-readable label for the check (never contains a value). */
  label: string;
  /** Group the check belongs to (web, worker-name, x402, global). */
  group: string;
  severity: CheckSeverity;
  /** Explanation that never echoes a value. */
  message: string;
}

export interface DoctorReport {
  results: CheckResult[];
  failures: number;
  warnings: number;
  passes: number;
  /** True when there are zero failures. */
  ok: boolean;
}

// -----------------------------------------------------------------------------
// Shape validators
// -----------------------------------------------------------------------------

/**
 * Stellar strkeys use the base32 alphabet A-Z2-7 and are 56 characters long:
 * a version byte (`G`/`S`/`C`) plus 55 payload characters.
 */
export const STRICT_ADDRESS_REGEX = /^G[A-Z2-7]{55}$/;
export const STRICT_SECRET_REGEX = /^S[A-Z2-7]{55}$/;
export const CONTRACT_ID_REGEX = /^C[A-Z2-7]{55}$/;

function clean(value: string | undefined): string {
  return (value ?? "").trim();
}

/** Stellar ed25519 public key (account address). */
export function isStellarAddress(value: string | undefined): boolean {
  return STRICT_ADDRESS_REGEX.test(clean(value));
}

/** Stellar ed25519 secret key (seed). */
export function isStellarSecret(value: string | undefined): boolean {
  return STRICT_SECRET_REGEX.test(clean(value));
}

/** True when a value looks like a Soroban contract StrKey (`C…`). */
export function isContractId(value: string | undefined): boolean {
  return CONTRACT_ID_REGEX.test(clean(value));
}

/** True when a value looks like a secret seed (Stellar S... or any long base64). */
export function looksLikeSecret(value: string | undefined): boolean {
  const trimmed = clean(value);
  if (!trimmed) return false;
  if (isStellarSecret(trimmed)) return true;
  // A public address is public by construction: strkeys are valid base32, so
  // it must be excluded before the long-opaque-blob heuristic runs.
  if (isStellarAddress(trimmed)) return false;
  // Long base64 blobs are typically secrets.
  if (trimmed.length >= 32 && /^[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return true;
  }
  return false;
}

// -----------------------------------------------------------------------------
// Network consistency
// -----------------------------------------------------------------------------

/**
 * Canonical Stellar network passphrases. Mirrors `scripts/lib/stellar-env.ts`
 * and `lib/stellar.ts`: testnet is the default, `local` is the
 * stellar/quickstart standalone network.
 */
export const NETWORK_PASSPHRASES: Record<string, string> = {
  testnet: "Test SDF Network ; September 2015",
  mainnet: "Public Global Stellar Network ; September 2015",
  local: "Standalone Network ; February 2017",
};

/**
 * Validate that a network selector and its passphrase agree.
 * Returns an error string naming the offending variable, or null when
 * consistent. The passphrase itself is never echoed back.
 */
export function validateNetworkPassphrase(
  network: string | undefined,
  passphrase: string | undefined,
): string | null {
  const net = clean(network).toLowerCase();
  const pass = clean(passphrase);
  if (!net) {
    return "STELLAR_NETWORK is not set";
  }
  if (!pass) {
    return "STELLAR_NETWORK_PASSPHRASE is not set";
  }
  const expected = NETWORK_PASSPHRASES[net];
  if (!expected) {
    return `STELLAR_NETWORK must be one of: ${Object.keys(NETWORK_PASSPHRASES)
      .sort()
      .join(", ")}`;
  }
  if (pass !== expected) {
    return `STELLAR_NETWORK_PASSPHRASE does not match STELLAR_NETWORK "${net}"`;
  }
  return null;
}

// -----------------------------------------------------------------------------
// Required env groups
// -----------------------------------------------------------------------------

export interface EnvGroup {
  name: string;
  /** Variables that must be set to a non-empty value. */
  required?: string[];
  /** At least one of these must be set. */
  requiredAny?: string[];
  /** Variables that must look like a Stellar address (G...) and must be set. */
  addresses?: string[];
  /** Address-shaped variables checked only when set. */
  optionalAddresses?: string[];
  /** Variables that must look like a Stellar secret (S...) and must be set. */
  secrets?: string[];
  /** Seed-shaped variables checked only when set. */
  optionalSecrets?: string[];
  /** Soroban contract ids (`C...`) checked only when set. */
  optionalContractIds?: string[];
  /** Shared secrets checked for strength, never for shape (PASS_SECRET...). */
  sharedSecrets?: string[];
}

/**
 * Groups covered by the doctor. Names follow the env contract documented in
 * `.env.example`, `lib/agent-wallets.ts` and `docs/STELLAR_NETWORK.md`.
 */
export const DEFAULT_GROUPS: EnvGroup[] = [
  {
    name: "web",
    required: [
      "NEXT_PUBLIC_STELLAR_NETWORK",
      "NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE",
    ],
    optionalContractIds: [
      "NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID",
      "NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID",
      "NEXT_PUBLIC_STELLAR_USDC_SAC_ID",
    ],
    optionalAddresses: ["NEXT_PUBLIC_STELLAR_USDC_ISSUER"],
  },
  {
    name: "worker-oracle",
    required: ["NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID"],
    secrets: ["ORACLE_SECRET"],
    addresses: ["ORACLE_PUBLIC"],
    requiredAny: [
      "GEMINI_API_KEY",
      "ANTHROPIC_API_KEY",
      "GROQ_API_KEY",
      "GROQ_API_KEYS",
      "OPENROUTER_API_KEY",
    ],
  },
  {
    name: "worker-creator",
    secrets: ["CREATOR_SECRET"],
    addresses: ["CREATOR_PUBLIC"],
  },
  {
    name: "x402",
    required: ["X402_NETWORK"],
    addresses: ["SELLER_ADDRESS"],
  },
  {
    name: "deploy",
    optionalSecrets: ["STELLAR_DEPLOYER_SECRET", "STELLAR_ORACLE_SECRET"],
    optionalAddresses: ["STELLAR_DEPLOYER_PUBLIC", "STELLAR_ORACLE_PUBLIC"],
  },
  {
    name: "shared",
    sharedSecrets: ["PASS_SECRET", "CRON_SECRET"],
  },
];

/** Shared-secret slots: bearer/HMAC credentials, not Stellar seeds. */
const SHARED_SECRET_KEYS = new Set(["PASS_SECRET", "CRON_SECRET"]);

const ADDRESS_KEY_PATTERN = /(_PUBLIC|_ADDRESS)$/;
const SEED_KEY_PATTERN = /_SECRET$/;

// -----------------------------------------------------------------------------
// Report building
// -----------------------------------------------------------------------------

function result(
  group: string,
  label: string,
  severity: CheckSeverity,
  message: string,
): CheckResult {
  return { group, label, severity, message };
}

function checkRequired(env: EnvValues, key: string, group: string): CheckResult {
  return clean(env[key])
    ? result(group, key, "pass", "set")
    : result(group, key, "fail", "missing");
}

function checkOneOf(env: EnvValues, keys: string[], group: string): CheckResult {
  const label = keys.join(" | ");
  return keys.some((k) => clean(env[k]))
    ? result(group, label, "pass", "one set")
    : result(group, label, "fail", "none set");
}

/** Validate the shape of a Stellar secret seed without echoing it. */
function checkSecretShape(env: EnvValues, key: string, group: string): CheckResult {
  const value = clean(env[key]);
  if (!value) return result(group, key, "fail", "missing");
  if (value.startsWith("G")) {
    return result(group, key, "fail", "a public address was set in a secret variable");
  }
  if (!isStellarSecret(value)) {
    return result(group, key, "fail", "must be a Stellar secret seed (S..., 56 chars)");
  }
  return result(group, key, "pass", "valid secret shape");
}

/** Validate the shape of a Stellar public address without echoing it. */
function checkAddressShape(env: EnvValues, key: string, group: string): CheckResult {
  const value = clean(env[key]);
  if (!value) return result(group, key, "fail", "missing");
  if (value.startsWith("S")) {
    return result(group, key, "fail", "a secret seed was set in an address variable");
  }
  if (!isStellarAddress(value)) {
    return result(group, key, "fail", "must be a Stellar address (G..., 56 chars)");
  }
  return result(group, key, "pass", "valid address shape");
}

function checkOptional(
  env: EnvValues,
  key: string,
  group: string,
  isValid: (value: string | undefined) => boolean,
  passMessage: string,
  failMessage: string,
): CheckResult | null {
  const value = clean(env[key]);
  if (!value) return null;
  return isValid(value)
    ? result(group, key, "pass", passMessage)
    : result(group, key, "fail", failMessage);
}

function checkSharedSecret(env: EnvValues, key: string, group: string): CheckResult {
  const inspection = inspectSecret(env[key]);
  if (inspection.ok) {
    return result(group, key, "pass", "strong shared secret");
  }
  // describeSecretProblem names the variable and the problem, never the value.
  const detail = describeSecretProblem(key, inspection);
  return result(group, key, inspection.problem === "missing" ? "fail" : "warn", detail);
}

/**
 * Cross-check every env slot that names an address or a seed but is not
 * explicitly listed in a group: a seed pasted into a `*_PUBLIC`/`*_ADDRESS`
 * variable or an address pasted into a `*_SECRET` variable is reported by key
 * name only. Persona/trader wallets (`COUNCIL_*_`, `TRADER_*_`) and demo
 * signers are covered here without listing every slot.
 */
function crossCheckSlots(
  env: EnvValues,
  covered: Set<string>,
  group: string,
): CheckResult[] {
  const results: CheckResult[] = [];
  for (const key of Object.keys(env)) {
    if (covered.has(key) || !clean(env[key])) continue;
    if (ADDRESS_KEY_PATTERN.test(key)) {
      results.push(checkAddressShape(env, key, group));
    } else if (SEED_KEY_PATTERN.test(key) && !SHARED_SECRET_KEYS.has(key)) {
      results.push(checkSecretShape(env, key, group));
    }
  }
  return results;
}

/** Run all checks against an in-memory env object. */
export function runEnvDoctor(
  env: EnvValues,
  groups: EnvGroup[] = DEFAULT_GROUPS,
): DoctorReport {
  const results: CheckResult[] = [];
  const covered = new Set<string>();
  const note = (key: string) => covered.add(key);

  for (const group of groups) {
    for (const key of group.required ?? []) {
      results.push(checkRequired(env, key, group.name));
      note(key);
    }
    for (const key of group.addresses ?? []) {
      results.push(checkAddressShape(env, key, group.name));
      note(key);
    }
    for (const key of group.optionalAddresses ?? []) {
      const check = checkOptional(
        env,
        key,
        group.name,
        isStellarAddress,
        "valid address shape",
        "must be a Stellar address (G..., 56 chars)",
      );
      if (check) {
        results.push(check);
        note(key);
      }
    }
    for (const key of group.secrets ?? []) {
      results.push(checkSecretShape(env, key, group.name));
      note(key);
    }
    for (const key of group.optionalSecrets ?? []) {
      const check = checkOptional(
        env,
        key,
        group.name,
        isStellarSecret,
        "valid secret shape",
        "must be a Stellar secret seed (S..., 56 chars)",
      );
      if (check) {
        results.push(check);
        note(key);
      }
    }
    for (const key of group.optionalContractIds ?? []) {
      const check = checkOptional(
        env,
        key,
        group.name,
        isContractId,
        "valid contract id shape",
        "must be a Soroban contract id (C..., 56 chars)",
      );
      if (check) {
        results.push(check);
        note(key);
      }
    }
    for (const key of group.sharedSecrets ?? []) {
      results.push(checkSharedSecret(env, key, group.name));
      note(key);
    }
    if (group.requiredAny?.length) {
      results.push(checkOneOf(env, group.requiredAny, group.name));
      for (const key of group.requiredAny) note(key);
    }
  }

  // Network consistency for the web app pair and, when present, the
  // worker/script pair (STELLAR_NETWORK selects local/testnet for tooling).
  results.push(
    ...networkResults(
      env.NEXT_PUBLIC_STELLAR_NETWORK,
      env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE,
      "web",
    ),
  );
  if (clean(env.STELLAR_NETWORK) || clean(env.STELLAR_NETWORK_PASSPHRASE)) {
    results.push(
      ...networkResults(env.STELLAR_NETWORK, env.STELLAR_NETWORK_PASSPHRASE, "workers"),
    );
  }

  results.push(...crossCheckSlots(env, covered, "cross-check"));

  const failures = results.filter((r) => r.severity === "fail").length;
  const warnings = results.filter((r) => r.severity === "warn").length;
  const passes = results.filter((r) => r.severity === "pass").length;
  return { results, failures, warnings, passes, ok: failures === 0 };
}

function networkResults(
  network: string | undefined,
  passphrase: string | undefined,
  group: string,
): CheckResult[] {
  const problem = validateNetworkPassphrase(network, passphrase);
  if (!problem) {
    const net = clean(network).toLowerCase();
    return [
      result(group, "STELLAR_NETWORK", "pass", net),
      result(group, "STELLAR_NETWORK_PASSPHRASE", "pass", "matches network"),
    ];
  }
  const net = clean(network).toLowerCase();
  const unknownNetwork = !net || !NETWORK_PASSPHRASES[net];
  const key = unknownNetwork ? "STELLAR_NETWORK" : "STELLAR_NETWORK_PASSPHRASE";
  return [result(group, key, "fail", problem)];
}

// -----------------------------------------------------------------------------
// Dotenv parsing and rendering
// -----------------------------------------------------------------------------

/** Parse a dotenv body into a plain record. Later definitions win. */
export function parseDotenv(content: string): EnvValues {
  const env: EnvValues = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/** Render a report as a pass/warn/fail table. Never prints values. */
export function formatDoctorReport(report: DoctorReport): string {
  const label: Record<CheckSeverity, string> = { pass: "PASS", warn: "WARN", fail: "FAIL" };
  const header = ["GROUP", "KEY", "STATUS", "DETAIL"];
  const rows = report.results.map((c) => [c.group, c.label, label[c.severity], c.message]);
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  const formatRow = (r: string[]) =>
    r.map((cell, i) => cell.padEnd(widths[i])).join("  ").replace(/\s+$/, "");
  const lines = [formatRow(header), widths.map((w) => "-".repeat(w)).join("  ")];
  for (const r of rows) lines.push(formatRow(r));
  lines.push("");
  lines.push(
    `[doctor] ${report.failures} failure(s), ${report.warnings} warning(s), ${report.passes} pass(es)`,
  );
  return lines.join("\n");
}

export function hasFailures(report: DoctorReport): boolean {
  return !report.ok;
}
