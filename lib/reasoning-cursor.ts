/**
 * Cursor encoding/decoding for the public reasoning feed.
 *
 * The feed is ordered by (created_at DESC, event_id DESC). The cursor captures the
 * last row of a page so the next page can resume stably even when many events
 * share the same createdAt timestamp.
 *
 * Decoded cursors are bounded: `createdAt` must be a non-negative safe integer
 * (unix seconds, matching the BIGINT `created_at` column) and `eventId` must be
 * a non-empty string of at most {@link MAX_REASONING_CURSOR_EVENT_ID_LENGTH}
 * characters. Raw cursor strings longer than
 * {@link MAX_REASONING_CURSOR_RAW_LENGTH} are rejected before base64 decoding.
 * Anything outside these bounds decodes to `null`, which the reasoning route
 * answers with 400 `invalid before cursor`.
 */

export interface ReasoningCursor {
  createdAt: number;
  eventId: string;
}

const CURSOR_VERSION = 1;

/**
 * Longest event id a cursor may carry. Event ids are
 * `<claimId>:<agentId>:<stage>:<sequence>` (see `reasoningEventId`), which
 * stays far below this bound for every real row.
 */
export const MAX_REASONING_CURSOR_EVENT_ID_LENGTH = 256;

/**
 * Longest raw (base64url) cursor accepted. Generous enough for a maximum-length
 * event id after JSON escaping, small enough that oversized input is refused
 * before it is decoded and parsed.
 */
export const MAX_REASONING_CURSOR_RAW_LENGTH = 2048;

/** Encode a cursor into an opaque, URL-safe string. */
export function encodeReasoningCursor(cursor: ReasoningCursor): string {
  const payload = JSON.stringify({
    v: CURSOR_VERSION,
    t: cursor.createdAt,
    e: cursor.eventId,
  });
  return Buffer.from(payload, "utf-8").toString("base64url");
}

/**
 * Decode a cursor string. Returns null for any malformed, missing, or
 * unsupported-version cursor so callers can fall back to the first page.
 */
export function decodeReasoningCursor(raw: string | null | undefined): ReasoningCursor | null {
  if (!raw) return null;
  if (raw.length > MAX_REASONING_CURSOR_RAW_LENGTH) return null;
  try {
    const json = Buffer.from(raw, "base64url").toString("utf-8");
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.v !== CURSOR_VERSION) return null;
    if (typeof parsed.t !== "number" || !Number.isSafeInteger(parsed.t) || parsed.t < 0) {
      return null;
    }
    if (
      typeof parsed.e !== "string" ||
      parsed.e.length === 0 ||
      parsed.e.length > MAX_REASONING_CURSOR_EVENT_ID_LENGTH
    ) {
      return null;
    }
    return { createdAt: parsed.t, eventId: parsed.e };
  } catch {
    return null;
  }
}
