import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateParkedPayout,
  parkedPayoutFixture,
} from "../../lib/parked-payout";

test("positive: a connected wallet with a non-zero parked balance shows the section", () => {
  const amount = 12_345_678_901_234_567n;
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: amount }));

  assert.equal(result.visible, true);
  assert.equal(result.amount, amount);
});

test("negative: nothing parked hides the section", () => {
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: 0n }));

  assert.equal(result.visible, false);
  assert.equal(result.amount, 0n);
});

test("negative: a disconnected wallet never shows parked funds, however large", () => {
  const amount = 42_500_000n;
  const result = evaluateParkedPayout(
    parkedPayoutFixture({ address: null, withdrawable: amount }),
  );

  assert.equal(result.visible, false);
  assert.equal(result.amount, amount);
});

test("negative: a negative read is treated as zero, not a balance", () => {
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: -1n }));
  assert.equal(result.visible, false);
  assert.equal(result.amount, 0n);
});

test("boundary: one atomic unit is visible as sub-cent dust", () => {
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: 1n }));

  assert.equal(result.visible, true);
  assert.equal(result.amount, 1n);
});

test("fixture: defaults describe a connected wallet with nothing parked", () => {
  const fixture = parkedPayoutFixture();

  assert.equal(typeof fixture.address, "string");
  assert.equal(fixture.withdrawable, 0n);
  assert.equal(evaluateParkedPayout(fixture).visible, false);
});
