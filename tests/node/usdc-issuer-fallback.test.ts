import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { TESTNET_NETWORK_PASSPHRASE } from "../../lib/stellar";
import { TESTNET_USDC_ISSUER, resolveUsdcIssuer } from "../../lib/usdc";

const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";
const MAINNET_USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const CUSTOM_PASSPHRASE = "Standalone Network ; February 2017";
const CUSTOM_ISSUER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => void,
): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test("testnet passphrase falls back to built-in testnet USDC issuer when unset", () => {
  withEnv(
    {
      NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: undefined,
      NEXT_PUBLIC_STELLAR_USDC_ISSUER: undefined,
    },
    () => {
      assert.equal(resolveUsdcIssuer(), TESTNET_USDC_ISSUER);
    },
  );

  withEnv(
    {
      NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: TESTNET_NETWORK_PASSPHRASE,
      NEXT_PUBLIC_STELLAR_USDC_ISSUER: "   ",
    },
    () => {
      assert.equal(resolveUsdcIssuer(), TESTNET_USDC_ISSUER);
    },
  );
});

test("testnet passphrase honors explicit USDC issuer override", () => {
  withEnv(
    {
      NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: TESTNET_NETWORK_PASSPHRASE,
      NEXT_PUBLIC_STELLAR_USDC_ISSUER: CUSTOM_ISSUER,
    },
    () => {
      assert.equal(resolveUsdcIssuer(), CUSTOM_ISSUER);
    },
  );
});

test("mainnet passphrase refuses testnet USDC issuer fallback when unset", () => {
  withEnv(
    {
      NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: MAINNET_PASSPHRASE,
      NEXT_PUBLIC_STELLAR_USDC_ISSUER: undefined,
    },
    () => {
      assert.throws(
        () => resolveUsdcIssuer(),
        /NEXT_PUBLIC_STELLAR_USDC_ISSUER is required for non-testnet network passphrase/,
      );
    },
  );

  assert.throws(
    () =>
      resolveUsdcIssuer({
        issuer: "   ",
        networkPassphrase: MAINNET_PASSPHRASE,
      }),
    /NEXT_PUBLIC_STELLAR_USDC_ISSUER is required for non-testnet network passphrase/,
  );
});

test("mainnet passphrase accepts explicit USDC issuer", () => {
  withEnv(
    {
      NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: MAINNET_PASSPHRASE,
      NEXT_PUBLIC_STELLAR_USDC_ISSUER: MAINNET_USDC_ISSUER,
    },
    () => {
      assert.equal(resolveUsdcIssuer(), MAINNET_USDC_ISSUER);
    },
  );
});

test("custom passphrases refuse testnet USDC issuer fallback when unset and accept explicit issuer", () => {
  for (const passphrase of [CUSTOM_PASSPHRASE, "Custom Private Network ; 2026"]) {
    withEnv(
      {
        NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: passphrase,
        NEXT_PUBLIC_STELLAR_USDC_ISSUER: undefined,
      },
      () => {
        assert.throws(
          () => resolveUsdcIssuer(),
          /NEXT_PUBLIC_STELLAR_USDC_ISSUER is required for non-testnet network passphrase/,
        );
      },
    );

    withEnv(
      {
        NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: passphrase,
        NEXT_PUBLIC_STELLAR_USDC_ISSUER: CUSTOM_ISSUER,
      },
      () => {
        assert.equal(resolveUsdcIssuer(), CUSTOM_ISSUER);
      },
    );
  }
});

test("module initialization enforces explicit issuer on non-testnet networks", () => {
  const baseEnv: NodeJS.ProcessEnv = { ...process.env };
  delete baseEnv.NEXT_PUBLIC_STELLAR_USDC_ISSUER;
  delete baseEnv.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE;

  // Testnet default succeeds on import
  const testnetOut = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'import("./lib/usdc.ts").then((m) => process.stdout.write(m.USDC_ISSUER))',
    ],
    { env: baseEnv, encoding: "utf8" },
  );
  assert.equal(testnetOut, TESTNET_USDC_ISSUER);

  // Mainnet without explicit issuer fails on import
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          'import("./lib/usdc.ts").then((m) => process.stdout.write(m.USDC_ISSUER))',
        ],
        {
          env: {
            ...baseEnv,
            NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: MAINNET_PASSPHRASE,
          },
          encoding: "utf8",
          stdio: "pipe",
        },
      ),
    /NEXT_PUBLIC_STELLAR_USDC_ISSUER is required for non-testnet network passphrase/,
  );

  // Mainnet with explicit issuer succeeds on import
  const mainnetOut = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'import("./lib/usdc.ts").then((m) => process.stdout.write(m.USDC_ISSUER))',
    ],
    {
      env: {
        ...baseEnv,
        NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: MAINNET_PASSPHRASE,
        NEXT_PUBLIC_STELLAR_USDC_ISSUER: MAINNET_USDC_ISSUER,
      },
      encoding: "utf8",
    },
  );
  assert.equal(mainnetOut, MAINNET_USDC_ISSUER);
});
