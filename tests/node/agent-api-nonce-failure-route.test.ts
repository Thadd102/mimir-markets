/**
 * Route-level fail-closed nonce store test (issue #1210).
 *
 * A signed mutating agent action must return retryable 503 upstream_unavailable
 * when the nonce INSERT fails, and must not execute the action.
 */

import assert from "node:assert/strict";
import test from "node:test";
import Module, { createRequire } from "node:module";
import { Keypair } from "@stellar/stellar-sdk";

const localRequire = createRequire(import.meta.url);

const state = {
  failNonceInsert: true,
  nonceInserts: 0,
  actionWrites: [] as string[],
};

const pool = {
  query: async (sql: string) => {
    const s = sql.trim();
    if (s.includes("INSERT INTO agent_api_nonces")) {
      state.nonceInserts += 1;
      if (state.failNonceInsert) throw new Error("synthetic nonce-store outage");
      return { rows: [{ nonce: "synthetic" }], rowCount: 1 };
    }
    if (
      s.includes("INSERT INTO agent_registry") ||
      s.includes("UPDATE agent_registry") ||
      s.includes("INSERT INTO agent_api_responses")
    ) {
      state.actionWrites.push(s);
    }
    return { rows: [], rowCount: 0 };
  },
  connect: async () => ({
    query: async () => ({ rows: [], rowCount: 0 }),
    release: () => {},
  }),
};

process.env.DATABASE_URL = "postgres://synthetic.invalid/mimir";
const g = globalThis as unknown as Record<string, unknown>;
g.__mimirDbPool = pool;
g.__mimirDbReady = Promise.resolve(pool);
g.__mimirAgentResponses = new Map();
g.__mimirAgentRecords = new Map();

import { AGENT_API_VERSION, agentRequestMessage, type SignedAgentRequest } from "../../lib/agents/api";
import { AUTHORITY_LEVELS, defaultLimits, type AgentRecord } from "../../lib/agents/registry";
import { _nonceCache } from "../../lib/server/nonce-store";

const owner = Keypair.random();
const operator = Keypair.random();
const AGENT_ID = "route-nonce-fail-agent";

function activeAgent(now: number): AgentRecord {
  return {
    schemaVersion: 1,
    agentId: AGENT_ID,
    ownerWallet: owner.publicKey(),
    operatorWallet: operator.publicKey(),
    payoutWallet: owner.publicKey(),
    displayName: "Route nonce failure agent",
    description: "Synthetic agent for route-level nonce failure coverage.",
    capabilities: [],
    authorityLevel: AUTHORITY_LEVELS.READ_ONLY,
    limits: defaultLimits(),
    status: "active",
    reputationBps: 0,
    createdAt: now,
    updatedAt: now,
  };
}

test("signed agent action returns retryable 503 and does not execute when the nonce insert fails", async () => {
  _nonceCache.clear();
  state.nonceInserts = 0;
  state.actionWrites = [];
  const now = Date.now();
  const agent = activeAgent(now);
  const records = g.__mimirAgentRecords as Map<string, AgentRecord>;
  assert.ok(records, "agent store should have initialized its in-memory map");
  records.set(AGENT_ID, agent);

  const unsigned = {
    version: AGENT_API_VERSION,
    agentId: AGENT_ID,
    action: "revoke" as const,
    idempotencyKey: `route-nonce-fail-${now}`,
    nonce: `route-nonce-fail-nonce-${now}`,
    signedAt: now,
    body: { reason: "route-level nonce failure test" },
  };
  const message = agentRequestMessage(unsigned as unknown as Omit<SignedAgentRequest, "signature">);
  const signature = owner.sign(Buffer.from(message, "utf8")).toString("base64");

  const req = new Request("https://mimir.example/api/agents/v1/revoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...unsigned, signature }),
  });

  // The route pulls in publish-reasoning code marked `server-only`, which is
  // irrelevant to the revoke path. Stub only that module so the real route
  // handler runs in the node test process.
  const loader = Module as unknown as { _load: (request: string, parent: { filename?: string } | null, isMain: boolean) => unknown };
  const originalLoad = loader._load;
  loader._load = function (request, parent, isMain) {
    if (request === "@/lib/reasoning/publish" || request === "server-only") return {};
    return originalLoad.call(this, request, parent, isMain);
  };
  let res: Response;
  try {
    const { POST } = localRequire("../../app/api/agents/v1/[action]/route") as {
      POST: (req: Request, context: { params: Promise<{ action: string }> }) => Promise<Response>;
    };
    res = await POST(req, { params: Promise.resolve({ action: "revoke" }) });
  } finally {
    loader._load = originalLoad;
  }
  const body = await res.json();

  assert.equal(state.nonceInserts, 1, "the route must reach the durable nonce insert");
  assert.equal(res.status, 503);
  assert.equal(body.error.code, "upstream_unavailable");
  assert.equal(body.error.retryable, true);
  assert.equal(body.error.retryAfterSeconds, 30);
  assert.equal(res.headers.get("retry-after"), "30");

  // The mutating action (revoke) must not run: the agent stays active and no
  // registry or cached-response writes happen.
  assert.equal(records.get(AGENT_ID)?.status, "active");
  assert.deepEqual(state.actionWrites, []);
});
