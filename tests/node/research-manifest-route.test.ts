import assert from "node:assert/strict";
import test from "node:test";

import { GET } from "../../app/api/research/manifest/route";
import { RESEARCH_ADAPTERS } from "../../lib/research/adapters";
import { CATEGORY_POLICIES } from "../../lib/research/categories";
import {
  RESEARCH_MANIFEST_CACHE_CONTROL,
  RESEARCH_MANIFEST_SCHEMA_VERSION,
  buildResearchManifest,
  computeResearchManifestEtag,
} from "../../lib/research/manifest";

const URL = "http://localhost/api/research/manifest";

test("GET /api/research/manifest serves cacheable manifest with ETag", async () => {
  const res = await GET(new Request(URL));

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.equal(res.headers.get("cache-control"), RESEARCH_MANIFEST_CACHE_CONTROL);

  const etag = res.headers.get("etag");
  assert.ok(etag && etag.startsWith('W/"research-manifest-v1-'));

  const body = await res.json();
  assert.deepEqual(body, {
    schemaVersion: RESEARCH_MANIFEST_SCHEMA_VERSION,
    adapters: RESEARCH_ADAPTERS,
    categories: CATEGORY_POLICIES,
  });
});

test("matching If-None-Match returns 304 with validators and no body", async () => {
  const first = await GET(new Request(URL));
  const etag = first.headers.get("etag");
  assert.ok(etag);

  for (const ifNoneMatch of [etag, etag.replace(/^W\//, ""), `"stale-etag", ${etag}`, "*"]) {
    const res = await GET(new Request(URL, { headers: { "if-none-match": ifNoneMatch } }));
    assert.equal(res.status, 304, `expected 304 for If-None-Match: ${ifNoneMatch}`);
    assert.equal(res.headers.get("etag"), etag);
    assert.equal(res.headers.get("cache-control"), RESEARCH_MANIFEST_CACHE_CONTROL);
    assert.equal(await res.text(), "");
  }
});

test("non-matching If-None-Match returns the full 200 response", async () => {
  const res = await GET(new Request(URL, { headers: { "if-none-match": 'W/"other-etag"' } }));

  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('"schemaVersion":1'));
});

test("ETag is stable for the same content and changes when adapters or categories change", () => {
  const baseBody = JSON.stringify(buildResearchManifest());
  const baseEtag = computeResearchManifestEtag(baseBody);

  assert.equal(computeResearchManifestEtag(JSON.stringify(buildResearchManifest())), baseEtag);

  const changedAdapters = RESEARCH_ADAPTERS.map((adapter, index) =>
    index === 0 ? { ...adapter, freshnessSeconds: adapter.freshnessSeconds + 1 } : adapter,
  );
  const adapterEtag = computeResearchManifestEtag(
    JSON.stringify(buildResearchManifest(changedAdapters, CATEGORY_POLICIES)),
  );
  assert.notEqual(adapterEtag, baseEtag, "adapter change must change the ETag");

  const changedCategories = CATEGORY_POLICIES.map((policy, index) =>
    index === 0 ? { ...policy, minIndependentSources: policy.minIndependentSources + 1 } : policy,
  );
  const categoryEtag = computeResearchManifestEtag(
    JSON.stringify(buildResearchManifest(RESEARCH_ADAPTERS, changedCategories)),
  );
  assert.notEqual(categoryEtag, baseEtag, "category policy change must change the ETag");

  const addedAdapter = [...RESEARCH_ADAPTERS, { ...RESEARCH_ADAPTERS[0], id: "extra-v1" }];
  const addedEtag = computeResearchManifestEtag(
    JSON.stringify(buildResearchManifest(addedAdapter, CATEGORY_POLICIES)),
  );
  assert.notEqual(addedEtag, baseEtag, "added adapter must change the ETag");
});
