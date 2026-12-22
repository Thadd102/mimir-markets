import assert from "node:assert/strict";
import test, { type TestContext, beforeEach, afterEach } from "node:test";

import { evaluateClaimAsPersona, type PersonaVerdict } from "../../agents/council/shared/persona-llm";
import type { PersonaSpec } from "../../agents/council/personas";
import type { ClaimOnChain } from "../../agents/council/shared/types";

// ── Test fixtures ─────────────────────────────────────────────────────

function testPersona(overrides: Partial<PersonaSpec> = {}): PersonaSpec {
  return {
    slug: "optimist",
    displayName: "The Optimist",
    emoji: "🌞",
    bio: "Always sees the bullish case.",
    longBio: "Test optimist persona.",
    archetype: "llm-biased",
    promptBias: "You are the Optimist. Lean toward affirmative outcomes.",
    minConfidence: 75,
    stakeUsdc: 2,
    accent: {
      border: "border-amber-400/40",
      bg: "bg-amber-400/[0.06]",
      text: "text-amber-600",
      chip: "border-amber-400/40 bg-amber-400/[0.10] text-amber-700",
    },
    ...overrides,
  } as PersonaSpec;
}

function testClaim(overrides: Partial<ClaimOnChain> = {}): ClaimOnChain {
  return {
    id: 42,
    creator: "GB TEST CREATOR ADDRESS",
    question: "Will Bitcoin exceed $100,000 by end of 2026?",
    creatorPosition: "Yes",
    counterPosition: "No",
    resolutionUrl: "https://example.com/btc-resolution",
    creatorStake: 100,
    totalChallengerStake: 150,
    deadline: Math.floor(Date.now() / 1000) - 7200,
    state: "active",
    category: "crypto",
    marketType: "binary",
    challengerCount: 0,
    maxChallengers: 0,
    isPrivate: false,
    settlementRule: "Use the linked source to determine the outcome.",
    challengerAddresses: [],
    challengerStakes: [],
    ...overrides,
  };
}

// ── Stubbed model ─────────────────────────────────────────────────────

/** Canned text the stubbed Gemini model returns. Set before each call. */
let cannedLlmText = "";

function stubModel(t: TestContext, text: string): void {
  cannedLlmText = text;
  t.mock.method(globalThis, "fetch", async () =>
    new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: cannedLlmText }] } }] }),
      { status: 200 },
    ),
  );
}

function failingFetch(t: TestContext): void {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("ECONNREFUSED: api.generativelanguage.googleapis.com");
  });
}

beforeEach(() => {
  process.env.GEMINI_API_KEY = "test-gemini-key-dummy";
  cannedLlmText = "";
});

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_MODELS;
  delete process.env.LLM_PROVIDER;
  cannedLlmText = "";
});

function assertAbstain(result: PersonaVerdict, detail: string): void {
  assert.equal(result.verdict, "UNRESOLVABLE", `${detail}: expected UNRESOLVABLE`);
  assert.equal(result.confidence, 0, `${detail}: expected confidence 0`);
  assert.ok(result.explanation.includes("abstained"), `${detail}: expected abstained explanation`);
}

// ── Happy path ────────────────────────────────────────────────────────

test("evaluateClaimAsPersona: valid JSON returns the parsed verdict", async (t) => {
  stubModel(t, JSON.stringify({
    verdict: "CREATOR_WINS",
    confidence: 85,
    explanation: "The evidence clearly supports Side A.",
  }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assert.equal(result.verdict, "CREATOR_WINS");
  assert.equal(result.confidence, 85);
  assert.equal(result.explanation, "The evidence clearly supports Side A.");
});

test("evaluateClaimAsPersona: all four verdicts parse successfully", async (t) => {
  for (const verdict of ["CREATOR_WINS", "CHALLENGERS_WIN", "DRAW", "UNRESOLVABLE"] as const) {
    stubModel(t, JSON.stringify({ verdict, confidence: 75, explanation: "ok" }));
    const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
    assert.equal(result.verdict, verdict);
    assert.equal(result.confidence, 75);
  }
});

test("evaluateClaimAsPersona: fenced JSON in markdown code block is extracted", async (t) => {
  const payload = JSON.stringify({
    verdict: "CHALLENGERS_WIN",
    confidence: 72,
    explanation: "Side B is right per the linked source.",
  });
  stubModel(t, `Here is my verdict:\n\`\`\`json\n${payload}\n\`\`\`\nHope that helps.`);

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assert.equal(result.verdict, "CHALLENGERS_WIN");
  assert.equal(result.confidence, 72);
});

// ── Failure / boundary: abstain rather than throw ─────────────────────

test("evaluateClaimAsPersona: missing verdict field abstains instead of throwing", async (t) => {
  stubModel(t, JSON.stringify({ confidence: 80, explanation: "ok" }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "missing-verdict");
});

test("evaluateClaimAsPersona: verdict field is a number abstains instead of throwing", async (t) => {
  stubModel(t, JSON.stringify({ verdict: 1, confidence: 80, explanation: "ok" }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "verdict-is-number");
});

test("evaluateClaimAsPersona: invalid verdict string abstains instead of throwing", async (t) => {
  stubModel(t, JSON.stringify({ verdict: "SIDE_A", confidence: 80, explanation: "x" }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "invalid-verdict");
});

test("evaluateClaimAsPersona: wrong-case verdict abstains instead of throwing", async (t) => {
  stubModel(t, JSON.stringify({ verdict: "creator_wins", confidence: 80, explanation: "x" }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "wrong-case-verdict");
});

test("evaluateClaimAsPersona: prose with no JSON abstains instead of throwing", async (t) => {
  stubModel(t, "Based on the evidence, the creator clearly wins.");

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "prose-no-json");
});

test("evaluateClaimAsPersona: empty response abstains instead of throwing", async (t) => {
  stubModel(t, "");

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "empty-response");
});

test("evaluateClaimAsPersona: truncated JSON abstains instead of throwing", async (t) => {
  stubModel(t, '{"verdict":"CREATOR_WINS","confidence":85,"explanation":"The evidence sho');

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "truncated-json");
});

test("evaluateClaimAsPersona: LLM dependency failure abstains instead of throwing", async (t) => {
  failingFetch(t);

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assertAbstain(result, "dependency-failure");
  assert.ok(result.explanation.includes("dependency-failure"), `expected dependency-failure detail, got: ${result.explanation}`);
});

// ── Confidence boundaries ─────────────────────────────────────────────

test("evaluateClaimAsPersona: out-of-range high confidence is clamped to 100", async (t) => {
  stubModel(t, JSON.stringify({
    verdict: "CREATOR_WINS",
    confidence: 150,
    explanation: "Very confident.",
  }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assert.equal(result.verdict, "CREATOR_WINS");
  assert.equal(result.confidence, 100);
});

test("evaluateClaimAsPersona: out-of-range low confidence is clamped to 0", async (t) => {
  stubModel(t, JSON.stringify({
    verdict: "DRAW",
    confidence: -40,
    explanation: "Uncertain.",
  }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assert.equal(result.verdict, "DRAW");
  assert.equal(result.confidence, 0);
});

test("evaluateClaimAsPersona: missing confidence defaults to 50", async (t) => {
  stubModel(t, JSON.stringify({ verdict: "UNRESOLVABLE", explanation: "no data" }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assert.equal(result.verdict, "UNRESOLVABLE");
  assert.equal(result.confidence, 50);
});

test("evaluateClaimAsPersona: non-integer confidence is rounded", async (t) => {
  stubModel(t, JSON.stringify({
    verdict: "CREATOR_WINS",
    confidence: 77.8,
    explanation: "Rounded.",
  }));

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assert.equal(result.confidence, 78);
});

// ── Retry: second attempt succeeds after first is unparseable ─────────

test("evaluateClaimAsPersona: retries once and succeeds on the second attempt", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: calls === 1 ? "no json here at all" : JSON.stringify({ verdict: "CREATOR_WINS", confidence: 82, explanation: "ok" }) }] } }],
      }),
      { status: 200 },
    );
  });

  const result = await evaluateClaimAsPersona(testPersona(), testClaim(), "");
  assert.equal(result.verdict, "CREATOR_WINS");
  assert.equal(result.confidence, 82);
  assert.equal(calls, 2);
});
