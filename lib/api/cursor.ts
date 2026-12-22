/**
 * Public feed cursors bound to the normalized query (#1057).
 *
 * A cursor issued for one sort/filter selection cannot be replayed against
 * another. Bare positive integers are accepted only for newest. The
 * binding is integrity, not authorization: a forged cursor can only name a
 * feed position, which a legacy integer cursor can do anyway.
 */
import { apiError, type ApiErrorResult } from "@/lib/api/errors";
import { bindCursor, verifyCursor } from "@/lib/api/schema";
import type { ClaimKeysetCursor } from "@/lib/db";

export interface CursorFilters {
  category?: string;
  states?: string[];
  creator?: string;
  sort?: string;
}

function cursorSecret(): string {
  return process.env.CURSOR_HMAC_SECRET?.trim() || "mimir-public-cursor-v1";
}

function cursorQuery(filters: CursorFilters) {
  return {
    sort: filters.sort,
    filters: {
      category: filters.category,
      states: filters.states?.join(","),
      creator: filters.creator,
    },
  };
}

export function encodeCursor(position: { key: string | number; id: string | number }, filters: CursorFilters): string {
  // Mark non-ID positions so old ID-only tokens cannot be mistaken for sort keys.
  const key = filters.sort && filters.sort !== "newest" ? `v2:${position.key}` : position.key;
  return bindCursor({ key, id: String(position.id) }, cursorQuery(filters), cursorSecret());
}

export type DecodedCursor = { kind: "ok"; cursor?: number | ClaimKeysetCursor } | { kind: "error"; error: ApiErrorResult };

const invalidPosition = (): DecodedCursor => ({
  kind: "error",
  error: apiError("invalid_cursor", "pagination cursor position is invalid"),
});

export function decodeCursor(cursor: string | null | undefined, filters: CursorFilters): DecodedCursor {
  if (!cursor) return { kind: "ok" };
  const newest = !filters.sort || filters.sort === "newest";
  if (/^\d+$/.test(cursor)) {
    if (!newest) return invalidPosition();
    const value = Number(cursor);
    return Number.isSafeInteger(value) && value > 0 ? { kind: "ok", cursor: value } : invalidPosition();
  }
  const verdict = verifyCursor(cursor, cursorQuery(filters), cursorSecret());
  if (!verdict.ok) {
    return {
      kind: "error",
      error: apiError("invalid_cursor", "pagination cursor is malformed or bound to a different request"),
    };
  }
  const { k: key, i: rawId } = verdict.payload;
  const id = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0) return invalidPosition();
  if (newest) {
    const value = typeof key === "number" ? key : /^\d+$/.test(key) ? Number(key) : NaN;
    return value === id ? { kind: "ok", cursor: id } : invalidPosition();
  }
  if (typeof key !== "string" || !/^v2:\d+$/.test(key)) return invalidPosition();
  const value = Number(key.slice(3));
  return Number.isSafeInteger(value) && value >= 0
    ? { kind: "ok", cursor: { key: value, id } }
    : invalidPosition();
}
