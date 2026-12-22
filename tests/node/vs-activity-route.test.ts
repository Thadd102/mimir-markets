/**
 * GET /api/vs/[id]/activity against a stubbed Soroban RPC.
 *
 * Only the RPC client's own methods are replaced, and they answer with real XDR,
 * so claim decoding, the on-chain invite-hash check and event decoding all run.
 * The read index is an empty fake pool: every claim read goes to the contract.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, beforeEach, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import {
  Address,
  SorobanDataBuilder,
  StrKey,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from "@stellar/stellar-sdk";

import { GET } from "../../app/api/vs/[id]/activity/route";
import type { ActivityRow as HookActivityRow } from "../../hooks/useVsDetail";
import { DEFAULT_RULES, consume, resetRateLimits } from "../../lib/api/rate-limit";
import { inviteKeyHash } from "../../lib/invite-key";
import type { ActivityRow } from "../../lib/server/contract-activity";
import { VS_CACHE_HEADERS } from "../../lib/server/vs-cache";
import { MimirMarket } from "../../sdk/contracts";

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const CREATOR = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const CHALLENGER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));

const PUBLIC_ID = 7;
const PRIVATE_ID = 8;
const QUIET_ID = 9;
const MISSING_ID = 404;
const INVITE_KEY = "correct-horse-battery-staple";
const LATEST_LEDGER = 5_000;

const cacheDir = mkdtempSync(path.join(tmpdir(), "vs-activity-"));
process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID = CONTRACT_ID;
process.env.PROVEN_CACHE_DIR = cacheDir;
process.env.DATABASE_URL = "postgres://fake/mimir";

const emptyQuery = async () => ({ rows: [], rowCount: 0 });
const emptyPool = {
  query: emptyQuery,
  connect: async () => ({ query: emptyQuery, release: () => {} }),
};
Object.assign(globalThis, {
  __mimirDbPool: emptyPool,
  __mimirDbReady: Promise.resolve(emptyPool),
});

after(() => rmSync(cacheDir, { recursive: true, force: true }));
beforeEach(() => resetRateLimits());

// ── Contract reads ────────────────────────────────────────────────────────────

const { spec } = new MimirMarket.Client({
  contractId: CONTRACT_ID,
  rpcUrl: "http://127.0.0.1:1",
  allowHttp: true,
  networkPassphrase: "Test SDF Network ; September 2015",
});

function claimStruct(isPrivate: boolean): MimirMarket.Claim {
  return {
    category: "crypto",
    challenger_claims: 0,
    challenger_count: 0,
    confidence: 0,
    context_hash: Buffer.alloc(32),
    counter_position: "No",
    created_at: 1_760_000_000n,
    creator: CREATOR,
    creator_position: "Yes",
    creator_stake: 50_000_000n,
    deadline: 1_790_000_000n,
    evidence_hash: undefined,
    fees: {
      agent_owner_fee_bps: 0,
      agent_owner_recipient: undefined,
      platform_fee_bps: 0,
      platform_recipient: undefined,
    },
    market: {
      challenger_payout_bps: 0,
      handicap_line: "",
      invite_key_hash: isPrivate ? Buffer.from(inviteKeyHash(INVITE_KEY)) : undefined,
      is_private: isPrivate,
      market_type: "binary",
      max_challengers: 0,
      odds_mode: "pool",
      settlement_rule: "",
    },
    parent_id: 0n,
    question: "Will it settle?",
    remaining_escrow: 50_000_000n,
    reserved_creator_liability: 0n,
    resolution_summary: "",
    resolution_url: "https://example.com",
    revision: 1,
    state: MimirMarket.ClaimState.Open,
    total_challenger_stake: 0n,
    winner_side: MimirMarket.WinnerSide.None,
  };
}

const CLAIMS = new Map([
  [PUBLIC_ID, claimStruct(false)],
  [PRIVATE_ID, claimStruct(true)],
  [QUIET_ID, claimStruct(false)],
]);

function contractAnswer(method: string, claimId: number): unknown {
  if (method === "get_platform_stats") return { balance: 0n, fees_accrued: 0n, fees_claimed: 0n, resolved: 0n, total_claims: 0n };
  if (method === "get_challenger_list") return [];
  const claim = CLAIMS.get(claimId);
  return method === "get_claim_market_config" ? claim?.market : claim;
}

async function simulate(tx: Transaction): Promise<rpc.Api.SimulateTransactionResponse> {
  const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
  const method = call.functionName().toString();
  const answer = contractAnswer(method, Number(call.args()[0] ? scValToNative(call.args()[0]) : 0));
  const base = { _parsed: true as const, id: "1", latestLedger: LATEST_LEDGER, events: [] };
  if (answer === undefined) {
    return { ...base, error: "HostError: Error(Contract, #12)" };
  }
  const output = spec.getFunc(method).outputs()[0];
  const type =
    output.switch().name === "scSpecTypeResult" ? output.result().okType() : output;
  return {
    ...base,
    minResourceFee: "0",
    transactionData: new SorobanDataBuilder(),
    result: { auth: [], retval: spec.nativeToScVal(answer, type) },
  };
}

// ── Contract events ───────────────────────────────────────────────────────────

function event(
  name: string,
  claimId: number,
  ledger: number,
  actor: string | null,
  value: xdr.ScVal,
): rpc.Api.EventResponse {
  return {
    topic: [
      xdr.ScVal.scvSymbol(name),
      nativeToScVal(BigInt(claimId), { type: "u64" }),
      ...(actor ? [new Address(actor).toScVal()] : []),
    ],
    value,
    ledger,
    ledgerClosedAt: new Date(ledger * 1_000).toISOString(),
    txHash: `tx-${ledger}`,
  } as unknown as rpc.Api.EventResponse;
}

const created = (claimId: number, ledger: number) =>
  event("claim_created", claimId, ledger, CREATOR,
    nativeToScVal({ category: "crypto" }, { type: { category: ["symbol", "string"] } }));

const challenged = (claimId: number, ledger: number) =>
  event("claim_challenged", claimId, ledger, CHALLENGER,
    nativeToScVal({ stake: 250_000_000n }, { type: { stake: ["symbol", "i128"] } }));

const EVENTS = [
  created(PUBLIC_ID, 1_000),
  created(PRIVATE_ID, 1_001),
  challenged(PUBLIC_ID, 1_002),
  challenged(PRIVATE_ID, 1_003),
];

function expectedRows(claimId: number, createdAt: number, challengedAt: number): ActivityRow[] {
  // Checked against both declarations: the hook keeps a client-safe copy of the row type.
  const rows = [
    {
      kind: "challenged",
      claimId,
      actor: CHALLENGER,
      stakeUsdc: 25,
      txHash: `tx-${challengedAt}`,
      ledger: challengedAt,
      at: challengedAt,
    },
    {
      kind: "created",
      claimId,
      actor: CREATOR,
      stakeUsdc: 0,
      txHash: `tx-${createdAt}`,
      ledger: createdAt,
      at: createdAt,
      category: "crypto",
    },
  ] satisfies HookActivityRow[];
  return rows;
}

// ── Harness ───────────────────────────────────────────────────────────────────

function stubRpc(t: TestContext, opts: { scanError?: Error } = {}) {
  const server = rpc.Server.prototype;
  const simulations = t.mock.method(server, "simulateTransaction", simulate as never);
  t.mock.method(server, "getHealth", async () => ({
    status: "healthy" as const,
    latestLedger: LATEST_LEDGER,
    oldestLedger: 1,
    ledgerRetentionWindow: LATEST_LEDGER,
  }));
  const scans = t.mock.method(server, "getEvents", async () => {
    if (opts.scanError) throw opts.scanError;
    return { events: EVENTS, cursor: "", latestLedger: LATEST_LEDGER } as unknown as rpc.Api.GetEventsResponse;
  });
  return {
    scanCount: () => scans.mock.callCount(),
    simulationCount: () => simulations.mock.callCount(),
  };
}

function callRoute(id: number | string, headers: Record<string, string> = {}) {
  return GET(new NextRequest(`http://localhost/api/vs/${id}/activity`, { headers }), {
    params: Promise.resolve({ id: String(id) }),
  });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: Record<string, unknown> }).error;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test("a public market returns only its own rows, newest first", async (t) => {
  stubRpc(t);
  const res = await callRoute(PUBLIC_ID);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { rows: expectedRows(PUBLIC_ID, 1_000, 1_002) });
  assert.equal(res.headers.get("cache-control"), VS_CACHE_HEADERS["Cache-Control"]);
  assert.match(res.headers.get("vary") ?? "", /x-invite-key/);
});

test("the right invite key unlocks a private market and is never shared-cached", async (t) => {
  stubRpc(t);
  const res = await callRoute(PRIVATE_ID, { "x-invite-key": INVITE_KEY });

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { rows: expectedRows(PRIVATE_ID, 1_001, 1_003) });
  assert.equal(res.headers.get("cache-control"), "private, no-store");
});

test("a private market without its key looks like a missing one and is never scanned", async (t) => {
  const { scanCount } = stubRpc(t);
  const missing = await callRoute(MISSING_ID);
  const noKey = await callRoute(PRIVATE_ID);
  const wrongKey = await callRoute(PRIVATE_ID, { "x-invite-key": "wrong-key" });

  const missingBody = await missing.text();
  assert.equal(JSON.parse(missingBody).error.code, "not_found");
  for (const res of [noKey, wrongKey]) {
    assert.equal(await res.text(), missingBody);
  }
  for (const res of [missing, noKey, wrongKey]) {
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal(scanCount(), 0);
});

test("malformed ids and invite keys are refused before any RPC read", async (t) => {
  const { scanCount, simulationCount } = stubRpc(t);
  for (const id of ["abc", "0", "1.5"]) {
    const res = await callRoute(id);
    assert.equal(res.status, 400, id);
    assert.deepEqual(await errorOf(res), {
      code: "invalid_request",
      message: "Invalid VS id",
      retryable: false,
      field: "id",
    });
  }

  const res = await callRoute(PRIVATE_ID, { "x-invite-key": "not a key!" });
  assert.equal(res.status, 400);
  assert.deepEqual(await errorOf(res), {
    code: "invalid_request",
    message: "Invalid invite key",
    retryable: false,
    field: "x-invite-key",
  });
  assert.equal(scanCount() + simulationCount(), 0);
});

test("a failed event scan is a retryable 503, not an empty timeline", async (t) => {
  t.mock.method(console, "warn", () => {});
  stubRpc(t, { scanError: new Error("rpc rate limited") });
  const res = await callRoute(PUBLIC_ID);

  assert.equal(res.status, 503);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  const error = await errorOf(res);
  assert.equal(error.code, "upstream_unavailable");
  assert.equal(error.retryable, true);
});

test("a market with no retained events returns an empty list", async (t) => {
  const { scanCount } = stubRpc(t);
  const res = await callRoute(QUIET_ID);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { rows: [] });
  assert.equal(scanCount(), 1);
});

test("requests over the public_read limit get 429 before any RPC read", async (t) => {
  const { scanCount, simulationCount } = stubRpc(t);
  const ip = "203.0.113.10";
  const ipRule = DEFAULT_RULES.find((rule) => rule.dimension === "ip")!;
  for (let i = 0; i < ipRule.limit; i += 1) {
    await consume({ route: "/api/vs/[id]/activity", ip });
  }

  const res = await callRoute(PRIVATE_ID, { "x-forwarded-for": ip, "x-invite-key": "guess" });
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  assert.equal((await errorOf(res)).code, "rate_limited");
  assert.equal(scanCount() + simulationCount(), 0);
});
