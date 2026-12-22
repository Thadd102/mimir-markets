import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_REASONING_CURSOR_EVENT_ID_LENGTH,
  MAX_REASONING_CURSOR_RAW_LENGTH,
  decodeReasoningCursor,
  encodeReasoningCursor,
} from "../../lib/reasoning-cursor";

/** Build a raw cursor from an arbitrary payload, bypassing the encoder. */
function rawCursor(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), "utf-8").toString("base64url");
}

test("round-trips a typical cursor", () => {
  const cursor = { createdAt: 1_766_000_000, eventId: "42:oracle-alpha:pre_stake:0" };
  assert.deepEqual(decodeReasoningCursor(encodeReasoningCursor(cursor)), cursor);
});

test("round-trips boundary values", () => {
  for (const cursor of [
    { createdAt: 0, eventId: "x" },
    { createdAt: Number.MAX_SAFE_INTEGER, eventId: "e".repeat(MAX_REASONING_CURSOR_EVENT_ID_LENGTH) },
    { createdAt: 5, eventId: "1:agent:reply:3 \"quoted\" ✓" },
  ]) {
    assert.deepEqual(decodeReasoningCursor(encodeReasoningCursor(cursor)), cursor);
  }
});

test("encoded cursor is URL-safe", () => {
  const raw = encodeReasoningCursor({ createdAt: 1, eventId: "?>?>?>~~~" });
  assert.match(raw, /^[A-Za-z0-9_-]+$/);
});

test("returns null for missing input", () => {
  assert.equal(decodeReasoningCursor(null), null);
  assert.equal(decodeReasoningCursor(undefined), null);
  assert.equal(decodeReasoningCursor(""), null);
});

test("rejects negative createdAt", () => {
  assert.equal(decodeReasoningCursor(rawCursor({ v: 1, t: -1, e: "a" })), null);
  assert.equal(decodeReasoningCursor(rawCursor({ v: 1, t: -1_766_000_000, e: "a" })), null);
});

test("rejects non-integer and unsafe createdAt", () => {
  for (const t of [1.5, 0.0001, Number.MAX_SAFE_INTEGER + 2, 1e300, "1766000000", null, true]) {
    assert.equal(decodeReasoningCursor(rawCursor({ v: 1, t, e: "a" })), null, `t=${String(t)}`);
  }
});

test("rejects event ids above the documented length", () => {
  const atLimit = "e".repeat(MAX_REASONING_CURSOR_EVENT_ID_LENGTH);
  assert.deepEqual(decodeReasoningCursor(rawCursor({ v: 1, t: 1, e: atLimit })), {
    createdAt: 1,
    eventId: atLimit,
  });
  assert.equal(decodeReasoningCursor(rawCursor({ v: 1, t: 1, e: atLimit + "e" })), null);
});

test("rejects empty or non-string event ids", () => {
  for (const e of ["", 7, null, ["a"], { id: "a" }]) {
    assert.equal(decodeReasoningCursor(rawCursor({ v: 1, t: 1, e })), null);
  }
});

test("rejects oversized raw cursors before decoding", () => {
  assert.equal(decodeReasoningCursor("A".repeat(MAX_REASONING_CURSOR_RAW_LENGTH + 1)), null);
});

test("rejects tampered cursors", () => {
  const good = encodeReasoningCursor({ createdAt: 100, eventId: "1:a:preflight:0" });
  // Wrong or missing version.
  assert.equal(decodeReasoningCursor(rawCursor({ v: 2, t: 100, e: "x" })), null);
  assert.equal(decodeReasoningCursor(rawCursor({ t: 100, e: "x" })), null);
  // Not JSON / not an object.
  assert.equal(decodeReasoningCursor(Buffer.from("not json").toString("base64url")), null);
  assert.equal(decodeReasoningCursor(rawCursor([1, 100, "x"])), null);
  assert.equal(decodeReasoningCursor(rawCursor(null)), null);
  // Truncated payload.
  assert.equal(decodeReasoningCursor(good.slice(0, good.length - 6)), null);
  // Flipping createdAt negative in an otherwise valid payload.
  const decoded = JSON.parse(Buffer.from(good, "base64url").toString("utf-8"));
  assert.equal(decodeReasoningCursor(rawCursor({ ...decoded, t: -decoded.t })), null);
});
