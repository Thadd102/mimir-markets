/**
 * Environment doctor coverage: shape validators (address/secret/contract id),
 * secret heuristics, network passphrase consistency, and the report contract
 * (statuses and key names only — never a value).
 *
 * All Stellar key material below is synthetic: fixtures are derived at runtime
 * from throwaway keypairs and character mutation, so no real credential can
 * appear in this file or in a doctor report.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  CONTRACT_ID_REGEX,
  DEFAULT_GROUPS,
  NETWORK_PASSPHRASES,
  STRICT_ADDRESS_REGEX,
  STRICT_SECRET_REGEX,
  formatDoctorReport,
  isContractId,
  isStellarAddress,
  isStellarSecret,
  looksLikeSecret,
  parseDotenv,
  runEnvDoctor,
  validateNetworkPassphrase,
} from "../../lib/env-doctor";

// ── Synthetic Stellar key fixtures ────────────────────────────────────────────

function throwawayKeypair(): Keypair {
  return Keypair.random();
}

function validSeed(): string {
  return StrKey.encodeEd25519SecretSeed(throwawayKeypair().rawSecretKey());
}

function validAddress(): string {
  return throwawayKeypair().publicKey();
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function filler(length: number): string {
  return BASE32_ALPHABET.repeat(Math.ceil(length / BASE32_ALPHABET.length)).slice(
    0,
    length,
  );
}

function validContractId(): string {
  return `C${filler(55)}`;
}

/** A long opaque blob that should be treated as a secret by the heuristic. */
function opaqueBlob(length = 48): string {
  return filler(length).toLowerCase() + "=/+";
}

// ── Address shape validator ──────────────────────────────────────────────────

test("isStellarAddress accepts real Stellar public keys", () => {
  const address = validAddress();
  assert.equal(address.length, 56);
  assert.ok(isStellarAddress(address));
});

test("isStellarAddress rejects near-miss addresses", () => {
  const address = validAddress();
  assert.equal(isStellarAddress(undefined), false);
  assert.equal(isStellarAddress(""), false);
  assert.equal(isStellarAddress("   "), false);
  // Wrong version byte.
  assert.equal(isStellarAddress(`S${address.slice(1)}`), false);
  assert.equal(isStellarAddress(`C${address.slice(1)}`), false);
  // Length near misses (55 and 57 characters).
  assert.equal(isStellarAddress(address.slice(0, 55)), false);
  assert.equal(isStellarAddress(`${address}A`), false);
  // Characters outside the strkey base32 alphabet.
  const withZero = `${address.slice(0, 10)}0${address.slice(11)}`;
  const withOne = `${address.slice(0, 10)}1${address.slice(11)}`;
  const withEight = `${address.slice(0, 10)}8${address.slice(11)}`;
  const lowercased = address.toLowerCase();
  assert.equal(isStellarAddress(withZero), false);
  assert.equal(isStellarAddress(withOne), false);
  assert.equal(isStellarAddress(withEight), false);
  assert.equal(isStellarAddress(lowercased), false);
});

test("isStellarAddress trims surrounding whitespace", () => {
  const address = validAddress();
  assert.ok(isStellarAddress(`  ${address} \t`));
});

test("STRICT_ADDRESS_REGEX matches exactly the 56-char G strkey shape", () => {
  const address = validAddress();
  assert.ok(STRICT_ADDRESS_REGEX.test(address));
  assert.equal(STRICT_ADDRESS_REGEX.source.endsWith("[A-Z2-7]{55}$"), true);
});

// ── Secret shape validator ───────────────────────────────────────────────────

test("isStellarSecret accepts real Stellar secret seeds", () => {
  const seed = validSeed();
  assert.equal(seed.length, 56);
  assert.ok(isStellarSecret(seed));
});

test("isStellarSecret rejects near-miss seeds", () => {
  const seed = validSeed();
  assert.equal(isStellarSecret(undefined), false);
  assert.equal(isStellarSecret(""), false);
  assert.equal(isStellarSecret("   "), false);
  assert.equal(isStellarSecret(`G${seed.slice(1)}`), false);
  assert.equal(isStellarSecret(seed.slice(0, 55)), false);
  assert.equal(isStellarSecret(`${seed}A`), false);
  const withNine = `${seed.slice(0, 20)}9${seed.slice(21)}`;
  assert.equal(isStellarSecret(withNine), false);
  assert.equal(isStellarSecret(seed.toLowerCase()), false);
});

test("isStellarSecret trims surrounding whitespace", () => {
  assert.ok(isStellarSecret(`\t${validSeed()}  `));
});

test("STRICT_SECRET_REGEX matches exactly the 56-char S strkey shape", () => {
  assert.ok(STRICT_SECRET_REGEX.test(validSeed()));
  assert.equal(STRICT_SECRET_REGEX.source.endsWith("[A-Z2-7]{55}$"), true);
});

test("isContractId accepts C strkeys and rejects seeds/addresses", () => {
  assert.ok(isContractId(validContractId()));
  assert.ok(CONTRACT_ID_REGEX.test(validContractId()));
  assert.equal(isContractId(validSeed()), false);
  assert.equal(isContractId(validAddress()), false);
  assert.equal(isContractId(undefined), false);
});

// ── Secret heuristic ─────────────────────────────────────────────────────────

test("looksLikeSecret flags seeds and long opaque blobs", () => {
  assert.equal(looksLikeSecret(validSeed()), true);
  assert.equal(looksLikeSecret(opaqueBlob()), true);
  assert.equal(looksLikeSecret(`  ${opaqueBlob()} `), true);
});

test("looksLikeSecret leaves non-secrets alone", () => {
  assert.equal(looksLikeSecret(undefined), false);
  assert.equal(looksLikeSecret(""), false);
  assert.equal(looksLikeSecret(validAddress()), false);
  assert.equal(looksLikeSecret("short-password"), false);
  assert.equal(looksLikeSecret("a".repeat(31)), false);
  // Spaces break the opaque-blob shape even at secret length.
  assert.equal(looksLikeSecret(`${opaqueBlob().slice(0, 20)} ${opaqueBlob().slice(21)}`), false);
});

// ── Network passphrase validator ──────────────────────────────────────────────

test("validateNetworkPassphrase accepts each documented network pair", () => {
  for (const [network, passphrase] of Object.entries(NETWORK_PASSPHRASES)) {
    assert.equal(validateNetworkPassphrase(network, passphrase), null);
  }
});

test("validateNetworkPassphrase normalises case and whitespace", () => {
  assert.equal(
    validateNetworkPassphrase("  Testnet ", `  ${NETWORK_PASSPHRASES.testnet} `),
    null,
  );
});

test("validateNetworkPassphrase reports missing inputs by variable name", () => {
  assert.match(validateNetworkPassphrase(undefined, "x")!, /^STELLAR_NETWORK is not set$/);
  assert.match(
    validateNetworkPassphrase("testnet", undefined)!,
    /^STELLAR_NETWORK_PASSPHRASE is not set$/,
  );
  assert.match(validateNetworkPassphrase("", "")!, /^STELLAR_NETWORK is not set$/);
});

test("validateNetworkPassphrase rejects unknown networks by listing the choices", () => {
  const problem = validateNetworkPassphrase("futurenet", NETWORK_PASSPHRASES.testnet)!;
  assert.match(problem, /^STELLAR_NETWORK must be one of:/);
  assert.match(problem, /local/);
  assert.match(problem, /testnet/);
});

test("validateNetworkPassphrase rejects near-miss passphrases without echoing them", () => {
  const nearMisses = [
    "Test Stellar Network ; September 2015",
    "Test SDF Network ; September 2016",
    "Public Global Stellar Network ; September 2015",
    "Standalone Network ; November 2015",
  ];
  for (const passphrase of nearMisses) {
    for (const network of Object.keys(NETWORK_PASSPHRASES)) {
      const problem = validateNetworkPassphrase(network, passphrase);
      assert.equal(problem === null, passphrase === NETWORK_PASSPHRASES[network]);
      if (problem) {
        assert.match(problem, /STELLAR_NETWORK_PASSPHRASE does not match/);
        assert.equal(problem.includes(passphrase), false);
      }
    }
  }
});

// ── Full doctor run ──────────────────────────────────────────────────────────

function passingEnv(): Record<string, string> {
  const oracle = throwawayKeypair();
  const creator = throwawayKeypair();
  return {
    NEXT_PUBLIC_STELLAR_NETWORK: "testnet",
    NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: NETWORK_PASSPHRASES.testnet,
    NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID: validContractId(),
    NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID: validContractId(),
    NEXT_PUBLIC_STELLAR_USDC_SAC_ID: validContractId(),
    NEXT_PUBLIC_STELLAR_USDC_ISSUER: validAddress(),
    ORACLE_SECRET: StrKey.encodeEd25519SecretSeed(oracle.rawSecretKey()),
    ORACLE_PUBLIC: oracle.publicKey(),
    CREATOR_SECRET: StrKey.encodeEd25519SecretSeed(creator.rawSecretKey()),
    CREATOR_PUBLIC: creator.publicKey(),
    STELLAR_DEPLOYER_SECRET: validSeed(),
    STELLAR_DEPLOYER_PUBLIC: validAddress(),
    X402_NETWORK: "stellar:testnet",
    SELLER_ADDRESS: validAddress(),
    PASS_SECRET: opaqueBlob(64),
    CRON_SECRET: opaqueBlob(64),
    GEMINI_API_KEY: opaqueBlob(40),
  };
}

test("a fully configured env passes every doctor check", () => {
  const report = runEnvDoctor(passingEnv());
  assert.equal(report.failures, 0);
  assert.equal(report.ok, true);
  assert.ok(report.passes > 0);
  assert.equal(report.results.some((r) => r.severity === "fail"), false);
});

test("DEFAULT_GROUPS check the documented env contract, not fabricated names", () => {
  const required = DEFAULT_GROUPS.flatMap((g) => [
    ...(g.required ?? []),
    ...(g.addresses ?? []),
    ...(g.secrets ?? []),
    ...(g.sharedSecrets ?? []),
    ...(g.requiredAny ?? []),
  ]);
  for (const key of required) {
    assert.match(key, /^[A-Z][A-Z0-9_]+$/);
    assert.equal(key.includes("SUPP"), false);
  }
  assert.ok(required.includes("ORACLE_SECRET"));
  assert.ok(required.includes("SELLER_ADDRESS"));
  assert.ok(required.includes("PASS_SECRET"));
});

test("runEnvDoctor fails on a missing worker secret by key name", () => {
  const env = passingEnv();
  delete env.ORACLE_SECRET;
  const report = runEnvDoctor(env);
  assert.equal(report.ok, false);
  const row = report.results.find((r) => r.label === "ORACLE_SECRET");
  assert.ok(row);
  assert.equal(row!.severity, "fail");
  assert.match(row!.message, /missing/);
});

test("runEnvDoctor fails on a near-miss seed shape without echoing the value", () => {
  const env = passingEnv();
  const malformed = `S${"A".repeat(54)}`; // 55 characters: right prefix, wrong length.
  env.CREATOR_SECRET = malformed;
  const report = runEnvDoctor(env);
  assert.equal(report.ok, false);
  const row = report.results.find((r) => r.label === "CREATOR_SECRET");
  assert.ok(row);
  assert.equal(row!.severity, "fail");
  assert.match(row!.message, /Stellar secret seed/);
  assert.equal(row!.message.includes(malformed), false);
});

test("runEnvDoctor fails when a seed is pasted into an address variable", () => {
  const env = passingEnv();
  env.SELLER_ADDRESS = validSeed();
  const report = runEnvDoctor(env);
  const row = report.results.find((r) => r.label === "SELLER_ADDRESS");
  assert.ok(row);
  assert.equal(row!.severity, "fail");
  assert.match(row!.message, /secret seed was set in an address variable/);
});

test("runEnvDoctor fails when an address is pasted into a secret variable", () => {
  const env = passingEnv();
  env.ORACLE_SECRET = validAddress();
  const report = runEnvDoctor(env);
  const row = report.results.find((r) => r.label === "ORACLE_SECRET");
  assert.ok(row);
  assert.equal(row!.severity, "fail");
  assert.match(row!.message, /public address was set in a secret variable/);
});

test("runEnvDoctor shape-checks unlisted persona and trader wallet slots", () => {
  const env = passingEnv();
  env.TRADER_MOMENTUM_SECRET = validSeed().slice(0, 55);
  env.COUNCIL_OPTIMIST_PUBLIC = `S${validAddress().slice(1)}`;
  const report = runEnvDoctor(env);
  assert.equal(report.ok, false);
  const trader = report.results.find((r) => r.label === "TRADER_MOMENTUM_SECRET");
  const council = report.results.find((r) => r.label === "COUNCIL_OPTIMIST_PUBLIC");
  assert.equal(trader!.severity, "fail");
  assert.equal(council!.severity, "fail");
});

test("runEnvDoctor fails on a passphrase that disagrees with the network", () => {
  const env = passingEnv();
  env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE = NETWORK_PASSPHRASES.local;
  const report = runEnvDoctor(env);
  const row = report.results.find((r) => r.label === "STELLAR_NETWORK_PASSPHRASE");
  assert.ok(row);
  assert.equal(row!.severity, "fail");
  assert.match(row!.message, /does not match STELLAR_NETWORK "testnet"/);
});

test("runEnvDoctor fails on an unknown network selector", () => {
  const env = passingEnv();
  env.NEXT_PUBLIC_STELLAR_NETWORK = "futurenet";
  const report = runEnvDoctor(env);
  const row = report.results.find((r) => r.label === "STELLAR_NETWORK");
  assert.ok(row);
  assert.equal(row!.severity, "fail");
  assert.match(row!.message, /must be one of:/);
});

test("runEnvDoctor honours the local network passphrase pair", () => {
  const env = passingEnv();
  env.NEXT_PUBLIC_STELLAR_NETWORK = "local";
  env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE = NETWORK_PASSPHRASES.local;
  env.STELLAR_NETWORK = "local";
  env.STELLAR_NETWORK_PASSPHRASE = NETWORK_PASSPHRASES.local;
  const report = runEnvDoctor(env);
  const rows = report.results.filter((r) => r.label === "STELLAR_NETWORK_PASSPHRASE");
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(row.severity, "pass");
});

test("runEnvDoctor fails on a missing network but reports the network row", () => {
  const env = passingEnv();
  delete env.NEXT_PUBLIC_STELLAR_NETWORK;
  delete env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE;
  const report = runEnvDoctor(env);
  const row = report.results.find((r) => r.label === "STELLAR_NETWORK");
  assert.ok(row);
  assert.equal(row!.severity, "fail");
  assert.match(row!.message, /STELLAR_NETWORK is not set/);
});

test("runEnvDoctor fails on a missing shared secret and warns on a weak one", () => {
  const weakEnv = passingEnv();
  weakEnv.PASS_SECRET = "test";
  const weak = runEnvDoctor(weakEnv);
  assert.equal(weak.ok, true);
  const weakRow = weak.results.find((r) => r.label === "PASS_SECRET");
  assert.equal(weakRow!.severity, "warn");
  assert.match(weakRow!.message, /PASS_SECRET/);

  const missingEnv = passingEnv();
  delete missingEnv.CRON_SECRET;
  const missing = runEnvDoctor(missingEnv);
  assert.equal(missing.ok, false);
  const missingRow = missing.results.find((r) => r.label === "CRON_SECRET");
  assert.equal(missingRow!.severity, "fail");
  assert.match(missingRow!.message, /CRON_SECRET is not set/);
});

// ── Output discipline: key names and statuses only ────────────────────────────

test("the rendered report never echoes a secret, seed or key value", () => {
  const env = passingEnv();
  const report = runEnvDoctor(env);
  const rendered = formatDoctorReport(report);
  assert.ok(rendered.includes("ORACLE_SECRET"));
  assert.ok(rendered.includes("PASS_SECRET"));
  const values = [
    env.ORACLE_SECRET,
    env.CREATOR_SECRET,
    env.STELLAR_DEPLOYER_SECRET,
    env.PASS_SECRET,
    env.CRON_SECRET,
    env.GEMINI_API_KEY,
  ];
  for (const value of values) {
    assert.equal(rendered.includes(value), false);
  }

  // A failing report still names only the variable.
  const brokenEnv = passingEnv();
  const leakedSeed = validSeed();
  brokenEnv.SELLER_ADDRESS = leakedSeed;
  const brokenRendered = formatDoctorReport(runEnvDoctor(brokenEnv));
  assert.ok(brokenRendered.includes("SELLER_ADDRESS"));
  assert.equal(brokenRendered.includes(leakedSeed), false);
});

test("the report table carries group, key, status and detail columns", () => {
  const rendered = formatDoctorReport(runEnvDoctor(passingEnv()));
  assert.match(rendered, /^GROUP\s+KEY\s+STATUS\s+DETAIL$/m);
  assert.match(rendered, /PASS/);
  assert.match(rendered, /\[doctor\] \d+ failure\(s\), \d+ warning\(s\), \d+ pass\(es\)$/);
});

// ── Dotenv parsing ────────────────────────────────────────────────────────────

test("parseDotenv reads comments, quotes and export prefixes", () => {
  const parsed = parseDotenv(
    [
      "# header comment",
      "",
      "NEXT_PUBLIC_STELLAR_NETWORK=testnet",
      "export STELLAR_NETWORK=local",
      `PASS_SECRET="${opaqueBlob(40)}"`,
      "X402_NETWORK='stellar:testnet'",
      "not a pair",
      "MALFORMED",
    ].join("\n"),
  );
  assert.equal(parsed.NEXT_PUBLIC_STELLAR_NETWORK, "testnet");
  assert.equal(parsed.STELLAR_NETWORK, "local");
  assert.equal(parsed.PASS_SECRET, opaqueBlob(40));
  assert.equal(parsed.X402_NETWORK, "stellar:testnet");
  assert.equal("MALFORMED" in parsed, false);
  assert.equal(Object.keys(parsed).length, 4);
});
