/*
 * POST /api/analytics/event — the only way a browser event reaches PostHog.
 *
 * Exists so the actor salt never leaves the server (see lib/analytics/server.ts)
 * and so redaction cannot be skipped by a client. Always answers 204: analytics
 * must never surface an error to a user, and a body would only invite clients to
 * branch on it.
 *
 * Traced, because the ingest request is server-side telemetry like any other: a
 * capture that silently stops looks identical to a page nobody visited. Note what
 * the trace id here does and does not mean — it identifies THIS ingest, not the
 * navigation that produced the event. A browser may not assert a trace id of its
 * own, so the one in the response belongs to the server and only a client that
 * already held an id we minted would match it.
 *
 * Rate-limited per IP before the body is read, so a flood from one client cannot
 * exhaust server memory or PostHog quota. The byte cap applies regardless of
 * whether Content-Length is present: the body stream is read incrementally and
 * abandoned as soon as it passes MAX_EVENT_PAYLOAD_BYTES, so a chunked oversized
 * body is never buffered in full or reaches the parse or capture step.
 */

import { NextResponse, type NextRequest } from "next/server";
import { capture, type CaptureArgs } from "@/lib/analytics/server";
import { isAnalyticsEvent } from "@/lib/analytics/events";
import { MAX_EVENT_PAYLOAD_BYTES, trimProperties } from "@/lib/analytics/redact";
import { tracedRoute } from "@/lib/ops/trace-http";
import { clientIpFrom } from "@/lib/api/origin";
import { consume, ANALYTICS_INGEST_RULES } from "@/lib/api/rate-limit";

export const dynamic = "force-dynamic";

/** Do Not Track / Global Privacy Control at the HTTP layer. */
function serverSideOptOut(req: Request | NextRequest): boolean {
  return req.headers.get("dnt") === "1" || req.headers.get("sec-gpc") === "1";
}

/**
 * Read at most `maxBytes` of the request body. Returns null (and cancels the
 * stream) as soon as the body exceeds the cap, or when it cannot be read.
 */
async function readCappedBody(req: Request | NextRequest, maxBytes: number): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function ingest(
  req: Request | NextRequest,
  captureFn: typeof capture = capture,
  consumeFn: typeof consume = consume,
): Promise<Response> {
  const noContent = new NextResponse(null, { status: 204 });

  // Opt-out check comes first: a user who opted out must never be counted, not
  // even as a refused request.
  if (serverSideOptOut(req)) return noContent;

  // Rate-limit by IP before reading the body, so a flood cannot allocate memory
  // proportional to MAX_EVENT_PAYLOAD_BYTES per request.
  const ip = clientIpFrom(req.headers);
  const rlDecision = await consumeFn(
    { ip, route: "api.analytics.event" },
    ANALYTICS_INGEST_RULES,
  );
  if (!rlDecision.allowed) return noContent;

  // Content-Length fast-reject: skip body allocation entirely when the
  // declared size already exceeds the cap.
  const contentLength = req.headers.get("content-length");
  if (contentLength) {
    const parsed = Number.parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > MAX_EVENT_PAYLOAD_BYTES) {
      return noContent;
    }
  }

  // Body byte cap — covers both normal and chunked (transfer-encoding: chunked)
  // requests where Content-Length is absent or wrong.
  const rawBody = await readCappedBody(req, MAX_EVENT_PAYLOAD_BYTES);
  if (rawBody === null) return noContent;

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return noContent;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return noContent;
  }

  const input = body as {
    event?: string;
    envelope?: Record<string, unknown>;
    properties?: Record<string, unknown>;
    address?: string | null;
    idempotencyKey?: string;
  };

  if (!input.event || !isAnalyticsEvent(input.event)) return noContent;
  const surface = input.envelope?.source_surface;
  if (typeof surface !== "string") return noContent;

  const trimmedProperties = trimProperties(input.properties);

  // A browser client may never assert it is an agent: agent events are captured
  // server-side from the workers, where the identity is actually known. Same for
  // actor_type — the client does not get to label itself.
  await captureFn({
    event: input.event,
    envelope: {
      ...(input.envelope ?? {}),
      actor_type: "human",
      source_surface: surface,
    } as CaptureArgs["envelope"],
    properties: trimmedProperties as CaptureArgs["properties"],
    address: input.address ?? null,
    isAgent: false,
    idempotencyKey: input.idempotencyKey,
    consented: true,
  });

  return noContent;
}

export const POST = tracedRoute("api.analytics.event", (req: NextRequest) => ingest(req));
