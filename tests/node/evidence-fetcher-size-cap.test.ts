/**
 * evidence-fetcher-size-cap.test.ts
 *
 * Validates that every evidence body read (direct, x402-paid and Jina Reader)
 * is streamed with a hard byte cap (MAX_RESPONSE_BYTES) instead of being
 * buffered whole with response.text(). Oversize bodies must reject with a
 * typed EvidenceFetchError (kind "too_large"), must be cancelled at the cap,
 * and must never silently fall back to another fetcher.
 *
 * All tests patch globalThis.fetch so no sockets are opened. URLs use
 * https://example.com like the other evidence-fetcher tests (validateHop
 * performs a real DNS lookup for the entry URL).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { EvidenceFetchError, fetchEvidence } from "../../lib/server/evidence-fetcher";
import { MAX_RESPONSE_BYTES } from "../../lib/research/gateway";

// ── Helpers ───────────────────────────────────────────────────────────────────

type FetchMock = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Replaces globalThis.fetch for the duration of `fn`, then restores it.
 * Returns the result of `fn`.
 */
async function withFetch<T>(mock: FetchMock, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = mock as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const CHUNK = 64 * 1024;

interface StreamProbe {
  cancelled: boolean;
  pulledBytes: number;
}

/**
 * Builds a Response whose body streams `chunks` one pull at a time, so tests
 * can observe cancellation and how many bytes were actually pulled.
 */
function streamingResponse(
  chunks: Uint8Array[],
  headers: Record<string, string>,
  probe?: StreamProbe,
): Response {
  let index = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        const chunk = chunks[index];
        index += 1;
        if (probe) probe.pulledBytes += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        if (probe) probe.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(stream, { status: 200, headers });
}

function htmlChunks(totalBytes: number, chunkSize = CHUNK): Uint8Array[] {
  const body = Buffer.alloc(totalBytes, "x");
  const prefix = Buffer.from("<html><head><title>Cap Test</title></head><body>");
  const suffix = Buffer.from("</body></html>");
  prefix.copy(body, 0);
  suffix.copy(body, totalBytes - suffix.length);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < totalBytes; offset += chunkSize) {
    chunks.push(body.subarray(offset, Math.min(offset + chunkSize, totalBytes)));
  }
  return chunks;
}

function htmlResponse(totalBytes: number, headers: Record<string, string> = {}): Response {
  return streamingResponse(htmlChunks(totalBytes), {
    "content-type": "text/html; charset=utf-8",
    ...headers,
  });
}

async function assertTooLarge(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof EvidenceFetchError, `Expected EvidenceFetchError, got ${err}`);
    assert.equal(err.kind, "too_large");
    return true;
  });
}

const LONG_BODY =
  "<html><head><title>Small Page</title></head><body>" + "x".repeat(300) + "</body></html>";

// ── Direct path ───────────────────────────────────────────────────────────────

test("direct: oversized body with Content-Length above the limit rejects too_large", async () => {
  const total = MAX_RESPONSE_BYTES + 100;
  await withFetch(
    async () => htmlResponse(total, { "content-length": String(total) }),
    async () => {
      await assertTooLarge(
        fetchEvidence("https://example.com/oversized-declared", {
          disableJinaFallback: true,
        }),
      );
    },
  );
});

test("direct: oversized body with no Content-Length is stopped by counting bytes", async () => {
  const probe: StreamProbe = { cancelled: false, pulledBytes: 0 };
  const chunks = htmlChunks(MAX_RESPONSE_BYTES + 4 * CHUNK);
  await withFetch(
    async () =>
      streamingResponse(chunks, { "content-type": "text/html; charset=utf-8" }, probe),
    async () => {
      await assertTooLarge(
        fetchEvidence("https://example.com/oversized-chunked", {
          disableJinaFallback: true,
        }),
      );
    },
  );
  assert.equal(probe.cancelled, true, "stream must be cancelled once the cap is hit");
  assert.ok(
    probe.pulledBytes <= MAX_RESPONSE_BYTES + CHUNK,
    `pulled ${probe.pulledBytes} bytes, expected at most limit + one chunk`,
  );
});

test("direct: lying Content-Length (small header, big body) still rejects too_large", async () => {
  const total = MAX_RESPONSE_BYTES + CHUNK;
  await withFetch(
    async () => htmlResponse(total, { "content-length": "10" }),
    async () => {
      await assertTooLarge(
        fetchEvidence("https://example.com/lying-length", {
          disableJinaFallback: true,
        }),
      );
    },
  );
});

test("direct: body of exactly MAX_RESPONSE_BYTES succeeds", async () => {
  const snapshot = await withFetch(
    async () => htmlResponse(MAX_RESPONSE_BYTES),
    async () =>
      fetchEvidence("https://example.com/exact-limit", { disableJinaFallback: true }),
  );
  assert.equal(snapshot.fetcher, "direct");
  assert.equal(snapshot.title, "Cap Test");
  assert.ok(snapshot.text.length >= 200);
});

test("direct: body of MAX_RESPONSE_BYTES + 1 byte rejects too_large", async () => {
  await withFetch(
    async () => htmlResponse(MAX_RESPONSE_BYTES + 1),
    async () => {
      await assertTooLarge(
        fetchEvidence("https://example.com/one-over", { disableJinaFallback: true }),
      );
    },
  );
});

test("direct: normal small body still returns a direct snapshot", async () => {
  const snapshot = await withFetch(
    async () =>
      new Response(LONG_BODY, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    async () =>
      fetchEvidence("https://example.com/small", { disableJinaFallback: true }),
  );
  assert.equal(snapshot.fetcher, "direct");
  assert.equal(snapshot.title, "Small Page");
  assert.ok(snapshot.text.length >= 200);
});

test("direct: too_large never falls back to Jina", async () => {
  const requested: string[] = [];
  await withFetch(
    async (rawUrl) => {
      requested.push(rawUrl.toString());
      return htmlResponse(MAX_RESPONSE_BYTES + CHUNK);
    },
    async () => {
      // disableJinaFallback left at its default (false) on purpose.
      await assertTooLarge(fetchEvidence("https://example.com/no-fallback"));
    },
  );
  assert.ok(
    !requested.some((url) => url.startsWith("https://r.jina.ai/")),
    `Jina must not be attempted after too_large, requested: ${requested.join(", ")}`,
  );
});

test("direct: multibyte body over the byte limit rejects even when char count is under", async () => {
  // "é" is 2 bytes in UTF-8: char count stays under the limit, byte count passes it.
  const body =
    "<html><head><title>Cap Test</title></head><body>" +
    "é".repeat(MAX_RESPONSE_BYTES / 2) +
    "</body></html>";
  assert.ok(body.length < MAX_RESPONSE_BYTES, "char count must be under the limit");
  assert.ok(Buffer.byteLength(body, "utf8") > MAX_RESPONSE_BYTES, "byte count must pass it");
  await withFetch(
    async () =>
      streamingResponse([Buffer.from(body, "utf8")], {
        "content-type": "text/html; charset=utf-8",
      }),
    async () => {
      await assertTooLarge(
        fetchEvidence("https://example.com/multibyte", { disableJinaFallback: true }),
      );
    },
  );
});

// ── Paid (x402) path ──────────────────────────────────────────────────────────

test("paid: oversized paid response rejects too_large instead of falling through", async () => {
  const requested: string[] = [];
  await withFetch(
    async (rawUrl) => {
      requested.push(rawUrl.toString());
      return new Response(null, { status: 402 });
    },
    async () => {
      await assertTooLarge(
        fetchEvidence("https://example.com/paywalled", {
          paidFetch: async () => ({
            response: streamingResponse(htmlChunks(MAX_RESPONSE_BYTES + CHUNK), {
              "content-type": "text/html; charset=utf-8",
            }),
            payment: null,
          }),
        }),
      );
    },
  );
  assert.ok(
    !requested.some((url) => url.startsWith("https://r.jina.ai/")),
    "Jina must not be attempted after a paid-path too_large",
  );
});

// ── Reader (Jina) path ────────────────────────────────────────────────────────

test("reader: oversized Jina response rejects too_large", async () => {
  await withFetch(
    async (rawUrl) => {
      if (rawUrl.toString().startsWith("https://r.jina.ai/")) {
        return streamingResponse(htmlChunks(MAX_RESPONSE_BYTES + CHUNK), {
          "content-type": "text/plain; charset=utf-8",
        });
      }
      // Direct body too short to use, so the Jina fallback fires.
      return new Response("<html><body>hi</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
    async () => {
      await assertTooLarge(fetchEvidence("https://example.com/reader-oversized"));
    },
  );
});
