/**
 * Bounded, persistent dedupe store for oracle challenge evaluation.
 *
 * Replaces the old in-memory Sets so:
 * - memory is bounded (entries pruned when claims leave challengeable window)
 * - restarts do not repeat LLM evaluations for known claims
 * - a changed claim fingerprint (deadline/challengers/pool) triggers re-evaluation
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface ClaimFingerprintFields {
  id: number;
  deadline: number;
  challenger_count: number;
  total_pot: number;
}

export interface ClaimEvaluationRecord {
  fingerprint: string;
  evaluatedAt?: number;
  challengedAt?: number;
}

interface PersistedShape {
  version: 1;
  entries: Record<string, ClaimEvaluationRecord>;
}

export interface ClaimEvaluationStoreOptions {
  stateDir?: string;
  now?: () => number;
  maxEntries?: number;
}

export interface ClaimEvaluationStore {
  fingerprint(claim: ClaimFingerprintFields): string;
  shouldEvaluate(claim: ClaimFingerprintFields): boolean;
  shouldChallenge(claim: ClaimFingerprintFields): boolean;
  markEvaluated(claim: ClaimFingerprintFields): void;
  markChallenged(claim: ClaimFingerprintFields): void;
  /** Remove entries not present in the active challengeable claim id set. */
  prune(activeChallengeableIds: ReadonlySet<number>): number;
  size(): number;
  /** For tests/diagnostics. */
  snapshot(): Record<string, ClaimEvaluationRecord>;
}

const DEFAULT_MAX_ENTRIES = 5000;

export function claimEvaluationFingerprint(claim: ClaimFingerprintFields): string {
  // Fingerprint captures the market state that should invalidate a prior
  // evaluation: timing, challenger participation, and pool/odds surface.
  return `${claim.deadline}|${claim.challenger_count}|${claim.total_pot}`;
}

export function createClaimEvaluationStore(
  options: ClaimEvaluationStoreOptions = {},
): ClaimEvaluationStore {
  const now = options.now ?? (() => Date.now());
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const stateDir = options.stateDir?.trim() || undefined;
  const filePath = stateDir ? path.join(stateDir, "oracle-claim-evaluations.json") : null;
  const entries = new Map<number, ClaimEvaluationRecord>();

  if (filePath) {
    try {
      mkdirSync(stateDir!, { recursive: true });
      load(filePath, entries);
    } catch {
      // Persistence unavailable; operate in-memory.
    }
  }

  function persist(): void {
    if (!filePath) return;
    try {
      const shape: PersistedShape = { version: 1, entries: {} };
      for (const [id, rec] of entries) shape.entries[String(id)] = rec;
      const tmp = `${filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(shape), "utf8");
      renameSync(tmp, filePath);
    } catch {
      // Best-effort persistence; dedupe still works in-memory for this process.
    }
  }

  function getFresh(claim: ClaimFingerprintFields): ClaimEvaluationRecord | null {
    const rec = entries.get(claim.id);
    if (!rec) return null;
    if (rec.fingerprint !== claimEvaluationFingerprint(claim)) return null;
    return rec;
  }

  function ensureEntry(claim: ClaimFingerprintFields): ClaimEvaluationRecord {
    const fp = claimEvaluationFingerprint(claim);
    const existing = entries.get(claim.id);
    if (existing && existing.fingerprint === fp) return existing;
    const fresh: ClaimEvaluationRecord = { fingerprint: fp };
    entries.set(claim.id, fresh);
    return fresh;
  }

  function evictIfNeeded(): void {
    if (entries.size <= maxEntries) return;
    // Oldest by latest activity timestamp; keeps active challengeable claims hot.
    const ordered = [...entries.entries()].sort((a, b) => {
      const aa = Math.max(a[1].evaluatedAt ?? 0, a[1].challengedAt ?? 0);
      const bb = Math.max(b[1].evaluatedAt ?? 0, b[1].challengedAt ?? 0);
      return aa - bb;
    });
    while (entries.size > maxEntries && ordered.length > 0) {
      const [id] = ordered.shift()!;
      entries.delete(id);
    }
  }

  return {
    fingerprint: claimEvaluationFingerprint,

    shouldEvaluate(claim) {
      const rec = getFresh(claim);
      return !rec?.evaluatedAt;
    },

    shouldChallenge(claim) {
      const rec = getFresh(claim);
      return !rec?.challengedAt;
    },

    markEvaluated(claim) {
      const rec = ensureEntry(claim);
      rec.evaluatedAt = now();
      evictIfNeeded();
      persist();
    },

    markChallenged(claim) {
      const rec = ensureEntry(claim);
      rec.challengedAt = now();
      rec.evaluatedAt = rec.evaluatedAt ?? now();
      evictIfNeeded();
      persist();
    },

    prune(activeChallengeableIds) {
      let removed = 0;
      for (const id of entries.keys()) {
        if (!activeChallengeableIds.has(id)) {
          entries.delete(id);
          removed++;
        }
      }
      if (removed > 0) persist();
      return removed;
    },

    size() {
      return entries.size;
    },

    snapshot() {
      const out: Record<string, ClaimEvaluationRecord> = {};
      for (const [id, rec] of entries) out[String(id)] = { ...rec };
      return out;
    },
  };
}

function load(filePath: string, entries: Map<number, ClaimEvaluationRecord>): void {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedShape>;
    if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== "object") return;
    for (const [k, v] of Object.entries(parsed.entries)) {
      const id = Number(k);
      if (!Number.isInteger(id) || !v || typeof v !== "object") continue;
      const rec = v as Partial<ClaimEvaluationRecord>;
      if (typeof rec.fingerprint !== "string") continue;
      const clean: ClaimEvaluationRecord = { fingerprint: rec.fingerprint };
      if (typeof rec.evaluatedAt === "number" && Number.isFinite(rec.evaluatedAt)) clean.evaluatedAt = rec.evaluatedAt;
      if (typeof rec.challengedAt === "number" && Number.isFinite(rec.challengedAt)) clean.challengedAt = rec.challengedAt;
      entries.set(id, clean);
    }
  } catch {
    // Missing/corrupt state is treated as empty; worker will re-evaluate as needed.
  }
}
