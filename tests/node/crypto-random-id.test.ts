import assert from "node:assert/strict";
import test from "node:test";

import { createCryptoRandomUuid } from "../../lib/crypto-random-id";

function withCrypto<T>(
  cryptoValue: Crypto | undefined,
  fn: () => T,
): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    value: cryptoValue,
    configurable: true,
    writable: true,
  });
  try {
    return fn();
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "crypto", original);
    } else {
      delete (globalThis as { crypto?: unknown }).crypto;
    }
  }
}

test("crypto.randomUUID generates distinct identities", () => {
  let calls = 0;
  const crypto = {
    randomUUID() {
      calls += 1;
      return calls === 1
        ? "11111111-1111-4111-8111-111111111111"
        : "22222222-2222-4222-8222-222222222222";
    },
  } as Crypto;

  withCrypto(crypto, () => {
    const first = createCryptoRandomUuid();
    const second = createCryptoRandomUuid();
    assert.notEqual(first, second);
    assert.equal(calls, 2);
  });
});

test("getRandomValues fallback generates distinct UUID-shaped identities", () => {
  let nextByte = 0;
  const crypto = {
    getRandomValues(array: Uint8Array) {
      for (let index = 0; index < array.length; index += 1) {
        array[index] = nextByte;
        nextByte += 1;
      }
      return array;
    },
  } as Crypto;

  withCrypto(crypto, () => {
    const first = createCryptoRandomUuid();
    const second = createCryptoRandomUuid();
    assert.notEqual(first, second);
    assert.match(
      first,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assert.match(
      second,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

test("missing crypto random APIs fail explicitly", () => {
  withCrypto(undefined, () => {
    assert.throws(
      () => createCryptoRandomUuid(),
      /Secure random UUID generation requires crypto\.randomUUID or crypto\.getRandomValues/,
    );
  });
});
