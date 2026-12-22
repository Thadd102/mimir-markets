import assert from "node:assert/strict";
import test from "node:test";
import { claimCursorPosition, claimCursorPredicate, getClaimsByFilter, type ClaimOrder, type ClaimKeysetCursor } from "../../lib/db";
import { decodeCursor, encodeCursor } from "../../lib/api/cursor";
import { bindCursor } from "../../lib/api/schema";

const rows = [
  { id: 1, updated_at: 10, deadline: 300, visibility: "public" },
  { id: 2, updated_at: 20, deadline: 100, visibility: "public" },
  { id: 3, updated_at: 20, deadline: 100, visibility: "public" },
  { id: 4, updated_at: 30, deadline: 200, visibility: "public" },
  { id: 5, updated_at: 30, deadline: 200, visibility: "private" },
  { id: 6, updated_at: 0, deadline: 0, visibility: "public" },
];
const cases: Array<[ClaimOrder, number[]]> = [
  ["id_desc", [6, 4, 3, 2, 1]],
  ["updated_desc", [4, 3, 2, 1, 6]],
  ["deadline_asc", [6, 3, 2, 4, 1]],
  ["deadline_desc", [1, 4, 3, 2, 6]],
];

for (const [order, expected] of cases) {
  test(order + ": full traversal, ties, public visibility and exclusive boundaries", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const saved = [g.__mimirDbPool, g.__mimirDbReady, process.env.DATABASE_URL] as const;
    const column = order === "updated_desc" ? "updated_at" : order === "id_desc" ? "id" : "deadline";
    const asc = order === "deadline_asc";
    let cursor: ClaimKeysetCursor | undefined;
    const pool = {
      query: async (sql: string, args: unknown[]) => {
        assert.match(sql, /visibility = \$1/);
        assert.equal(args[0], "public");
        const expectedOrder = "ORDER BY " + column + (asc ? " ASC" : " DESC") + (order === "id_desc" ? "" : ", id DESC");
        assert.ok(sql.includes(expectedOrder), sql);
        let selected = rows.filter(r => r.visibility === "public").sort((a,b) => {
          return (asc ? a[column] - b[column] : b[column] - a[column]) || b.id - a.id;
        });
        if (cursor) {
          if (order === "id_desc") {
            assert.ok(sql.includes("id < $2"), sql);
            assert.deepEqual(args, ["public", cursor.id, 3]);
            selected = selected.filter(r => r.id < Number(args[1]));
          } else {
            const op = asc ? ">" : "<";
            assert.ok(sql.includes("(" + column + " " + op + " $2 OR (" + column + " = $3 AND id < $4))"), sql);
            assert.deepEqual(args, ["public", cursor.key, cursor.key, cursor.id, 3]);
            selected = selected.filter(r => (asc ? r[column] > Number(args[1]) : r[column] < Number(args[1])) || (r[column] === Number(args[2]) && r.id < Number(args[3])));
          }
        } else {
          assert.deepEqual(args, ["public", 3]);
        }
        return { rows: selected.slice(0, Number(args[args.length - 1])) };
      },
    };
    process.env.DATABASE_URL = "postgres://fake/mimir";
    g.__mimirDbPool = pool;
    g.__mimirDbReady = Promise.resolve(pool);
    try {
      const ids: number[] = [];
      for (let n = 0; n < rows.length; n++) {
        const result = await getClaimsByFilter({ visibility: "public", orderBy: order, cursor, limit: 3 });
        const page = result.slice(0, 2);
        ids.push(...page.map(r => r.id));
        if (result.length <= 2) break;
        cursor = claimCursorPosition(page[page.length - 1], order);
      }
      assert.deepEqual(ids, expected);
      assert.equal(new Set(ids).size, ids.length);
    } finally {
      g.__mimirDbPool = saved[0];
      g.__mimirDbReady = saved[1];
      if (saved[2] === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = saved[2];
    }
  });
}

test("numeric cursors only work for newest", () => {
  assert.deepEqual(decodeCursor("42", { sort: "newest" }), { kind: "ok", cursor: 42 });
  for (const sort of ["updated", "expiring"]) {
    assert.equal(decodeCursor("42", { sort }).kind, "error");
  }
  assert.throws(() => claimCursorPredicate("deadline_desc", 42));
});

test("bound positions preserve key and ID, reject stale formats and filter changes", () => {
  for (const sort of ["updated", "expiring"]) {
    const filters = { sort, category: "sports" };
    for (const key of [0, 100, 1700000000000]) {
      const position = { key, id: 42 };
      const token = encodeCursor(position, filters);
      assert.deepEqual(decodeCursor(token, filters), { kind: "ok", cursor: position });
      assert.equal(decodeCursor(token, { ...filters, category: "weather" }).kind, "error");
      assert.equal(decodeCursor(token, { ...filters, sort: "newest" }).kind, "error");
    }
    const old = bindCursor({ key: 42, id: "42" }, { sort, filters: { category: "sports" } }, process.env.CURSOR_HMAC_SECRET?.trim() || "mimir-public-cursor-v1");
    assert.equal(decodeCursor(old, filters).kind, "error");
  }
  const filters = { sort: "newest" };
  assert.deepEqual(decodeCursor(encodeCursor({ key: 42, id: 42 }, filters), filters), { kind: "ok", cursor: 42 });
  assert.equal(decodeCursor("not-a-token", filters).kind, "error");
});
