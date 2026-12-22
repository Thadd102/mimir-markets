/**
 * tests/node/traders-dry-run.test.ts
 *
 * Focused coverage for strict TRADER_DRY_RUN parsing, startup mode formatting,
 * and fail-closed startup rejection of unrecognized dry-run values.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { describeTraderMode, parseTraderDryRun } from "../../agents/traders/policy";

test("parseTraderDryRun: accepts documented off spellings as live mode (false)", () => {
  assert.equal(parseTraderDryRun(undefined), false);
  assert.equal(parseTraderDryRun(""), false);
  assert.equal(parseTraderDryRun("0"), false);
});

test("parseTraderDryRun: accepts documented on spelling as dry-run mode (true)", () => {
  assert.equal(parseTraderDryRun("1"), true);
});

test("parseTraderDryRun: rejects unrecognized values instead of silently trading live", () => {
  const rejected = [
    "true",
    "TRUE",
    "false",
    "FALSE",
    "yes",
    "no",
    "on",
    "off",
    "2",
    "00",
    "01",
    " 1 ",
    " 0 ",
    "   ",
  ];

  for (const value of rejected) {
    assert.throws(
      () => parseTraderDryRun(value),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Invalid TRADER_DRY_RUN/);
        assert.match(err.message, /Refusing to start/);
        return true;
      },
      `expected TRADER_DRY_RUN=${JSON.stringify(value)} to be rejected`,
    );
  }
});

test("describeTraderMode: returns distinct startup mode labels for dry-run and live", () => {
  assert.match(describeTraderMode(true), /DRY RUN/i);
  assert.match(describeTraderMode(false), /LIVE/i);
});

test("agents/traders/index.ts wires TRADER_DRY_RUN through parseTraderDryRun and logs effective mode at startup", () => {
  const source = fs.readFileSync(path.resolve("agents/traders/index.ts"), "utf8");
  assert.match(source, /parseTraderDryRun\(process\.env\.TRADER_DRY_RUN\)/);
  assert.match(source, /describeTraderMode\(DRY_RUN\)/);
});
