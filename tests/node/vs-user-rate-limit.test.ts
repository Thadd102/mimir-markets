import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { NextRequest } from "next/server";

import { GET } from "../../app/api/vs/user/[address]/route";
import {
  DEFAULT_RULES,
  FORCE_REFRESH_PUBLIC_RULES,
  resetRateLimits,
} from "../../lib/api/rate-limit";

const VALID_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const INVALID_ADDRESS = "not-a-stellar-address";

function makeRequest(path: string, ip: string): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: { "x-forwarded-for": ip },
  });
}

async function callRoute(path: string, ip: string, address = INVALID_ADDRESS) {
  return GET(makeRequest(path, ip), {
    params: Promise.resolve({ address }),
  });
}

beforeEach(() => {
  resetRateLimits();
});

test("normal public_read requests are rate-limited by DEFAULT_RULES and return 429 with retry-after", async () => {
  const ipRule = DEFAULT_RULES.find((r) => r.dimension === "ip");
  assert.ok(ipRule, "DEFAULT_RULES must include an ip rule");

  const ip = "203.0.113.10";
  for (let i = 0; i < ipRule.limit; i += 1) {
    const res = await callRoute(`/api/vs/user/${INVALID_ADDRESS}`, ip);
    assert.equal(res.status, 400, `request ${i + 1} should pass rate limit`);
  }

  const blocked = await callRoute(`/api/vs/user/${INVALID_ADDRESS}`, ip);
  assert.equal(blocked.status, 429);

  const retryAfter = blocked.headers.get("retry-after");
  assert.ok(retryAfter && Number(retryAfter) > 0, "429 response must include positive retry-after header");

  const body = (await blocked.json()) as {
    error: { code: string; retryable: boolean; retryAfterSeconds?: number; message: string };
  };
  assert.equal(body.error.code, "rate_limited");
  assert.equal(body.error.retryable, true);
  assert.equal(String(body.error.retryAfterSeconds), retryAfter);
  assert.match(body.error.message, /ip limit exceeded/);
});

test("refresh=1 applies stricter per-IP bucket without blocking normal cached reads", async () => {
  const refreshIpRule = FORCE_REFRESH_PUBLIC_RULES.find((r) => r.dimension === "ip");
  assert.ok(refreshIpRule, "FORCE_REFRESH_PUBLIC_RULES must include an ip rule");

  const ip = "203.0.113.20";
  for (let i = 0; i < refreshIpRule.limit; i += 1) {
    const res = await callRoute(`/api/vs/user/${INVALID_ADDRESS}?refresh=1`, ip);
    assert.equal(res.status, 400, `refresh request ${i + 1} should pass rate limit`);
  }

  const blockedRefresh = await callRoute(`/api/vs/user/${INVALID_ADDRESS}?refresh=1`, ip);
  assert.equal(blockedRefresh.status, 429);

  const retryAfter = blockedRefresh.headers.get("retry-after");
  assert.ok(retryAfter && Number(retryAfter) > 0, "429 refresh response must include positive retry-after header");

  const body = (await blockedRefresh.json()) as {
    error: { code: string; retryable: boolean; retryAfterSeconds?: number; message: string };
  };
  assert.equal(body.error.code, "rate_limited");
  assert.equal(body.error.retryable, true);
  assert.equal(String(body.error.retryAfterSeconds), retryAfter);
  assert.match(body.error.message, /ip limit exceeded/);

  // Normal cached read from the same IP is still well below the default 300/min cap.
  const cachedRead = await callRoute(`/api/vs/user/${INVALID_ADDRESS}`, ip);
  assert.equal(cachedRead.status, 400);
});

test("refresh=1 route bucket is isolated from the normal user VS route bucket", async () => {
  const refreshRouteRule = FORCE_REFRESH_PUBLIC_RULES.find((r) => r.dimension === "route");
  assert.ok(refreshRouteRule, "FORCE_REFRESH_PUBLIC_RULES must include a route rule");

  for (let i = 0; i < refreshRouteRule.limit; i += 1) {
    const res = await callRoute(`/api/vs/user/${INVALID_ADDRESS}?refresh=1`, `198.51.100.${i + 1}`);
    assert.equal(res.status, 400, `distinct-IP refresh ${i + 1} should pass`);
  }

  const blockedRoute = await callRoute(`/api/vs/user/${INVALID_ADDRESS}?refresh=1`, "198.51.100.250");
  assert.equal(blockedRoute.status, 429);
  assert.ok(Number(blockedRoute.headers.get("retry-after")) > 0);
  const body = (await blockedRoute.json()) as { error: { code: string; message: string } };
  assert.equal(body.error.code, "rate_limited");
  assert.match(body.error.message, /route limit exceeded/);

  // Normal cached read from another IP is unaffected by the exhausted refresh route bucket.
  const normalRead = await callRoute(`/api/vs/user/${INVALID_ADDRESS}`, "198.51.100.251");
  assert.equal(normalRead.status, 400);
});

test("invalid refresh value returns 400 invalid_request and does not use the forced-refresh bucket", async () => {
  const res = await callRoute(`/api/vs/user/${VALID_ADDRESS}?refresh=2`, "203.0.113.30", VALID_ADDRESS);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: { code: string; field?: string } };
  assert.equal(body.error.code, "invalid_request");
  assert.equal(body.error.field, "refresh");
});
