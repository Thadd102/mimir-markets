import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PersonaEvaluationTimeoutError,
  runWithPersonaDeadline,
} from "../../agents/council/shared/persona-deadline";
import {
  councilCycleDetail,
  councilCycleError,
  isCouncilCycleSummary,
  type CouncilCycleSummary,
} from "../../lib/ops/health";
import { reportingPoll, type beat } from "../../lib/ops/heartbeat";
import { Keypair } from "@stellar/stellar-sdk";
import { COUNCIL_PERSONAS, personaSecretEnv } from "../../agents/council/personas";
import { runPersonaForClaim } from "../../agents/council/shared/persona-runner";
import type { ClaimOnChain } from "../../agents/council/shared/types";

/**
 * Minimal deterministic fake clock for testing bounded deadlines without
 * real wall-clock sleeps.
 */
function createFakeClock() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map<number, { atMs: number; fn: () => void }>();

  const setTimeoutFn = ((fn: () => void, delayMs = 0) => {
    const id = nextId++;
    timers.set(id, { atMs: nowMs + delayMs, fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  const clearTimeoutFn = ((id: ReturnType<typeof setTimeout>) => {
    timers.delete(id as unknown as number);
  }) as typeof clearTimeout;

  const advance = async (ms: number) => {
    nowMs += ms;
    const due = [...timers.entries()]
      .filter(([, entry]) => entry.atMs <= nowMs)
      .sort((a, b) => a[1].atMs - b[1].atMs);
    for (const [id, entry] of due) {
      if (!timers.has(id)) continue;
      timers.delete(id);
      entry.fn();
    }
    await Promise.resolve();
  };

  return {
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    advance,
    pendingCount: () => timers.size,
  };
}

describe("runWithPersonaDeadline", () => {
  it("resolves normally and clears the timer when the persona finishes before the deadline", async () => {
    const clock = createFakeClock();
    let seenAborted = false;

    const result = await runWithPersonaDeadline({
      personaSlug: "optimist",
      claimId: 42,
      deadlineMs: 5_000,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      task: async (signal) => {
        seenAborted = signal.aborted;
        return "staked";
      },
    });

    assert.equal(result, "staked");
    assert.equal(seenAborted, false);
    assert.equal(clock.pendingCount(), 0);
  });

  it("aborts a stalled persona at the deadline so subsequent personas in the cycle still run", async () => {
    const clock = createFakeClock();
    let slowSignal: AbortSignal | null = null;
    const completed: string[] = [];
    const timedOut: string[] = [];

    const slowPromise = runWithPersonaDeadline({
      personaSlug: "slow_persona",
      claimId: 7,
      deadlineMs: 10_000,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      task: async (signal) => {
        slowSignal = signal;
        // Never resolves on its own — simulates wedged peer read / LLM call.
        return await new Promise<string>(() => {});
      },
    });

    // Advancing just before the deadline does not abort yet.
    await clock.advance(9_999);
    assert.equal(slowSignal!.aborted, false);
    assert.equal(clock.pendingCount(), 1);

    // Crossing the deadline aborts the signal and rejects with PersonaEvaluationTimeoutError.
    await clock.advance(1);
    await assert.rejects(slowPromise, (err: unknown) => {
      assert.ok(err instanceof PersonaEvaluationTimeoutError);
      assert.equal(err.personaSlug, "slow_persona");
      assert.equal(err.claimId, 7);
      assert.equal(err.deadlineMs, 10_000);
      timedOut.push(err.personaSlug);
      return true;
    });
    assert.equal(slowSignal!.aborted, true);
    assert.ok(slowSignal!.reason instanceof PersonaEvaluationTimeoutError);

    // The next persona in the cycle runs immediately and succeeds.
    const fastResult = await runWithPersonaDeadline({
      personaSlug: "fast_persona",
      claimId: 7,
      deadlineMs: 10_000,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      task: async () => {
        completed.push("fast_persona");
        return "ok";
      },
    });

    assert.equal(fastResult, "ok");
    assert.deepEqual(timedOut, ["slow_persona"]);
    assert.deepEqual(completed, ["fast_persona"]);
    assert.equal(clock.pendingCount(), 0);
  });

  it("disables the deadline when deadlineMs is 0", async () => {
    const clock = createFakeClock();

    const result = await runWithPersonaDeadline({
      personaSlug: "pessimist",
      claimId: 3,
      deadlineMs: 0,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      task: async (signal) => {
        assert.equal(signal.aborted, false);
        assert.equal(clock.pendingCount(), 0);
        return "done";
      },
    });

    assert.equal(result, "done");
  });
});

describe("council heartbeat timeout reporting", () => {
  it("records a persona timeout in the heartbeat error and detail via reportingPoll", async () => {
    const clock = createFakeClock();
    const beats: Array<{
      worker: string;
      error?: unknown;
      intervalSec?: number;
      detail?: string;
    }> = [];

    const fakeBeat: typeof beat = async (worker, opts = {}) => {
      beats.push({
        worker,
        error: opts.error,
        intervalSec: opts.intervalSec,
        detail: opts.detail,
      });
    };

    const pollPromise = reportingPoll(
      "council",
      "council",
      180,
      async (): Promise<CouncilCycleSummary> => {
        const timedOutPersonas: string[] = [];
        let stakes = 0;

        try {
          await runWithPersonaDeadline({
            personaSlug: "doomer",
            claimId: 11,
            deadlineMs: 5_000,
            setTimeout: clock.setTimeout,
            clearTimeout: clock.clearTimeout,
            task: () => new Promise(() => {}),
          });
        } catch (err) {
          if (err instanceof PersonaEvaluationTimeoutError) {
            timedOutPersonas.push(err.personaSlug);
          } else {
            throw err;
          }
        }

        // Second persona succeeds within the deadline.
        await runWithPersonaDeadline({
          personaSlug: "optimist",
          claimId: 11,
          deadlineMs: 5_000,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout,
          task: async () => {
            stakes += 1;
          },
        });

        return {
          evaluations: 2,
          stakes,
          timeouts: timedOutPersonas.length,
          failures: 0,
          timedOutPersonas,
        };
      },
      {
        errorFrom: (result) =>
          isCouncilCycleSummary(result) ? councilCycleError(result) : undefined,
        beatFn: fakeBeat,
      },
    );

    // Advance fake clock to trigger doomer's deadline.
    await clock.advance(5_000);
    await pollPromise;

    assert.equal(beats.length, 1);
    assert.equal(beats[0].worker, "council");
    assert.equal(beats[0].intervalSec, 180);
    assert.equal(
      beats[0].error,
      "council cycle had 1 persona timeout(s): doomer",
    );
    assert.equal(
      beats[0].detail,
      councilCycleDetail({ evaluations: 2, stakes: 1, timeouts: 1, failures: 0 }),
    );
  });

  it("beats healthy with detail when no persona times out", async () => {
    const beats: Array<{
      worker: string;
      error?: unknown;
      detail?: string;
    }> = [];

    const fakeBeat: typeof beat = async (worker, opts = {}) => {
      beats.push({ worker, error: opts.error, detail: opts.detail });
    };

    await reportingPoll(
      "council",
      "council",
      180,
      async (): Promise<CouncilCycleSummary> => ({
        evaluations: 2,
        stakes: 1,
        timeouts: 0,
        failures: 0,
        timedOutPersonas: [],
      }),
      {
        errorFrom: (result) =>
          isCouncilCycleSummary(result) ? councilCycleError(result) : undefined,
        beatFn: fakeBeat,
      },
    );

    assert.equal(beats.length, 1);
    assert.equal(beats[0].error, undefined);
    assert.equal(beats[0].detail, "evaluations=2 stakes=1 timeouts=0 failures=0");
  });
});

describe("runPersonaForClaim abort signal", () => {
  const persona = COUNCIL_PERSONAS[0];
  const secretEnv = personaSecretEnv(persona);

  function syntheticClaim(): ClaimOnChain {
    return {
      id: 7,
      // Synthetic creator distinct from the persona's throwaway wallet.
      creator: Keypair.random().publicKey(),
      question: "Synthetic claim for deadline tests",
      creatorPosition: "Yes",
      counterPosition: "No",
      resolutionUrl: "https://example.com/resolution",
      creatorStake: 10,
      totalChallengerStake: 0,
      deadline: Math.floor(Date.now() / 1000) + 3600,
      state: "active",
      category: "crypto",
      marketType: "binary",
      challengerCount: 0,
      maxChallengers: 0,
      isPrivate: false,
      settlementRule: "Use the linked source.",
      challengerAddresses: [],
      challengerStakes: [],
    } as ClaimOnChain;
  }

  it("refuses to read balances, evaluate or stake once the persona deadline has fired", async (t) => {
    const previous = process.env[secretEnv];
    // Throwaway local key: never funded, never touches a network.
    process.env[secretEnv] = Keypair.random().secret();
    t.after(() => {
      if (previous === undefined) delete process.env[secretEnv];
      else process.env[secretEnv] = previous;
    });

    const timeout = new PersonaEvaluationTimeoutError(persona.slug, 7, 1_000);
    const controller = new AbortController();
    controller.abort(timeout);

    await assert.rejects(
      runPersonaForClaim(
        persona,
        syntheticClaim(),
        { contractId: "CTEST", evidenceCache: new Map() } as Parameters<typeof runPersonaForClaim>[2],
        controller.signal,
      ),
      (err: unknown) => err === timeout,
    );
  });
});
