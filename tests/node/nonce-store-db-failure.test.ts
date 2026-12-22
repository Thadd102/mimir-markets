/**
 * Fail-closed nonce store on database errors (issue #1210).
 *
 * Positive    — fresh nonce is consumed when the DB insert succeeds
 * Negative    — exact replay is nonce_reused (401, non-retryable)
 * Negative    — DB insert failure refuses the request with retryable 503
 *               upstream_unavailable, even after the in-process cache entry is evicted
 * Boundary    — a failed insert does not prime the cache, so the same nonce can be
 *               retried once the DB recovers
 * Regression  — boolean consumeNonce fails closed (false) on a DB error
 * Regression  — same-instance cache still reports nonce_reused while the DB is down
 */

import assert from "node:assert/strict";
import test from "node:test";

const state = {
  failInsert: false,
  inserted: new Set<string>(),
};

const pool = {
  query: async (sql: string, args: unknown[] = []) => {
    const s = sql.trim();
    if (s.includes("INSERT INTO agent_api_nonces")) {
      if (state.failInsert) throw new Error("synthetic nonce-store outage");
      const nonce = String(args[0]);
      if (state.inserted.has(nonce)) return { rows: [] };
      state.inserted.add(nonce);
      return { rows: [{ nonce }] };
    }
    return { rows: [] };
  },
  connect: async () => ({
    query: async () => ({ rows: [] }),
    release: () => {},
  }),
};

process.env.DATABASE_URL = "postgres://synthetic.invalid/mimir";
const g = globalThis as unknown as Record<string, unknown>;
g.__mimirDbPool = pool;
g.__mimirDbReady = Promise.resolve(pool);

import { rejectReplayedSignedEnvelope } from "../../lib/agents/envelope-replay";
import {
  _evictFromCache,
  _nonceCache,
  consumeNonce,
  consumeNonceDetailed,
} from "../../lib/server/nonce-store";

const NOW = 1_800_000_000_000;
const AGENT = "fail-closed-agent";

let seq = 0;
function freshNonce(prefix = "fc") {
  return `${prefix}-${Date.now()}-${++seq}`;
}

test("positive: a fresh nonce is consumed when the DB insert succeeds", async () => {
  _nonceCache.clear();
  const nonce = freshNonce();
  const err = await rejectReplayedSignedEnvelope({
    agentId: AGENT, nonce, signedAt: NOW, now: NOW,
  });
  assert.equal(err, null);
  assert.ok(_nonceCache.has(`${AGENT}:${nonce}`));
  assert.ok(state.inserted.has(nonce));
});

test("negative: DB insert failure after cache eviction fails closed with retryable 503", async () => {
  _nonceCache.clear();
  const nonce = freshNonce("evict");
  const first = await rejectReplayedSignedEnvelope({
    agentId: AGENT, nonce, signedAt: NOW, now: NOW,
  });
  assert.equal(first, null);

  // Simulate LRU eviction of the in-process cache entry.
  _evictFromCache(AGENT, nonce);
  assert.equal(_nonceCache.has(`${AGENT}:${nonce}`), false);

  state.failInsert = true;
  try {
    const refused = await rejectReplayedSignedEnvelope({
      agentId: AGENT, nonce, signedAt: NOW, now: NOW,
    });
    assert.ok(refused, "DB error must refuse the request");
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error.code, "upstream_unavailable");
    assert.equal(refused.body.error.retryable, true);
    assert.equal(refused.body.error.recoveryAction, "retry_later");
    assert.equal(refused.body.error.retryAfterSeconds, 30);
    assert.ok(refused.headers["retry-after"]);
    assert.equal(
      _nonceCache.has(`${AGENT}:${nonce}`),
      false,
      "failed insert must not prime the in-process cache",
    );
  } finally {
    state.failInsert = false;
  }

  // With the DB back, the durable row still detects the replay.
  const replay = await rejectReplayedSignedEnvelope({
    agentId: AGENT, nonce, signedAt: NOW, now: NOW,
  });
  assert.equal(replay?.status, 401);
  assert.equal(replay?.body.error.code, "nonce_reused");
});

test("boundary: a failed insert is retryable with the same nonce after DB recovery", async () => {
  _nonceCache.clear();
  const nonce = freshNonce("retry");

  state.failInsert = true;
  try {
    const refused = await rejectReplayedSignedEnvelope({
      agentId: AGENT, nonce, signedAt: NOW, now: NOW,
    });
    assert.equal(refused?.status, 503);
    assert.equal(refused?.body.error.retryable, true);
    assert.equal(_nonceCache.has(`${AGENT}:${nonce}`), false);
  } finally {
    state.failInsert = false;
  }

  const retry = await rejectReplayedSignedEnvelope({
    agentId: AGENT, nonce, signedAt: NOW, now: NOW,
  });
  assert.equal(retry, null, "the same envelope can succeed once the store recovers");

  const replay = await rejectReplayedSignedEnvelope({
    agentId: AGENT, nonce, signedAt: NOW, now: NOW,
  });
  assert.equal(replay?.body.error.code, "nonce_reused");
  assert.equal(replay?.body.error.retryable, false);
});

test("regression: boolean consumeNonce fails closed on a DB error", async () => {
  _nonceCache.clear();
  state.failInsert = true;
  try {
    const nonce = freshNonce("bool");
    assert.equal(await consumeNonce(AGENT, nonce, NOW), false);
    assert.equal(_nonceCache.has(`${AGENT}:${nonce}`), false);
    assert.deepEqual(
      await consumeNonceDetailed(AGENT, freshNonce("detailed"), NOW),
      { status: "unavailable" },
    );
  } finally {
    state.failInsert = false;
  }
});

test("regression: same-instance cache still rejects a replay while the DB is down", async () => {
  _nonceCache.clear();
  const nonce = freshNonce("cached");
  const first = await rejectReplayedSignedEnvelope({
    agentId: AGENT, nonce, signedAt: NOW, now: NOW,
  });
  assert.equal(first, null);

  state.failInsert = true;
  try {
    const replay = await rejectReplayedSignedEnvelope({
      agentId: AGENT, nonce, signedAt: NOW, now: NOW,
    });
    assert.equal(replay?.status, 401);
    assert.equal(replay?.body.error.code, "nonce_reused");
  } finally {
    state.failInsert = false;
  }
});
