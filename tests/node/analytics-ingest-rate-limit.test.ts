/**
 * Focused coverage for the per-IP rate limit and chunked body byte cap on
 * POST /api/analytics/event (app/api/analytics/event/route.ts).
 *
 * Before this change the route had no rate limiting, and the byte cap only
 * applied when Content-Length was present — a client using chunked
 * transfer-encoding could send arbitrarily large bodies. This suite pins both
 * behaviors so a regression is immediately visible.
 *
 * Test approach
 * ─────────────
 * `ingest` accepts injectable `captureFn` and `consumeFn` parameters so we can
 * drive the rate-limiter without touching the in-memory bucket map (which is
 * process-global state shared with other test files). Every test that exercises
 * the rate limit path passes its own `consumeFn` stub; tests that exercise the
 * byte-cap path pass a `consumeFn` that always allows, isolating the two
 * concerns.
 */

import "./helpers/stubs.cjs";
import assert from "node:assert/strict";
import test from "node:test";

import { ingest } from "../../app/api/analytics/event/route";
import { MAX_EVENT_PAYLOAD_BYTES } from "../../lib/analytics/redact";
import { ANALYTICS_INGEST_RULES } from "../../lib/api/rate-limit";
import type { RateLimitDecision, RateLimitKeys, LimitRule } from "../../lib/api/rate-limit";

// ── helpers ───────────────────────────────────────────────────────────────────

function allowed(): Promise<RateLimitDecision> {
  return Promise.resolve({ allowed: true, remaining: 59 });
}

function denied(): Promise<RateLimitDecision> {
  return Promise.resolve({ allowed: false, exceeded: "ip", retryAfterSeconds: 55, remaining: 0 });
}

type ConsumeFn = (keys: RateLimitKeys, rules?: LimitRule[], now?: number) => Promise<RateLimitDecision>;

function makeRequest(
  body: string | object,
  headers: Record<string, string> = {},
): Request {
  const bodyText = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("http://localhost/api/analytics/event", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: bodyText,
  });
}

const VALID_BODY = {
  event: "market_viewed",
  envelope: { source_surface: "explorer" },
};

// ── ANALYTICS_INGEST_RULES shape ──────────────────────────────────────────────

test("ANALYTICS_INGEST_RULES exports ip and route dimensions", () => {
  const dimensions = ANALYTICS_INGEST_RULES.map((r) => r.dimension);
  assert.ok(dimensions.includes("ip"), "must include ip dimension");
  assert.ok(dimensions.includes("route"), "must include route dimension");
});

test("ANALYTICS_INGEST_RULES ip limit is generous enough for normal browsing", () => {
  const ipRule = ANALYTICS_INGEST_RULES.find((r) => r.dimension === "ip");
  assert.ok(ipRule, "ip rule must exist");
  // A normal browsing session should not trip this — allow at least 10 events
  // per minute, but cap well below DEFAULT_RULES (300) to provide a real bound.
  assert.ok(ipRule.limit >= 10, `ip limit ${ipRule.limit} is unreasonably tight`);
  assert.ok(ipRule.limit <= 300, `ip limit ${ipRule.limit} is too close to the unrestricted default`);
});

// ── rate limiting ─────────────────────────────────────────────────────────────

test("ingest calls consumeFn with the ip and route keys", async () => {
  let capturedKeys = null as RateLimitKeys | null;
  let capturedRules = null as LimitRule[] | null;

  const trackingConsume: ConsumeFn = (keys, rules) => {
    capturedKeys = keys;
    capturedRules = rules ?? null;
    return allowed();
  };

  const req = makeRequest(VALID_BODY, { "x-forwarded-for": "203.0.113.42" });
  await ingest(req, async () => ({ sent: true }) as any, trackingConsume);

  assert.ok(capturedKeys !== null, "consumeFn must be called");
  assert.equal(capturedKeys!.ip, "203.0.113.42");
  assert.equal(capturedKeys!.route, "api.analytics.event");
  assert.deepEqual(capturedRules, ANALYTICS_INGEST_RULES);
});

test("ingest drops the request silently when consumeFn denies it", async () => {
  let captured = false;
  const mockCapture = async () => { captured = true; return { sent: true }; };

  const req = makeRequest(VALID_BODY, { "x-forwarded-for": "203.0.113.1" });
  const response = await ingest(req, mockCapture as any, () => denied());

  assert.equal(response.status, 204);
  assert.equal(captured, false, "rate-limited request must not reach capture()");
});

test("ingest forwards the event when consumeFn allows it", async () => {
  let captured = false;
  const mockCapture = async () => { captured = true; return { sent: true }; };

  const req = makeRequest(VALID_BODY, { "x-forwarded-for": "203.0.113.2" });
  const response = await ingest(req, mockCapture as any, () => allowed());

  assert.equal(response.status, 204);
  assert.equal(captured, true, "allowed request must reach capture()");
});

test("ingest checks the rate limit before reading the body", async () => {
  // If the rate-limit is enforced BEFORE req.text(), a denied request must not
  // consume the body. We detect this by using a Request whose body read would
  // throw, so a premature body read surfaces as an error rather than a 204.
  let bodyRead = false;

  class BodyReadDetectingRequest extends Request {
    override async text(): Promise<string> {
      bodyRead = true;
      throw new Error("body was read on a denied request");
    }
  }

  const req = new BodyReadDetectingRequest("http://localhost/api/analytics/event", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(VALID_BODY),
  });

  const response = await ingest(req, async () => ({ sent: true }) as any, () => denied());

  assert.equal(response.status, 204);
  assert.equal(bodyRead, false, "denied request must not trigger a body read");
});

test("opt-out (DNT) skips rate limiting entirely", async () => {
  let consumed = false;
  const trackingConsume: ConsumeFn = () => { consumed = true; return allowed(); };

  const req = makeRequest(VALID_BODY, { dnt: "1" });
  const response = await ingest(req, async () => ({ sent: true }) as any, trackingConsume);

  assert.equal(response.status, 204);
  assert.equal(consumed, false, "opted-out request must exit before the rate-limit check");
});

test("opt-out (Sec-GPC) skips rate limiting entirely", async () => {
  let consumed = false;
  const trackingConsume: ConsumeFn = () => { consumed = true; return allowed(); };

  const req = makeRequest(VALID_BODY, { "sec-gpc": "1" });
  const response = await ingest(req, async () => ({ sent: true }) as any, trackingConsume);

  assert.equal(response.status, 204);
  assert.equal(consumed, false, "opted-out request must exit before the rate-limit check");
});

test("rate limit passes through requests with no IP header (ip key is undefined)", async () => {
  let capturedKeys = null as RateLimitKeys | null;
  const trackingConsume: ConsumeFn = (keys) => { capturedKeys = keys; return allowed(); };

  // No x-forwarded-for / x-real-ip / platform headers → ip is undefined
  const req = makeRequest(VALID_BODY);
  await ingest(req, async () => ({ sent: true }) as any, trackingConsume);

  assert.ok(capturedKeys !== null);
  assert.equal(capturedKeys!.ip, undefined,
    "missing IP must not be replaced with a placeholder that merges all anonymous callers into one bucket");
});

// ── chunked / no-Content-Length body byte cap ─────────────────────────────────

test("ingest drops an oversized body when Content-Length is absent (chunked)", async () => {
  // This is the scenario that was unbounded before this change: transfer-encoding
  // chunked with no Content-Length header. The fix ensures Buffer.byteLength is
  // checked on the resolved body string regardless of how it arrived.
  let captured = false;
  const mockCapture = async () => { captured = true; return { sent: true }; };

  // Build a body that exceeds the byte cap without a Content-Length header.
  const bigBody = JSON.stringify({
    event: "market_viewed",
    envelope: { source_surface: "home" },
    properties: { pad: "x".repeat(MAX_EVENT_PAYLOAD_BYTES + 100) },
  });

  const req = new Request("http://localhost/api/analytics/event", {
    method: "POST",
    // Deliberately omit content-length to simulate chunked transfer-encoding.
    headers: { "content-type": "application/json" },
    body: bigBody,
  });

  const response = await ingest(req, mockCapture as any, () => allowed());

  assert.equal(response.status, 204);
  assert.equal(captured, false, "oversized chunked body must be dropped before capture()");
});

test("ingest accepts a body at exactly the byte cap (boundary — no Content-Length)", async () => {
  // The cap is a strict greater-than, so a body of exactly MAX bytes must pass.
  // We build a minimal valid event and pad the properties to land right on the limit.
  let captured = false;
  const mockCapture = async () => { captured = true; return { sent: true }; };

  const envelope = { source_surface: "explorer" };
  const prefix = JSON.stringify({ event: "market_viewed", envelope, properties: { pad: "" } });
  // The pad value needs to bring the total to exactly MAX_EVENT_PAYLOAD_BYTES.
  const overhead = Buffer.byteLength(prefix, "utf8"); // the pad's quotes stay in the final body
  const pad = "a".repeat(Math.max(0, MAX_EVENT_PAYLOAD_BYTES - overhead));
  const atCapBody = JSON.stringify({ event: "market_viewed", envelope, properties: { pad } });

  // Confirm our construction lands exactly on the cap.
  assert.equal(Buffer.byteLength(atCapBody, "utf8"), MAX_EVENT_PAYLOAD_BYTES);

  const req = new Request("http://localhost/api/analytics/event", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: atCapBody,
  });

  const response = await ingest(req, mockCapture as any, () => allowed());
  assert.equal(response.status, 204);
  assert.equal(captured, true, "body at the byte cap must not be dropped");
});

test("ingest drops a chunked body that is one byte over the cap", async () => {
  let captured = false;
  const mockCapture = async () => { captured = true; return { sent: true }; };

  // Build the smallest body that exceeds the cap by exactly one byte.
  const envelope = { source_surface: "home" };
  const prefix = JSON.stringify({ event: "market_viewed", envelope, properties: { pad: "" } });
  const overhead = Buffer.byteLength(prefix, "utf8") - 2;
  const pad = "a".repeat(MAX_EVENT_PAYLOAD_BYTES - overhead + 1); // one byte over
  const overCapBody = JSON.stringify({ event: "market_viewed", envelope, properties: { pad } });

  assert.ok(
    Buffer.byteLength(overCapBody, "utf8") > MAX_EVENT_PAYLOAD_BYTES,
    `test body is ${Buffer.byteLength(overCapBody, "utf8")} bytes, expected > ${MAX_EVENT_PAYLOAD_BYTES}`,
  );

  const req = new Request("http://localhost/api/analytics/event", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: overCapBody,
  });

  const response = await ingest(req, mockCapture as any, () => allowed());
  assert.equal(response.status, 204);
  assert.equal(captured, false, "body one byte over the cap must be dropped");
});

test("ingest drops a multibyte UTF-8 chunked body that exceeds the byte cap", async () => {
  // '🔥' is 4 UTF-8 bytes but 2 JS characters. A naive character-count check
  // would miss this; Buffer.byteLength is the correct gate.
  let captured = false;
  const mockCapture = async () => { captured = true; return { sent: true }; };

  const emojiStr = "🔥".repeat(17_000); // 68,000 bytes > 65,536
  const bigBody = JSON.stringify({
    event: "market_viewed",
    envelope: { source_surface: "home" },
    properties: { test: emojiStr },
  });

  const req = new Request("http://localhost/api/analytics/event", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: bigBody,
  });

  const response = await ingest(req, mockCapture as any, () => allowed());
  assert.equal(response.status, 204);
  assert.equal(captured, false, "oversized multibyte UTF-8 chunked body must be dropped");
});

test("Content-Length fast-reject still fires before the rate-limit-allowed body read", async () => {
  // When Content-Length is present and over the cap, the route skips reading
  // the body entirely. This is a pre-existing behavior; we confirm it is
  // preserved after the rate-limit was added.
  let captured = false;
  const mockCapture = async () => { captured = true; return { sent: true }; };

  const req = makeRequest(
    { event: "market_viewed", envelope: { source_surface: "home" } },
    { "content-length": String(MAX_EVENT_PAYLOAD_BYTES + 500) },
  );

  const response = await ingest(req, mockCapture as any, () => allowed());
  assert.equal(response.status, 204);
  assert.equal(captured, false, "oversized Content-Length must still be rejected after rate-limit passes");
});

test("an endless chunked body is cancelled once it passes the cap, without buffering it", async () => {
  const chunk = new Uint8Array(1024).fill(0x61);
  let pulls = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  const req = new Request("http://localhost/api/analytics/event", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    duplex: "half",
  } as RequestInit);
  let captured = false;
  const capture = async () => { captured = true; return { sent: true }; };
  const res = await ingest(req, capture as never, allowed);
  assert.equal(res.status, 204);
  assert.equal(captured, false);
  assert.equal(cancelled, true, "the stream is cancelled at the cap");
  assert.ok(pulls <= Math.ceil(MAX_EVENT_PAYLOAD_BYTES / chunk.byteLength) + 2, `read ${pulls} chunks`);
});
