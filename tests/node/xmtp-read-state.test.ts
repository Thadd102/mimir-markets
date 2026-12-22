import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isThreadUnread,
  markThreadRead,
  parseReadState,
  READ_STATE_MAX_ENTRIES,
  READ_STATE_MAX_PAYLOAD_CHARS,
  serializeReadState,
  unreadBadgeLabel,
  type ReadStateMap,
} from "../../lib/xmtp/read-state";

describe("parseReadState", () => {
  it("returns an empty map for empty, nullish, or invalid JSON payloads", () => {
    assert.deepEqual(parseReadState(null), {});
    assert.deepEqual(parseReadState(undefined), {});
    assert.deepEqual(parseReadState(""), {});
    assert.deepEqual(parseReadState("{not-json"), {});
    assert.deepEqual(parseReadState("[]"), {});
    assert.deepEqual(parseReadState('"string"'), {});
    assert.deepEqual(parseReadState("123"), {});
    assert.deepEqual(parseReadState("null"), {});
  });

  it("drops malformed keys and invalid timestamps while keeping valid entries", () => {
    const raw = JSON.stringify({
      "": 100,
      validZero: 0,
      validPos: 1_700_000_000_000,
      negative: -1,
      strVal: "100",
      boolVal: true,
      nullVal: null,
      objVal: {},
    });
    assert.deepEqual(parseReadState(raw), {
      validZero: 0,
      validPos: 1_700_000_000_000,
    });
  });

  it("rejects oversized payloads exceeding READ_STATE_MAX_PAYLOAD_CHARS", () => {
    const padding = "a".repeat(READ_STATE_MAX_PAYLOAD_CHARS);
    const oversized = JSON.stringify({ [padding]: 1 });
    assert.ok(oversized.length > READ_STATE_MAX_PAYLOAD_CHARS);
    assert.deepEqual(parseReadState(oversized), {});
  });

  it("accepts a valid payload at the READ_STATE_MAX_PAYLOAD_CHARS boundary", () => {
    const base = '{"t":1}';
    const padLen = READ_STATE_MAX_PAYLOAD_CHARS - base.length;
    const atLimit = `{"t":1}${" ".repeat(padLen)}`;
    assert.equal(atLimit.length, READ_STATE_MAX_PAYLOAD_CHARS);
    assert.deepEqual(parseReadState(atLimit), { t: 1 });
  });

  it("trims over-capacity payloads to READ_STATE_MAX_ENTRIES keeping newest timestamps", () => {
    const total = READ_STATE_MAX_ENTRIES + 25;
    const input: Record<string, number> = {};
    for (let i = 0; i < total; i += 1) {
      input[`thread-${i}`] = i + 1;
    }
    const raw = JSON.stringify(input);
    assert.ok(raw.length <= READ_STATE_MAX_PAYLOAD_CHARS);

    const parsed = parseReadState(raw);
    const keys = Object.keys(parsed);
    assert.equal(keys.length, READ_STATE_MAX_ENTRIES);
    // Oldest entries (0..24) are dropped; newest (25..total-1) are kept.
    assert.equal(parsed["thread-0"], undefined);
    assert.equal(parsed["thread-24"], undefined);
    assert.equal(parsed["thread-25"], 26);
    assert.equal(parsed[`thread-${total - 1}`], total);
  });
});

describe("serializeReadState", () => {
  it("returns null for empty maps or maps with only invalid timestamps", () => {
    assert.equal(serializeReadState({}), null);
    assert.equal(
      serializeReadState({ a: -1, b: Number.NaN, c: Number.POSITIVE_INFINITY }),
      null
    );
  });

  it("caps entries at READ_STATE_MAX_ENTRIES keeping newest timestamps", () => {
    const map: ReadStateMap = {};
    for (let i = 0; i < READ_STATE_MAX_ENTRIES + 10; i += 1) {
      map[`t-${i}`] = i + 10;
    }
    const raw = serializeReadState(map);
    assert.ok(raw !== null);
    const parsed = parseReadState(raw);
    assert.equal(Object.keys(parsed).length, READ_STATE_MAX_ENTRIES);
    assert.equal(parsed["t-0"], undefined);
    assert.equal(parsed["t-9"], undefined);
    assert.equal(parsed["t-10"], 20);
  });

  it("trims oldest entries when serialized payload exceeds READ_STATE_MAX_PAYLOAD_CHARS", () => {
    const map: ReadStateMap = {};
    const keyPrefix = "k".repeat(1_000);
    for (let i = 0; i < 80; i += 1) {
      map[`${keyPrefix}-${i}`] = i + 1;
    }
    const raw = serializeReadState(map);
    assert.ok(raw !== null);
    assert.ok(raw.length <= READ_STATE_MAX_PAYLOAD_CHARS);
    const parsed = parseReadState(raw);
    assert.equal(parsed[`${keyPrefix}-79`], 80);
    assert.equal(parsed[`${keyPrefix}-0`], undefined);
  });
});

describe("markThreadRead", () => {
  it("returns the original map unchanged for an empty threadId", () => {
    const map: ReadStateMap = { a: 100 };
    assert.equal(markThreadRead(map, "", 200), map);
  });

  it("records a new thread read timestamp without mutating the input map", () => {
    const map: ReadStateMap = {};
    const next = markThreadRead(map, "thread-1", 500);
    assert.notEqual(next, map);
    assert.deepEqual(map, {});
    assert.deepEqual(next, { "thread-1": 500 });
  });

  it("allows timestamp 0 for an unseen thread and returns same reference if already 0", () => {
    const initial: ReadStateMap = {};
    const first = markThreadRead(initial, "thread-1", 0);
    assert.deepEqual(first, { "thread-1": 0 });
    assert.equal(markThreadRead(first, "thread-1", 0), first);
  });

  it("never moves the read marker backwards", () => {
    const map: ReadStateMap = { "thread-1": 1000 };
    assert.equal(markThreadRead(map, "thread-1", 500), map);
    assert.equal(markThreadRead(map, "thread-1", 1000), map);
    assert.deepEqual(markThreadRead(map, "thread-1", 1001), { "thread-1": 1001 });
  });

  it("falls back to current time for invalid or negative readAt values", () => {
    const before = Date.now();
    const fromNegative = markThreadRead({}, "t1", -50);
    const fromNaN = markThreadRead({}, "t2", Number.NaN);
    const fromInf = markThreadRead({}, "t3", Number.POSITIVE_INFINITY);
    const after = Date.now();

    for (const [id, result] of [
      ["t1", fromNegative],
      ["t2", fromNaN],
      ["t3", fromInf],
    ] as const) {
      assert.ok(result[id] >= before && result[id] <= after);
    }
  });
});

describe("isThreadUnread", () => {
  it("returns false for empty threadId or missing/non-finite latestMessageAt", () => {
    assert.equal(isThreadUnread({}, "", 100), false);
    assert.equal(isThreadUnread({}, "t1", null), false);
    assert.equal(isThreadUnread({}, "t1", undefined), false);
    assert.equal(isThreadUnread({}, "t1", Number.NaN), false);
    assert.equal(isThreadUnread({}, "t1", Number.POSITIVE_INFINITY), false);
  });

  it("returns true for an unseen thread with any finite message timestamp", () => {
    assert.equal(isThreadUnread({}, "t1", 0), true);
    assert.equal(isThreadUnread({}, "t1", 1_700_000_000_000), true);
  });

  it("compares latestMessageAt strictly greater than lastRead", () => {
    const map: ReadStateMap = { t1: 1000 };
    assert.equal(isThreadUnread(map, "t1", 999), false);
    assert.equal(isThreadUnread(map, "t1", 1000), false);
    assert.equal(isThreadUnread(map, "t1", 1001), true);
  });

  it("treats non-finite stored lastRead as unread", () => {
    const map: ReadStateMap = { t1: Number.NaN };
    assert.equal(isThreadUnread(map, "t1", 100), true);
  });
});

describe("unreadBadgeLabel", () => {
  it("returns singular label for omitted, non-finite, zero, negative, or count 1", () => {
    assert.equal(unreadBadgeLabel(), "New message");
    assert.equal(unreadBadgeLabel(undefined), "New message");
    assert.equal(unreadBadgeLabel(0), "New message");
    assert.equal(unreadBadgeLabel(1), "New message");
    assert.equal(unreadBadgeLabel(-3), "New message");
    assert.equal(unreadBadgeLabel(Number.NaN), "New message");
    assert.equal(unreadBadgeLabel(Number.POSITIVE_INFINITY), "New message");
  });

  it("returns plural label for finite counts greater than 1", () => {
    assert.equal(unreadBadgeLabel(2), "2 new messages");
    assert.equal(unreadBadgeLabel(42), "42 new messages");
  });
});
