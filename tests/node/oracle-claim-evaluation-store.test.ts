import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  claimEvaluationFingerprint,
  createClaimEvaluationStore,
} from "../../lib/oracle/claim-evaluation-store";

function mkClaim(overrides: Partial<{ id: number; deadline: number; challenger_count: number; total_pot: number }> = {}) {
  return { id: 7, deadline: 1000, challenger_count: 0, total_pot: 10, ...overrides };
}

test("fingerprint includes deadline, challenger count, and pool", () => {
  const base = mkClaim();
  assert.equal(claimEvaluationFingerprint(base), "1000|0|10");
  assert.notEqual(claimEvaluationFingerprint(base), claimEvaluationFingerprint(mkClaim({ deadline: 2000 })));
  assert.notEqual(claimEvaluationFingerprint(base), claimEvaluationFingerprint(mkClaim({ challenger_count: 1 })));
  assert.notEqual(claimEvaluationFingerprint(base), claimEvaluationFingerprint(mkClaim({ total_pot: 25 })));
});

test("skips repeat evaluation for same fingerprint and persists across restart", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-eval-"));
  const claim = mkClaim({ id: 42 });

  const a = createClaimEvaluationStore({ stateDir: dir, now: () => 111 });
  assert.equal(a.shouldEvaluate(claim), true);
  a.markEvaluated(claim);
  assert.equal(a.shouldEvaluate(claim), false);

  // Restart: new store instance reads persisted state.
  const b = createClaimEvaluationStore({ stateDir: dir, now: () => 222 });
  assert.equal(b.shouldEvaluate(claim), false);
  assert.equal(b.shouldChallenge(claim), true); // evaluated but not challenged
  assert.deepEqual(b.snapshot()["42"]?.fingerprint, "1000|0|10");
});

test("re-evaluates when fingerprint changes (deadline/challengers/pool)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-eval-"));
  const base = mkClaim({ id: 9, deadline: 100, challenger_count: 1, total_pot: 20 });
  const store = createClaimEvaluationStore({ stateDir: dir, now: () => 1 });
  store.markEvaluated(base);
  store.markChallenged(base);
  assert.equal(store.shouldEvaluate(base), false);
  assert.equal(store.shouldChallenge(base), false);

  // Deadline moved.
  assert.equal(store.shouldEvaluate(mkClaim({ ...base, deadline: 200 })), true);
  // Challenger joined.
  assert.equal(store.shouldChallenge(mkClaim({ ...base, challenger_count: 2 })), true);
  // Pool changed (odds/stakes changed).
  const poolChanged = mkClaim({ ...base, total_pot: 35 });
  assert.equal(store.shouldEvaluate(poolChanged), true);
  assert.equal(store.shouldChallenge(poolChanged), true);

  // Marking the changed fingerprint replaces stale state.
  store.markEvaluated(poolChanged);
  const reloaded = createClaimEvaluationStore({ stateDir: dir });
  assert.equal(reloaded.shouldEvaluate(poolChanged), false);
  assert.equal(reloaded.shouldEvaluate(base), true);
});

test("prunes entries that leave the challengeable window and stays bounded", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-eval-"));
  const store = createClaimEvaluationStore({ stateDir: dir, now: () => 5, maxEntries: 2 });

  store.markEvaluated(mkClaim({ id: 1 }));
  store.markEvaluated(mkClaim({ id: 2 }));
  store.markEvaluated(mkClaim({ id: 3 })); // exceeds maxEntries

  // Bounded: oldest activity evicted.
  assert.equal(store.size(), 2);
  assert.equal(store.shouldEvaluate(mkClaim({ id: 1 })), true);
  assert.equal(store.shouldEvaluate(mkClaim({ id: 3 })), false);

  // Prune claims no longer challengeable.
  const removed = store.prune(new Set([3]));
  assert.equal(removed, 1);
  assert.equal(store.size(), 1);
  assert.equal(store.shouldEvaluate(mkClaim({ id: 2 })), true);

  // Pruned state persisted.
  const reloaded = createClaimEvaluationStore({ stateDir: dir });
  assert.deepEqual(Object.keys(reloaded.snapshot()), ["3"]);
});

test("corrupt or missing state is ignored (restart recovery boundary)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-eval-"));
  const file = path.join(dir, "oracle-claim-evaluations.json");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, "{not json", "utf8");

  const store = createClaimEvaluationStore({ stateDir: dir });
  const claim = mkClaim({ id: 5 });
  assert.equal(store.shouldEvaluate(claim), true); // falls back to empty
  store.markEvaluated(claim);
  assert.equal(store.shouldEvaluate(claim), false);

  // Bad shape also ignored.
  fs.writeFileSync(file, JSON.stringify({ version: 99, entries: { x: 1 } }), "utf8");
  const store2 = createClaimEvaluationStore({ stateDir: dir });
  assert.equal(store2.size(), 0);
});
