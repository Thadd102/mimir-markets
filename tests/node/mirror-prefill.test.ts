import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PER_MARKET_USDC,
  parseMirrorPrefill,
  resolvePerMarketCap,
} from "../../lib/mirror-prefill";

describe("resolvePerMarketCap", () => {
  it("parses valid integer and up to 7-decimal USDC caps", () => {
    assert.equal(resolvePerMarketCap("5"), 5);
    assert.equal(resolvePerMarketCap("  2.50  "), 2.5);
    assert.equal(resolvePerMarketCap("1.1234567"), 1.1234567);
    assert.equal(resolvePerMarketCap(10), 10);
    assert.equal(resolvePerMarketCap(0.01), 0.01);
  });

  it("rejects exponent notation and falls back to DEFAULT_PER_MARKET_USDC", () => {
    for (const bad of ["1e2", "1E2", "1.5e1", "2e+0", "1e-2", 1e21, 1e-8]) {
      assert.equal(
        resolvePerMarketCap(bad),
        DEFAULT_PER_MARKET_USDC,
        `expected exponent input ${String(bad)} to fall back`,
      );
    }
  });

  it("rejects more than seven fraction digits and falls back to DEFAULT_PER_MARKET_USDC", () => {
    for (const bad of ["1.12345678", "0.00000001", "2.00000000", 1.12345678]) {
      assert.equal(
        resolvePerMarketCap(bad),
        DEFAULT_PER_MARKET_USDC,
        `expected >7-decimal input ${String(bad)} to fall back`,
      );
    }
  });

  it("falls back to DEFAULT_PER_MARKET_USDC for non-positive or malformed inputs", () => {
    for (const bad of [
      0,
      "0",
      "0.0000000",
      -1,
      "-5",
      "+5",
      "0x10",
      ".5",
      "5.",
      "NaN",
      "Infinity",
      "",
      "   ",
      null,
      undefined,
      {},
    ]) {
      assert.equal(
        resolvePerMarketCap(bad),
        DEFAULT_PER_MARKET_USDC,
        `expected invalid input ${String(bad)} to fall back`,
      );
    }
  });
});

describe("parseMirrorPrefill", () => {
  it("parses valid sides and exact 7-decimal USDC amounts", () => {
    assert.deepEqual(parseMirrorPrefill({ side: "yes", amount: "1.25" }, 5), {
      side: "yes",
      amount: 1.25,
    });
    assert.deepEqual(
      parseMirrorPrefill({ side: "NO", amount: "0.1234567" }, 5),
      {
        side: "no",
        amount: 0.1234567,
      },
    );
    assert.deepEqual(parseMirrorPrefill({ side: "true", amount: 2 }, 5), {
      side: "yes",
      amount: 2,
    });
    assert.deepEqual(parseMirrorPrefill({ side: "0", amount: " 1.5000000 " }, 5), {
      side: "no",
      amount: 1.5,
    });
  });

  it("rejects exponent notation instead of passing through Number", () => {
    for (const bad of ["1e2", "1E2", "1.5e1", "1e-1", "2e+0", 1e21, 1e-8]) {
      assert.deepEqual(
        parseMirrorPrefill({ side: "yes", amount: bad }, 100),
        { side: "yes" },
        `expected exponent amount ${String(bad)} to be dropped`,
      );
    }
  });

  it("rejects more than seven fraction digits", () => {
    for (const bad of ["1.12345678", "0.01000001", "2.00000000", 1.12345678]) {
      assert.deepEqual(
        parseMirrorPrefill({ side: "yes", amount: bad }, 10),
        { side: "yes" },
        `expected >7-decimal amount ${String(bad)} to be dropped`,
      );
    }
  });

  it("clamps against the per-market cap in atomic units without rounding up past the cap", () => {
    // Amount exceeds a 7-decimal cap: clamped exactly to cap without 2-decimal rounding up.
    assert.deepEqual(
      parseMirrorPrefill({ side: "yes", amount: "5" }, "1.9999999"),
      { side: "yes", amount: 1.9999999 },
    );

    // Amount exceeds cap by 1 atomic unit (1e-7 USDC): clamped to cap.
    assert.deepEqual(
      parseMirrorPrefill({ side: "no", amount: "1.5000001" }, "1.5000000"),
      { side: "no", amount: 1.5 },
    );

    // Invalid cap (exponent notation) falls back to DEFAULT_PER_MARKET_USDC (2).
    assert.deepEqual(
      parseMirrorPrefill({ side: "yes", amount: "10" }, "1e5"),
      { side: "yes", amount: DEFAULT_PER_MARKET_USDC },
    );
  });

  it("enforces the 0.01 USDC minimum boundary in atomic units", () => {
    // 1 atomic unit below 0.01 USDC is dropped.
    assert.deepEqual(
      parseMirrorPrefill({ side: "yes", amount: "0.0099999" }, 5),
      { side: "yes" },
    );

    // Exactly 0.01 USDC is accepted.
    assert.deepEqual(
      parseMirrorPrefill({ side: "yes", amount: "0.01" }, 5),
      { side: "yes", amount: 0.01 },
    );

    // Cap below 0.01 USDC clamps the amount below minimum, so amount is dropped.
    assert.deepEqual(
      parseMirrorPrefill({ side: "yes", amount: "1" }, "0.005"),
      { side: "yes" },
    );
  });

  it("drops invalid sides and malformed amounts", () => {
    assert.deepEqual(
      parseMirrorPrefill({ side: "maybe", amount: "0x10" }, 5),
      {},
    );
    assert.deepEqual(
      parseMirrorPrefill({ side: null, amount: "-1" }, 5),
      {},
    );
    assert.deepEqual(
      parseMirrorPrefill({ side: undefined, amount: "+1.5" }, 5),
      {},
    );
  });
});
