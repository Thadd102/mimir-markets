import { test } from "node:test";
import assert from "node:assert";

import { MAX_INVITE_KEY_BYTES } from "../../lib/invite-key";
import {
  MAX_STORED_INVITE_KEYS,
  MAX_STORED_INVITE_KEY_BYTES,
  rememberPrivateInviteKey,
  getStoredPrivateInviteKey,
  generatePrivateInviteKey,
} from "../../lib/private-links";

const STORAGE_KEY = "proven.privateInviteKeys";
const ORDER_STORAGE_KEY = "proven.privateInviteKeys.order";

function storedMap(): Record<string, unknown> {
  return JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? "{}");
}

function storedOrder(): unknown {
  return JSON.parse(globalThis.localStorage.getItem(ORDER_STORAGE_KEY) ?? "null");
}

function createLocalStorageShim(): Storage {
  const store = new Map<string, string>();
  const shim = {
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    get length(): number {
      return store.size;
    },
  };
  return shim as unknown as Storage;
}

function withLocalStorage(fn: () => void): void {
  const globals = globalThis as unknown as {
    window?: { window?: unknown; localStorage?: Storage };
    localStorage?: Storage;
  };
  const originalWindow = globals.window;
  const originalLocalStorage = globals.localStorage;
  const storage = createLocalStorageShim();
  try {
    globals.localStorage = storage;
    globals.window = {
      window: globals.window,
      localStorage: storage,
    };
    fn();
  } finally {
    globals.window = originalWindow;
    globals.localStorage = originalLocalStorage;
  }
}

test("rememberPrivateInviteKey ignores empty keys", () => {
  withLocalStorage(() => {
    rememberPrivateInviteKey(1, "");
    assert.equal(getStoredPrivateInviteKey(1), "");
    assert.equal(globalThis.localStorage.getItem(STORAGE_KEY), null);
  });
});

test("rememberPrivateInviteKey round trips through localStorage", () => {
  withLocalStorage(() => {
    rememberPrivateInviteKey(1, "abc123");
    rememberPrivateInviteKey(2, "def456");
    assert.equal(getStoredPrivateInviteKey(1), "abc123");
    assert.equal(getStoredPrivateInviteKey(2), "def456");
    assert.equal(getStoredPrivateInviteKey(3), "");
    assert.deepStrictEqual(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? "{}"), {
      "1": "abc123",
      "2": "def456",
    });
  });
});

test("getStoredPrivateInviteKey returns empty map for corrupted JSON", () => {
  withLocalStorage(() => {
    globalThis.localStorage.setItem(STORAGE_KEY, "{not valid json");
    assert.equal(getStoredPrivateInviteKey(1), "");
  });
});

test("generatePrivateInviteKey returns 32 hex characters", () => {
  const key = generatePrivateInviteKey();
  assert.match(key, /^[0-9a-f]{32}$/);
});

test("stored key byte cap matches the contract's invite key bound", () => {
  assert.equal(MAX_STORED_INVITE_KEY_BYTES, MAX_INVITE_KEY_BYTES);
});

test("non-string, empty and oversized stored entries are dropped on read", () => {
  withLocalStorage(() => {
    const atCap = "a".repeat(MAX_STORED_INVITE_KEY_BYTES);
    // "é" is 2 UTF-8 bytes, so 65 of them exceed a 128-byte cap at 65 chars.
    const multiByteOversized = "é".repeat(MAX_STORED_INVITE_KEY_BYTES / 2 + 1);
    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        "1": "valid-key",
        "2": 42,
        "3": null,
        "4": { nested: "object" },
        "5": ["array"],
        "6": "",
        "7": "a".repeat(MAX_STORED_INVITE_KEY_BYTES + 1),
        "8": multiByteOversized,
        "9": atCap,
      }),
    );

    assert.equal(getStoredPrivateInviteKey(1), "valid-key");
    for (const id of [2, 3, 4, 5, 6, 7, 8]) {
      assert.equal(getStoredPrivateInviteKey(id), "", `entry ${id} should be dropped`);
    }
    assert.equal(getStoredPrivateInviteKey(9), atCap);

    // The next write persists only the clean entries.
    rememberPrivateInviteKey(10, "fresh");
    assert.deepStrictEqual(storedMap(), { "1": "valid-key", "9": atCap, "10": "fresh" });
  });
});

test("non-object stored payloads are treated as empty and replaced on write", () => {
  for (const payload of ["[\"abc\"]", "\"a string\"", "123", "null", "true"]) {
    withLocalStorage(() => {
      globalThis.localStorage.setItem(STORAGE_KEY, payload);
      assert.equal(getStoredPrivateInviteKey(0), "", `payload ${payload}`);

      rememberPrivateInviteKey(1, "abc123");
      assert.deepStrictEqual(storedMap(), { "1": "abc123" }, `payload ${payload}`);
    });
  }
});

test("rememberPrivateInviteKey ignores keys longer than the byte cap", () => {
  withLocalStorage(() => {
    rememberPrivateInviteKey(1, "a".repeat(MAX_STORED_INVITE_KEY_BYTES + 1));
    assert.equal(getStoredPrivateInviteKey(1), "");
    assert.equal(globalThis.localStorage.getItem(STORAGE_KEY), null);
  });
});

test("the stored map is capped and evicts the oldest key first", () => {
  withLocalStorage(() => {
    for (let id = 1; id <= MAX_STORED_INVITE_KEYS + 1; id += 1) {
      rememberPrivateInviteKey(id, `key-${id}`);
    }

    assert.equal(Object.keys(storedMap()).length, MAX_STORED_INVITE_KEYS);
    assert.equal(getStoredPrivateInviteKey(1), "");
    assert.equal(getStoredPrivateInviteKey(2), "key-2");
    assert.equal(
      getStoredPrivateInviteKey(MAX_STORED_INVITE_KEYS + 1),
      `key-${MAX_STORED_INVITE_KEYS + 1}`,
    );
  });
});

test("eviction follows the order keys were stored, not claim id order", () => {
  withLocalStorage(() => {
    // Remember high ids first; JSON would list them after any lower id.
    for (let id = 1000; id < 1000 + MAX_STORED_INVITE_KEYS; id += 1) {
      rememberPrivateInviteKey(id, `key-${id}`);
    }
    rememberPrivateInviteKey(1, "key-1");

    assert.equal(getStoredPrivateInviteKey(1), "key-1");
    assert.equal(getStoredPrivateInviteKey(1000), "");
    assert.equal(getStoredPrivateInviteKey(1001), "key-1001");
  });
});

test("remembering an existing key again makes it the newest", () => {
  withLocalStorage(() => {
    for (let id = 1; id <= MAX_STORED_INVITE_KEYS; id += 1) {
      rememberPrivateInviteKey(id, `key-${id}`);
    }
    rememberPrivateInviteKey(1, "key-1-updated");
    rememberPrivateInviteKey(MAX_STORED_INVITE_KEYS + 1, "newest");

    assert.equal(getStoredPrivateInviteKey(1), "key-1-updated");
    assert.equal(getStoredPrivateInviteKey(2), "");
    assert.equal(Object.keys(storedMap()).length, MAX_STORED_INVITE_KEYS);
    const order = storedOrder() as string[];
    assert.equal(order.length, MAX_STORED_INVITE_KEYS);
    assert.deepStrictEqual(order.slice(-2), ["1", String(MAX_STORED_INVITE_KEYS + 1)]);
  });
});

test("maps stored before the order list existed stay readable and evict first", () => {
  withLocalStorage(() => {
    const legacy: Record<string, string> = {};
    for (let id = 1; id <= MAX_STORED_INVITE_KEYS; id += 1) {
      legacy[String(id)] = `legacy-${id}`;
    }
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(legacy));

    assert.equal(getStoredPrivateInviteKey(1), "legacy-1");
    assert.equal(getStoredPrivateInviteKey(MAX_STORED_INVITE_KEYS), `legacy-${MAX_STORED_INVITE_KEYS}`);

    rememberPrivateInviteKey(999, "new");
    assert.equal(getStoredPrivateInviteKey(999), "new");
    assert.equal(getStoredPrivateInviteKey(1), "");
    assert.equal(getStoredPrivateInviteKey(2), "legacy-2");
    assert.equal(Object.keys(storedMap()).length, MAX_STORED_INVITE_KEYS);
  });
});

test("an oversized legacy map is trimmed to the cap on read", () => {
  withLocalStorage(() => {
    const legacy: Record<string, string> = {};
    for (let id = 1; id <= MAX_STORED_INVITE_KEYS + 10; id += 1) {
      legacy[String(id)] = `legacy-${id}`;
    }
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(legacy));

    for (let id = 1; id <= 10; id += 1) {
      assert.equal(getStoredPrivateInviteKey(id), "", `legacy ${id} should be evicted`);
    }
    assert.equal(getStoredPrivateInviteKey(11), "legacy-11");
  });
});

test("a corrupted order list is tolerated", () => {
  for (const order of ["{not json", "{\"a\":1}", "[1, null, \"999\", \"2\", \"2\"]"]) {
    withLocalStorage(() => {
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify({ "1": "one", "2": "two" }));
      globalThis.localStorage.setItem(ORDER_STORAGE_KEY, order);

      assert.equal(getStoredPrivateInviteKey(1), "one", `order ${order}`);
      assert.equal(getStoredPrivateInviteKey(2), "two", `order ${order}`);

      rememberPrivateInviteKey(3, "three");
      assert.deepStrictEqual(storedMap(), { "1": "one", "2": "two", "3": "three" });
      // Unknown ids and non-strings are gone; ids keep their relative order.
      assert.deepStrictEqual(storedOrder(), ["1", "2", "3"], `order ${order}`);
    });
  }
});

test("rememberPrivateInviteKey writes a new object instead of mutating the parsed map", () => {
  withLocalStorage(() => {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify({ "1": "abc123" }));

    // Freeze every parsed value: mutating one throws in this ES module.
    const originalParse = JSON.parse;
    JSON.parse = ((text: string, reviver?: (key: string, value: unknown) => unknown) =>
      Object.freeze(originalParse(text, reviver))) as typeof JSON.parse;
    try {
      rememberPrivateInviteKey(2, "def456");
    } finally {
      JSON.parse = originalParse;
    }

    assert.deepStrictEqual(storedMap(), { "1": "abc123", "2": "def456" });
  });
});
