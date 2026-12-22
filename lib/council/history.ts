/**
 * Optional `history` param for /api/council/vote: prior jurors' reports for
 * sequential (self-resolving) voting. URL-encoded JSON array of strings.
 *
 * Absent, empty or whitespace-only means no history. Anything malformed or
 * oversized is refused with a reason rather than silently dropped, filtered or
 * truncated: the route checks it before quoting or verifying a payment, so a
 * caller never pays for a vote computed without the history it sent.
 */

export const MAX_HISTORY_ENTRIES = 8;
/** Per-entry cap, in UTF-16 code units (`string.length`). */
export const MAX_HISTORY_ENTRY_CHARS = 300;
/** Raw length cap checked before JSON.parse, so a huge query never gets parsed. */
export const MAX_HISTORY_RAW_CHARS = 4_096;

export type HistoryParseResult =
  | { ok: true; history: string[] }
  | { ok: false; message: string };

export function parseHistory(raw: string | null): HistoryParseResult {
  if (raw === null) return { ok: true, history: [] };
  if (raw.length > MAX_HISTORY_RAW_CHARS) {
    return { ok: false, message: `history must be at most ${MAX_HISTORY_RAW_CHARS} characters` };
  }
  if (raw.trim() === "") return { ok: true, history: [] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: "history must be valid JSON" };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, message: "history must be a JSON array of strings" };
  }
  if (parsed.length > MAX_HISTORY_ENTRIES) {
    return { ok: false, message: `history must contain at most ${MAX_HISTORY_ENTRIES} entries` };
  }
  for (const [index, entry] of parsed.entries()) {
    if (typeof entry !== "string") {
      return { ok: false, message: `history[${index}] must be a string` };
    }
    if (entry.length > MAX_HISTORY_ENTRY_CHARS) {
      return { ok: false, message: `history[${index}] must be at most ${MAX_HISTORY_ENTRY_CHARS} characters` };
    }
  }
  return { ok: true, history: parsed as string[] };
}
