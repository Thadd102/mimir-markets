import assert from "node:assert/strict";
import test from "node:test";

import {
  CONTRACT_MAX_CHALLENGERS,
  DEFAULT_MAX_CHALLENGERS_FALLBACK,
  parseMaxChallengers,
} from "../../lib/market-creator/max-challengers";

test("parseMaxChallengers returns the fallback value when input is unset or blank", () => {
  assert.equal(parseMaxChallengers(), DEFAULT_MAX_CHALLENGERS_FALLBACK);
  assert.equal(parseMaxChallengers({ raw: undefined }), DEFAULT_MAX_CHALLENGERS_FALLBACK);
  assert.equal(parseMaxChallengers({ raw: null }), DEFAULT_MAX_CHALLENGERS_FALLBACK);
  assert.equal(parseMaxChallengers({ raw: "" }), DEFAULT_MAX_CHALLENGERS_FALLBACK);
  assert.equal(parseMaxChallengers({ raw: "   \t\n  " }), DEFAULT_MAX_CHALLENGERS_FALLBACK);
});

test("parseMaxChallengers uses a custom defaultValue fallback when unset", () => {
  assert.equal(
    parseMaxChallengers({ raw: undefined, defaultValue: 25 }),
    25,
  );
  assert.equal(
    parseMaxChallengers({ raw: "", defaultValue: CONTRACT_MAX_CHALLENGERS }),
    CONTRACT_MAX_CHALLENGERS,
  );
});

test("parseMaxChallengers accepts valid integers within [1, CONTRACT_MAX_CHALLENGERS]", () => {
  assert.equal(parseMaxChallengers({ raw: "1" }), 1);
  assert.equal(parseMaxChallengers({ raw: "10" }), 10);
  assert.equal(parseMaxChallengers({ raw: " 42 " }), 42);
  assert.equal(
    parseMaxChallengers({ raw: String(CONTRACT_MAX_CHALLENGERS) }),
    CONTRACT_MAX_CHALLENGERS,
  );
});

test("parseMaxChallengers rejects malformed inputs with an actionable error", () => {
  const malformedInputs = [
    "abc",
    "10.5",
    "-5",
    "1e2",
    "0x10",
    "10px",
    "NaN",
    "Infinity",
  ];

  for (const raw of malformedInputs) {
    assert.throws(
      () => parseMaxChallengers({ raw }),
      (err: unknown) => {
        assert(err instanceof Error);
        assert.match(err.message, /MARKET_CREATOR_MAX_CHALLENGERS/);
        assert.match(err.message, new RegExp(`between 1 and ${CONTRACT_MAX_CHALLENGERS}`));
        return true;
      },
      `expected malformed input ${JSON.stringify(raw)} to throw`,
    );
  }
});

test("parseMaxChallengers rejects zero", () => {
  for (const raw of ["0", " 0 ", "00"]) {
    assert.throws(
      () => parseMaxChallengers({ raw }),
      (err: unknown) => {
        assert(err instanceof Error);
        assert.match(err.message, /MARKET_CREATOR_MAX_CHALLENGERS/);
        assert.match(err.message, new RegExp(`between 1 and ${CONTRACT_MAX_CHALLENGERS}`));
        return true;
      },
      `expected zero input ${JSON.stringify(raw)} to throw`,
    );
  }
});

test("parseMaxChallengers rejects values above CONTRACT_MAX_CHALLENGERS", () => {
  const aboveCapInputs = [
    String(CONTRACT_MAX_CHALLENGERS + 1),
    String(CONTRACT_MAX_CHALLENGERS * 10),
    "999999",
  ];

  for (const raw of aboveCapInputs) {
    assert.throws(
      () => parseMaxChallengers({ raw }),
      (err: unknown) => {
        assert(err instanceof Error);
        assert.match(err.message, /MARKET_CREATOR_MAX_CHALLENGERS/);
        assert.match(err.message, new RegExp(`between 1 and ${CONTRACT_MAX_CHALLENGERS}`));
        return true;
      },
      `expected above-cap input ${JSON.stringify(raw)} to throw`,
    );
  }
});

test("parseMaxChallengers respects custom contractMax and envName in errors", () => {
  assert.equal(parseMaxChallengers({ raw: "20", contractMax: 20 }), 20);

  assert.throws(
    () =>
      parseMaxChallengers({
        raw: "21",
        contractMax: 20,
        envName: "CUSTOM_MAX_CHALLENGERS",
      }),
    /Invalid CUSTOM_MAX_CHALLENGERS "21": must be an integer between 1 and 20\./,
  );
});

test("parseMaxChallengers validates contractMax and defaultValue options", () => {
  assert.throws(
    () => parseMaxChallengers({ contractMax: 0 }),
    /Invalid contract max challengers \(0\): must be a positive integer\./,
  );
  assert.throws(
    () => parseMaxChallengers({ contractMax: 10.5 }),
    /Invalid contract max challengers \(10\.5\): must be a positive integer\./,
  );
  assert.throws(
    () => parseMaxChallengers({ defaultValue: 0 }),
    new RegExp(
      `Invalid default max challengers \\(0\\): must be an integer between 1 and ${CONTRACT_MAX_CHALLENGERS}\\.`,
    ),
  );
  assert.throws(
    () => parseMaxChallengers({ defaultValue: CONTRACT_MAX_CHALLENGERS + 1 }),
    new RegExp(
      `Invalid default max challengers \\(${CONTRACT_MAX_CHALLENGERS + 1}\\): must be an integer between 1 and ${CONTRACT_MAX_CHALLENGERS}\\.`,
    ),
  );
});
