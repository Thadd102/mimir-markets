/**
 * `/api/council/vote` refuses a malformed `history` before the paywall quotes or
 * verifies anything.
 *
 * The real route and the real x402 stack run here; only these seams are replaced:
 *
 *   - `server-only` resolves to a no-op;
 *   - `createHorizonServer()` returns an in-memory Horizon that counts reads, so
 *     "payment verification never ran" is an observed zero, not an assumption;
 *   - the route's claim read and persona evaluator are stubs, the evaluator
 *     recording the history it was handed.
 */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentRequirements } from "@x402/core/types";
import { NextRequest, type NextResponse } from "next/server";

import type { HorizonPaymentOperation } from "../../lib/x402/stellar-scheme";

// No database: payment fixtures must never be written to a real one. Selling is
// not paused, and quotes use the default freshness window (read at load time).
delete process.env.DATABASE_URL;
delete process.env.TURSO_DATABASE_URL;
delete process.env.MIMIR_PAUSE_X402_SELLING;
delete process.env.MIMIR_PAUSE_X402_SELLING_REASON;
delete process.env.X402_PAYMENT_MAX_AGE_MS;

// ── Seams ────────────────────────────────────────────────────────────────────

interface FixtureLedgerRecord {
  createdAtMs: number;
  successful: boolean;
  operations: HorizonPaymentOperation[];
}

const ledger = new Map<string, FixtureLedgerRecord>();
let horizonReads = 0;

function inMemoryHorizon() {
  const read = (hash: string): FixtureLedgerRecord => {
    horizonReads += 1;
    const record = ledger.get(hash.toLowerCase());
    if (!record) {
      const missing: Error & { response?: { status: number } } = new Error(`transaction ${hash} is not in the fixture ledger`);
      missing.response = { status: 404 };
      throw missing;
    }
    return record;
  };
  return {
    transactions: () => ({
      transaction: (hash: string) => ({
        call: async () => {
          const record = read(hash);
          return { successful: record.successful, created_at: new Date(record.createdAtMs).toISOString() };
        },
      }),
    }),
    operations: () => ({
      forTransaction: (hash: string) => ({
        limit: () => ({ call: async () => ({ records: read(hash).operations }) }),
      }),
    }),
  };
}

/** Every history the persona evaluator was asked to vote with. */
const evaluatedHistories: string[][] = [];

const STELLAR_SCHEME_PATH = path.resolve(__dirname, "../../lib/x402/stellar-scheme.ts");
const VOTE_ROUTE_PATH = path.resolve(__dirname, "../../app/api/council/vote/route.ts");

function installSeams(): void {
  const loader = require("node:module") as {
    _load(request: string, parent: NodeModule | undefined, isMain: boolean): unknown;
  };
  const originalLoad = loader._load;
  loader._load = function loadWithSeams(request: string, parent: NodeModule | undefined, isMain: boolean): unknown {
    if (request === "server-only") return {};
    if (request === "../stellar" && parent?.filename === STELLAR_SCHEME_PATH) {
      const stellar = originalLoad.call(this, request, parent, isMain) as typeof import("../../lib/stellar");
      return { ...stellar, createHorizonServer: inMemoryHorizon as unknown as typeof stellar.createHorizonServer };
    }
    if (parent?.filename === VOTE_ROUTE_PATH) {
      if (request === "@/lib/contract") {
        return {
          readClaimRaw: async (claimId: number) => ({
            id: claimId,
            question: "Fixture claim",
            resolution_url: "",
            category: "general",
          }),
        };
      }
      if (request === "@/agents/council/shared/persona-llm") {
        return {
          evaluateClaimAsPersona: async (_persona: unknown, _claim: unknown, _evidence: string, history: string[]) => {
            evaluatedHistories.push(history);
            return { verdict: "CHALLENGERS_WIN", confidence: 80, explanation: "fixture" };
          },
        };
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };
}

installSeams();

const { GET } = require("../../app/api/council/vote/route") as typeof import("../../app/api/council/vote/route");
const { consumedSettlementsCount, resetConsumedSettlements } =
  require("../../lib/x402/stellar-scheme") as typeof import("../../lib/x402/stellar-scheme");
const { FIXTURE_SELLER_PUBLIC, nextTxHash, signedProof, toPaymentPayload } =
  require("./x402-fixtures") as typeof import("./x402-fixtures");

const PERSONA = "optimist";
const PAYOUT_ENV = "COUNCIL_OPTIMIST_PUBLIC";
const UNPAID_PERSONA_ENV = "COUNCIL_PESSIMIST_PUBLIC";
process.env[PAYOUT_ENV] = FIXTURE_SELLER_PUBLIC;
delete process.env[UNPAID_PERSONA_ENV];

let ipCounter = 0;

function voteUrl(history?: string | string[], persona = PERSONA): string {
  const params = new URLSearchParams({ claimId: "12", persona });
  for (const value of history === undefined ? [] : [history].flat()) params.append("history", value);
  return `/api/council/vote?${params.toString()}`;
}

function request(url: string, paymentSignature?: string): NextRequest {
  ipCounter += 1;
  const headers = new Headers({ "x-forwarded-for": `198.51.100.${ipCounter % 250}` });
  if (paymentSignature) headers.set("payment-signature", paymentSignature);
  return new NextRequest(`http://localhost${url}`, { method: "GET", headers });
}

async function quote(url: string): Promise<PaymentRequirements> {
  const response = await GET(request(url));
  assert.equal(response.status, 402, "a valid unpaid vote request must be quoted");
  const header = response.headers.get("payment-required");
  assert.ok(header, "the 402 must carry a PAYMENT-REQUIRED quote");
  const accept = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { accepts?: PaymentRequirements[] })
    .accepts?.[0];
  assert.ok(accept, "the quote carries no accepts");
  return accept;
}

function stagePayment(accept: PaymentRequirements): string {
  const transaction = nextTxHash();
  const proof = signedProof(transaction, accept);
  const [assetCode, assetIssuer] = accept.asset.split(":");
  ledger.set(transaction.toLowerCase(), {
    createdAtMs: Date.now() - 2_000,
    successful: true,
    operations: [
      {
        type: "payment",
        from: proof.payer,
        to: accept.payTo,
        asset_type: "credit_alphanum4",
        asset_code: assetCode,
        asset_issuer: assetIssuer,
        amount: (Number(BigInt(accept.amount)) / 10_000_000).toFixed(7),
        transaction_successful: true,
      },
    ],
  });
  return encodePaymentSignatureHeader(toPaymentPayload(proof, accept));
}

async function assertHistoryRefusal(response: NextResponse<unknown>, message: string): Promise<void> {
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("payment-required"), null, "a refused request must not be quoted");
  assert.equal(response.headers.get("payment-response"), null, "a refused request must not settle");
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = (await response.json()) as { error: Record<string, unknown> };
  assert.equal(body.error.code, "invalid_request");
  assert.equal(body.error.field, "history");
  assert.equal(body.error.message, message);
  assert.equal(body.error.retryable, false);
}

const MALFORMED: Array<[label: string, raw: string | string[], message: string]> = [
  ["a repeated history parameter", ["", "[1]"], "history must be given at most once"],
  ["malformed JSON", "{not json", "history must be valid JSON"],
  ["a JSON object", '{"a":1}', "history must be a JSON array of strings"],
  ["JSON null", "null", "history must be a JSON array of strings"],
  ["a non-string entry", JSON.stringify(["a", 1]), "history[1] must be a string"],
  ["too many entries", JSON.stringify(Array(9).fill("x")), "history must contain at most 8 entries"],
  ["an over-long entry", JSON.stringify(["y".repeat(301)]), "history[0] must be at most 300 characters"],
  ["an oversized raw value", "x".repeat(4_097), "history must be at most 4096 characters"],
  ["an oversized whitespace-only value", " ".repeat(4_097), "history must be at most 4096 characters"],
];

// ── Refused before the quote ─────────────────────────────────────────────────

for (const [label, raw, message] of MALFORMED) {
  test(`unpaid, ${label}: 400 invalid_request instead of a 402 quote`, async () => {
    const readsBefore = horizonReads;
    const evaluatedBefore = evaluatedHistories.length;

    await assertHistoryRefusal(await GET(request(voteUrl(raw))), message);

    assert.equal(horizonReads, readsBefore, "nothing may be read from Horizon");
    assert.equal(evaluatedHistories.length, evaluatedBefore, "the vote handler must not run");
  });
}

// ── Refused before verification ──────────────────────────────────────────────

for (const [label, raw, message] of MALFORMED) {
  test(`paid, ${label}: 400 before the payment is verified, and it stays unspent`, async () => {
    resetConsumedSettlements();
    const signature = stagePayment(await quote(voteUrl()));
    const readsBefore = horizonReads;
    const evaluatedBefore = evaluatedHistories.length;

    await assertHistoryRefusal(await GET(request(voteUrl(raw), signature)), message);

    assert.equal(horizonReads, readsBefore, "payment verification must not run");
    assert.equal(consumedSettlementsCount(), 0, "the payment must not be settled");
    assert.equal(evaluatedHistories.length, evaluatedBefore, "the vote handler must not run");
  });
}

// ── Existing refusals keep their precedence ──────────────────────────────────

test("an unpayable persona is still refused with its 503 when history is also malformed", async () => {
  const response = await GET(request(voteUrl("{not json", "pessimist")));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("payment-required"), null);
  const body = (await response.json()) as { error?: string; variable?: string };
  assert.equal(body.error, "payment_recipient_unavailable");
  assert.equal(body.variable, UNPAID_PERSONA_ENV);
});

// ── Valid history reaches the vote intact ────────────────────────────────────

const VALID: Array<[label: string, raw: string | undefined, expected: string[]]> = [
  ["absent history", undefined, []],
  ["an empty history parameter", "", []],
  ["a whitespace-only history parameter", " ", []],
  ["an empty array", "[]", []],
  [
    "8 entries of exactly 300 characters",
    JSON.stringify(Array.from({ length: 8 }, (_, i) => String(i).repeat(300))),
    Array.from({ length: 8 }, (_, i) => String(i).repeat(300)),
  ],
  ["empty and padded entries", JSON.stringify(["", "  padded  ", "Optimist: 70% challengers — ok"]), ["", "  padded  ", "Optimist: 70% challengers — ok"]],
];

for (const [label, raw, expected] of VALID) {
  test(`paid, ${label}: the vote runs with the history exactly as sent`, async () => {
    resetConsumedSettlements();
    const url = voteUrl(raw);
    const signature = stagePayment(await quote(url));
    const evaluatedBefore = evaluatedHistories.length;

    const response = await GET(request(url, signature));

    assert.equal(response.status, 200);
    assert.ok(response.headers.get("payment-response"), "a served vote settles");
    assert.equal(consumedSettlementsCount(), 1);
    assert.equal(evaluatedHistories.length, evaluatedBefore + 1, "the vote handler runs once");
    assert.deepEqual(evaluatedHistories.at(-1), expected);
  });
}
