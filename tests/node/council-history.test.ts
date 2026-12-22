import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_HISTORY_ENTRIES,
  MAX_HISTORY_ENTRY_CHARS,
  MAX_HISTORY_RAW_CHARS,
  parseHistory,
} from "../../lib/council/history";

function accepted(raw: string | null): string[] {
  const result = parseHistory(raw);
  assert.equal(result.ok, true, `expected ${JSON.stringify(raw)?.slice(0, 80)} to be accepted`);
  return result.ok ? result.history : [];
}

function rejected(raw: string): string {
  const result = parseHistory(raw);
  assert.equal(result.ok, false, `expected ${raw.slice(0, 80)} to be rejected`);
  return result.ok ? "" : result.message;
}

test("the limits are the ones the route has always applied", () => {
  assert.equal(MAX_HISTORY_ENTRIES, 8);
  assert.equal(MAX_HISTORY_ENTRY_CHARS, 300);
  assert.equal(MAX_HISTORY_RAW_CHARS, 4_096);
});

test("an absent, empty or whitespace-only history is valid and empty", () => {
  assert.deepEqual(accepted(null), []);
  assert.deepEqual(accepted(""), []);
  assert.deepEqual(accepted(" "), []);
  assert.deepEqual(accepted(" \t\n "), []);
  assert.deepEqual(accepted("[]"), []);
});

test("valid entries come back exactly as sent: no filtering, trimming or truncation", () => {
  const entries = ["Optimist: 70% challengers — strong evidence", "", "   ", "  padded  ", "ünïcödé ✓"];
  assert.deepEqual(accepted(JSON.stringify(entries)), entries);
});

test("the accepted boundary: exactly 8 entries of exactly 300 characters", () => {
  const entries = Array.from({ length: MAX_HISTORY_ENTRIES }, (_, i) =>
    String(i).repeat(MAX_HISTORY_ENTRY_CHARS),
  );
  const raw = JSON.stringify(entries);
  assert.ok(raw.length <= MAX_HISTORY_RAW_CHARS, "the boundary fixture must fit the raw cap");
  assert.deepEqual(accepted(raw), entries);
});

test("entry length is measured like the old cap: UTF-16 code units", () => {
  // Each emoji is two code units, so 150 of them sit exactly on the limit.
  const atLimit = "😀".repeat(MAX_HISTORY_ENTRY_CHARS / 2);
  assert.deepEqual(accepted(JSON.stringify([atLimit])), [atLimit]);
  assert.equal(
    rejected(JSON.stringify([`${atLimit}a`])),
    "history[0] must be at most 300 characters",
  );
});

test("a valid history of exactly 4096 raw characters is accepted", () => {
  // Escaped backslashes double in the JSON text, so full-length entries can reach
  // the raw cap; the last entry is sized so the whole value lands exactly on it.
  const entries = [
    ...Array.from({ length: 6 }, () => "\\".repeat(MAX_HISTORY_ENTRY_CHARS)),
    "x".repeat(MAX_HISTORY_ENTRY_CHARS),
  ];
  const base = JSON.stringify([...entries, ""]).length;
  entries.push("x".repeat(MAX_HISTORY_RAW_CHARS - base));
  const raw = JSON.stringify(entries);
  assert.equal(raw.length, MAX_HISTORY_RAW_CHARS);
  assert.ok(entries.every((entry) => entry.length <= MAX_HISTORY_ENTRY_CHARS));
  assert.deepEqual(accepted(raw), entries);

  const over = JSON.stringify([...entries.slice(0, -1), `${entries.at(-1)}x`]);
  assert.equal(over.length, MAX_HISTORY_RAW_CHARS + 1);
  assert.equal(rejected(over), "history must be at most 4096 characters");
});

test("a raw value at the cap is parsed; one character over is refused before parsing", () => {
  const filler = (n: number) => JSON.stringify(["x".repeat(n - 4)]);
  assert.equal(filler(MAX_HISTORY_RAW_CHARS).length, MAX_HISTORY_RAW_CHARS);
  // At the cap the value is parsed, so the entry-length rule is what answers.
  assert.equal(rejected(filler(MAX_HISTORY_RAW_CHARS)), "history[0] must be at most 300 characters");
  assert.equal(rejected(filler(MAX_HISTORY_RAW_CHARS + 1)), "history must be at most 4096 characters");
  assert.equal(rejected("x".repeat(MAX_HISTORY_RAW_CHARS + 1)), "history must be at most 4096 characters");
  assert.equal(rejected(" ".repeat(MAX_HISTORY_RAW_CHARS + 1)), "history must be at most 4096 characters");
});

test("malformed JSON is refused", () => {
  assert.equal(rejected("{not json"), "history must be valid JSON");
  assert.equal(rejected('["a",'), "history must be valid JSON");
});

test("anything that is not a JSON array is refused", () => {
  for (const raw of ['{"a":1}', '"x"', "1", "true", "null"]) {
    assert.equal(rejected(raw), "history must be a JSON array of strings", raw);
  }
});

test("more than 8 entries is refused rather than truncated", () => {
  assert.equal(
    rejected(JSON.stringify(Array(MAX_HISTORY_ENTRIES + 1).fill("x"))),
    "history must contain at most 8 entries",
  );
});

test("a non-string entry is refused rather than filtered out", () => {
  assert.equal(rejected(JSON.stringify(["a", 1, "b"])), "history[1] must be a string");
  assert.equal(rejected(JSON.stringify([null])), "history[0] must be a string");
  assert.equal(rejected(JSON.stringify(["a", ["nested"]])), "history[1] must be a string");
  assert.equal(rejected(JSON.stringify([{ text: "a" }])), "history[0] must be a string");
  assert.equal(rejected(JSON.stringify([false])), "history[0] must be a string");
});

test("an over-long entry is refused rather than truncated", () => {
  assert.equal(
    rejected(JSON.stringify(["ok", "y".repeat(MAX_HISTORY_ENTRY_CHARS + 1)])),
    "history[1] must be at most 300 characters",
  );
});
