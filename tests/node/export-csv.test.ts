import assert from "node:assert/strict";
import test from "node:test";

import { generatePerformanceCsv } from "../../lib/export-csv";
import type { AgentTradeResult } from "../../lib/agents/performance";

function result(overrides: Partial<AgentTradeResult> = {}): AgentTradeResult {
  return {
    claimId: 1169,
    role: "challenger",
    stake: 500,
    opposingStake: 0,
    potentialPayout: 0,
    state: "resolved",
    winnerSide: "creator",
    settledAt: 1_800_000_000_000,
    category: "crypto",
    question: "Normal question",
    outcome: "lost",
    stakeAtomic: 500n,
    pnlAtomic: -500n,
    ...overrides,
  };
}

test("performance CSV keeps negative P&L and stake as numeric cells", () => {
  const csv = generatePerformanceCsv([result()]);
  const line = csv.split("\n")[1];

  assert.equal(line?.split(",").at(-3), "500");
  assert.equal(line?.split(",").at(-2), "-500");
  assert.match(line ?? "", /,500,-500,/);
  assert.doesNotMatch(line ?? "", /,'-500,/);
});

test("performance CSV neutralizes formula text and leading tab or carriage return", () => {
  const csv = generatePerformanceCsv([
    result({
      question: "=2+2",
      category: "\tSUM(1,1)",
      state: "\rCMD",
      // deliberately invalid values: this test checks CSV formula neutralization
      outcome: "+1" as AgentTradeResult["outcome"],
      role: "@SUM(1)" as AgentTradeResult["role"],
    }),
  ]);

  assert.match(csv, /'=2\+2/);
  assert.match(csv, /'\tSUM\(1,1\)/);
  assert.match(csv, /"'\rCMD"/);
  assert.match(csv, /'\+1/);
  assert.match(csv, /'@SUM\(1\)/);
});
