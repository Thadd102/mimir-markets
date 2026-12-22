import assert from "node:assert/strict";
import test from "node:test";

import {
  filterPublicClaims,
  SITEMAP_CLAIM_LIMIT,
} from "../../lib/server/sitemap-claims";

test("keeps public claims with positive integer ids sorted latest-first without mutating input", () => {
  const input = [
    { id: 3, title: "third" },
    { id: 10, title: "tenth" },
    { id: 1, title: "first" },
  ];
  const snapshot = [...input];

  const result = filterPublicClaims(input);

  assert.deepEqual(
    result.map((c) => c.id),
    [10, 3, 1]
  );
  assert.deepEqual(input, snapshot);
});

test("excludes claims marked private via is_private or private flags", () => {
  const claims = [
    { id: 1, is_private: false, private: false },
    { id: 2, is_private: true },
    { id: 3, private: true },
    { id: 4, is_private: true, private: true },
    { id: 5 },
  ];

  const result = filterPublicClaims(claims);

  assert.deepEqual(
    result.map((c) => c.id),
    [5, 1]
  );
});

test("excludes claims with non-empty invite keys and keeps empty or nullish invite keys", () => {
  const claims = [
    { id: 1, invite_key: "secret-1" },
    { id: 2, inviteKey: "secret-2" },
    { id: 3, invite_key_hash: "sha256:abc" },
    { id: 4, invite_key: "" },
    { id: 5, inviteKey: null },
    { id: 6, invite_key_hash: undefined },
    { id: 7, invite_key: "", inviteKey: "", invite_key_hash: "" },
  ];

  const result = filterPublicClaims(claims);

  assert.deepEqual(
    result.map((c) => c.id),
    [7, 6, 5, 4]
  );
});

test("excludes malformed ids and non-object entries", () => {
  const items: unknown[] = [
    null,
    undefined,
    "not-an-object",
    42,
    {},
    { id: 0 },
    { id: -1 },
    { id: 1.5 },
    { id: Number.NaN },
    { id: Number.POSITIVE_INFINITY },
    { id: Number.NEGATIVE_INFINITY },
    { id: "12" },
    { id: null },
    { id: 7 },
    { id: 2 },
  ];

  const result = filterPublicClaims(items);

  assert.deepEqual(result, [{ id: 7 }, { id: 2 }]);
});

test("enforces default SITEMAP_CLAIM_LIMIT and custom result limits", () => {
  const total = SITEMAP_CLAIM_LIMIT + 25;
  const claims = Array.from({ length: total }, (_, idx) => ({ id: idx + 1 }));

  const defaultLimited = filterPublicClaims(claims);
  assert.equal(defaultLimited.length, SITEMAP_CLAIM_LIMIT);
  assert.equal(defaultLimited[0]?.id, total);
  assert.equal(
    defaultLimited[defaultLimited.length - 1]?.id,
    total - SITEMAP_CLAIM_LIMIT + 1
  );

  const customLimited = filterPublicClaims(claims, 3);
  assert.deepEqual(
    customLimited.map((c) => c.id),
    [total, total - 1, total - 2]
  );

  const flooredLimited = filterPublicClaims(claims, 2.9);
  assert.deepEqual(
    flooredLimited.map((c) => c.id),
    [total, total - 1]
  );
});

test("returns an empty array for non-positive or non-finite limits", () => {
  const claims = [{ id: 1 }, { id: 2 }, { id: 3 }];

  assert.deepEqual(filterPublicClaims(claims, 0), []);
  assert.deepEqual(filterPublicClaims(claims, -5), []);
  assert.deepEqual(filterPublicClaims(claims, Number.NaN), []);
  assert.deepEqual(filterPublicClaims(claims, Number.POSITIVE_INFINITY), []);
  assert.deepEqual(filterPublicClaims(claims, Number.NEGATIVE_INFINITY), []);
});
