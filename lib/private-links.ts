const STORAGE_KEY = "proven.privateInviteKeys";

/**
 * Claim ids in the order their keys were remembered, oldest first. JSON
 * objects list integer-like keys in ascending numeric order, so the invite map
 * itself cannot record which key was stored last; this list does.
 */
const ORDER_STORAGE_KEY = "proven.privateInviteKeys.order";

/** Most invite keys kept in browser storage; the oldest is evicted first. */
export const MAX_STORED_INVITE_KEYS = 50;

/**
 * Longest invite key (UTF-8 bytes) worth storing. Mirrors
 * `MAX_INVITE_KEY_BYTES` in lib/invite-key.ts, which matches the contract;
 * a longer key can never unlock a claim. Not imported from there so this
 * client module does not pull the keccak dependency into the bundle.
 */
export const MAX_STORED_INVITE_KEY_BYTES = 128;

type PrivateInviteMap = Record<string, string>;

type StoredInvites = {
  map: PrivateInviteMap;
  /** Every key of `map`, oldest first. */
  order: string[];
};

function isStorableInviteKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    new TextEncoder().encode(value).length <= MAX_STORED_INVITE_KEY_BYTES
  );
}

function parseJson(raw: string | null): unknown {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Rebuild a clean map from whatever is in storage. Non-string, empty or
 * oversized values are dropped, and a non-object payload counts as empty.
 * Ids missing from the order list (data written before it existed) count as
 * the oldest, in the map's own order. Only the newest
 * `MAX_STORED_INVITE_KEYS` entries are returned.
 */
function sanitizeStoredInvites(rawMap: unknown, rawOrder: unknown): StoredInvites {
  const entries = new Map<string, string>();
  if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
    for (const [id, value] of Object.entries(rawMap)) {
      if (isStorableInviteKey(value)) {
        entries.set(id, value);
      }
    }
  }

  const ordered = new Set<string>();
  if (Array.isArray(rawOrder)) {
    for (const id of rawOrder) {
      if (typeof id === "string" && entries.has(id)) {
        // Re-adding moves a duplicate id to its last position.
        ordered.delete(id);
        ordered.add(id);
      }
    }
  }
  const legacy = [...entries.keys()].filter((id) => !ordered.has(id));
  const order = [...legacy, ...ordered].slice(-MAX_STORED_INVITE_KEYS);

  return {
    // Object.fromEntries defines own properties, so an id such as "__proto__"
    // cannot change the map's prototype.
    map: Object.fromEntries(order.map((id) => [id, entries.get(id) as string])),
    order,
  };
}

function readStoredInvites(): StoredInvites {
  if (typeof window === "undefined") {
    return { map: {}, order: [] };
  }

  try {
    return sanitizeStoredInvites(
      parseJson(window.localStorage.getItem(STORAGE_KEY)),
      parseJson(window.localStorage.getItem(ORDER_STORAGE_KEY)),
    );
  } catch (error) {
    console.warn("Failed to read stored private invite keys", error);
    return { map: {}, order: [] };
  }
}

function writeStoredInvites(value: StoredInvites) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value.map));
    window.localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(value.order));
  } catch (error) {
    console.warn("Failed to persist private invite key", error);
  }
}

export function rememberPrivateInviteKey(vsId: number, inviteKey: string) {
  if (!isStorableInviteKey(inviteKey)) {
    return;
  }

  const id = String(vsId);
  const current = readStoredInvites();
  // Re-remembering a key makes it the newest; the cap then evicts from the
  // front, so the key just stored is always kept.
  const order = [...current.order.filter((existing) => existing !== id), id].slice(
    -MAX_STORED_INVITE_KEYS,
  );
  // A new object every time: the parsed map is never mutated.
  const map: PrivateInviteMap = Object.fromEntries(
    order.map((existing) => [existing, existing === id ? inviteKey : current.map[existing]]),
  );
  writeStoredInvites({ map, order });
}

export function getStoredPrivateInviteKey(vsId: number) {
  const { map } = readStoredInvites();
  const id = String(vsId);
  return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : "";
}

export function generatePrivateInviteKey() {
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") {
    throw new Error(
      "Secure random generation is unavailable; cannot create a private invite key.",
    );
  }

  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}
