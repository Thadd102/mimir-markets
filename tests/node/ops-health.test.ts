import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  AGENT_BALANCE_CACHE_TTL_MS,
  AGENT_BALANCE_MAX_AGE_MS,
  DEFAULT_HEALTH_PROBE_DEADLINE_MS,
  DEFAULT_THRESHOLDS,
  MIN_SAMPLES,
  MONITORED_WORKERS,
  PROBE_TIMED_OUT,
  createAgentBalanceCache,
  decodeHeartbeat,
  encodeHeartbeat,
  evaluateHealth,
  failureRatio,
  healthHttpStatus,
  healthProbeDeadlineMs,
  heartbeatKey,
  isProbeTimedOut,
  probeWithDeadline,
  worstSeverity,
  type HealthSnapshot,
} from "../../lib/ops/health";

const NOW = 1_800_000_000_000;
const ROOT = path.resolve(import.meta.dirname, "..", "..");

function healthy(overrides: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return {
    workers: MONITORED_WORKERS.map((name) => ({ name, lastBeatAtMs: NOW - 10_000 })),
    indexLastSyncAgeSec: 45,
    oldestQueuedJobAgeSec: 5,
    oldestOverdueSettlementSec: 0,
    oracleBacklog: 0,
    rpc: { attempts: 500, failures: 1 },
    facilitator: { attempts: 200, failures: 0 },
    sources: { attempts: 100, failures: 3 },
    agentBalancesUsdc: { oracle: 10, market_creator: 50 },
    ...overrides,
  };
}

function ids(snapshot: HealthSnapshot) {
  return evaluateHealth(snapshot, NOW).alarms.map((a) => a.id);
}

test("a healthy snapshot raises nothing", () => {
  const report = evaluateHealth(healthy(), NOW);
  assert.equal(report.status, "ok");
  assert.deepEqual(report.alarms, []);
  assert.equal(healthHttpStatus(report.status), 200);
});

// ── Rule 1: absence of signal is not health ───────────────────────────────────

test("a worker that never reported is critical, not silent", () => {
  const report = evaluateHealth(
    healthy({ workers: [{ name: "oracle", lastBeatAtMs: null }] }),
    NOW,
  );
  assert.equal(report.status, "critical");
  assert.deepEqual(report.alarms.map((a) => a.id), ["worker.oracle.missing"]);
  assert.equal(healthHttpStatus(report.status), 503);
});

test("a never-reported worker shows a null age rather than zero", () => {
  // Zero would graph as "just beat", which is the opposite of the truth.
  const report = evaluateHealth(healthy({ workers: [{ name: "council", lastBeatAtMs: null }] }), NOW);
  assert.equal(report.measurements.workerAgesSec.council, null);
});

test("staleness escalates warn then critical", () => {
  const at = (ageSec: number) =>
    evaluateHealth(healthy({ workers: [{ name: "sync", lastBeatAtMs: NOW - ageSec * 1000 }] }), NOW);
  assert.equal(at(DEFAULT_THRESHOLDS.workerStaleWarnSec - 1).status, "ok");
  assert.equal(at(DEFAULT_THRESHOLDS.workerStaleWarnSec).status, "warn");
  assert.equal(at(DEFAULT_THRESHOLDS.workerStaleCriticalSec).status, "critical");
});

test("a slow worker is judged against its own interval", () => {
  // The market creator runs every six hours; the default three-minute bar would
  // alarm permanently and teach everyone to ignore worker alarms.
  const sixHours = 6 * 3600;
  const at = (ageSec: number) =>
    evaluateHealth(
      healthy({
        workers: [
          { name: "market_creator", lastBeatAtMs: NOW - ageSec * 1000, expectedIntervalSec: sixHours },
        ],
      }),
      NOW,
    ).status;
  assert.equal(at(sixHours), "ok");
  assert.equal(at(sixHours * 2), "warn");
  assert.equal(at(sixHours * 4), "critical");
});

test("declaring a short interval cannot make a worker alarm-happy", () => {
  // Two cycles of a 10s poll is 20s, well under the default bar; the default wins.
  const report = evaluateHealth(
    healthy({
      workers: [{ name: "oracle", lastBeatAtMs: NOW - 60_000, expectedIntervalSec: 10 }],
    }),
    NOW,
  );
  assert.equal(report.status, "ok");
});

test("a worker beating with an error is alive and broken, not healthy", () => {
  const report = evaluateHealth(
    healthy({ workers: [{ name: "oracle", lastBeatAtMs: NOW - 1_000, lastError: "rpc timeout" }] }),
    NOW,
  );
  assert.equal(report.status, "warn");
  assert.match(report.alarms[0].message, /rpc timeout/);
});

test("a beat from the future is clamped, not treated as negative age", () => {
  const report = evaluateHealth(
    healthy({ workers: [{ name: "sync", lastBeatAtMs: NOW + 60_000 }] }),
    NOW,
  );
  assert.equal(report.measurements.workerAgesSec.sync, 0);
  assert.equal(report.status, "ok");
});

// ── Rule 2: a rate needs a sample size ────────────────────────────────────────

test("one failure out of one does not page anybody", () => {
  const report = evaluateHealth(healthy({ rpc: { attempts: 1, failures: 1 } }), NOW);
  assert.equal(report.status, "ok");
  // Still measured, so the graph shows it even though it cannot alarm.
  assert.equal(report.measurements.rpcFailureRatio, 1);
});

test("the same ratio alarms once the sample is big enough", () => {
  const small = evaluateHealth(
    healthy({ rpc: { attempts: MIN_SAMPLES - 1, failures: MIN_SAMPLES - 1 } }),
    NOW,
  );
  const big = evaluateHealth(
    healthy({ rpc: { attempts: MIN_SAMPLES, failures: MIN_SAMPLES } }),
    NOW,
  );
  assert.equal(small.status, "ok");
  assert.equal(big.status, "critical");
});

test("an empty window is a zero ratio, not a division by zero", () => {
  assert.equal(failureRatio({ attempts: 0, failures: 0 }), 0);
  assert.equal(evaluateHealth(healthy({ facilitator: { attempts: 0, failures: 0 } }), NOW).status, "ok");
});

test("facilitator failures are held to a tighter bar than RPC", () => {
  // A failing facilitator means payments are silently not settling.
  assert.ok(DEFAULT_THRESHOLDS.facilitatorFailureWarn < DEFAULT_THRESHOLDS.rpcFailureWarn);
  const report = evaluateHealth(healthy({ facilitator: { attempts: 100, failures: 10 } }), NOW);
  assert.deepEqual(report.alarms.map((a) => a.id), ["facilitator.failures"]);
});

test("research sources can only ever warn", () => {
  // A dead source degrades evidence quality; it does not take the product down.
  const report = evaluateHealth(healthy({ sources: { attempts: 100, failures: 100 } }), NOW);
  assert.equal(report.status, "warn");
  assert.deepEqual(report.alarms.map((a) => a.id), ["sources.failures"]);
});

// ── Rule 3: latency measured on what has not finished ─────────────────────────

test("an overdue settlement alarms on the oldest unsettled market", () => {
  const report = evaluateHealth(
    healthy({ oldestOverdueSettlementSec: DEFAULT_THRESHOLDS.settlementCriticalSec }),
    NOW,
  );
  assert.equal(report.status, "critical");
  assert.deepEqual(report.alarms.map((a) => a.id), ["settlement.overdue"]);
});

test("oracle backlog and settlement age are separate alarms", () => {
  // A large backlog settled promptly and one ancient stuck market are different
  // failures and want different responses.
  const backlogOnly = ids(healthy({ oracleBacklog: DEFAULT_THRESHOLDS.oracleBacklogWarn }));
  assert.deepEqual(backlogOnly, ["oracle.backlog"]);
  const stuckOnly = ids(healthy({ oldestOverdueSettlementSec: DEFAULT_THRESHOLDS.settlementWarnSec }));
  assert.deepEqual(stuckOnly, ["settlement.overdue"]);
});

// ── Lag ───────────────────────────────────────────────────────────────────────

test("a stale read-index escalates", () => {
  assert.equal(evaluateHealth(healthy({ indexLastSyncAgeSec: 299 }), NOW).status, "ok");
  assert.equal(evaluateHealth(healthy({ indexLastSyncAgeSec: 300 }), NOW).status, "warn");
  const report = evaluateHealth(healthy({ indexLastSyncAgeSec: 1_800 }), NOW);
  assert.equal(report.status, "critical");
  assert.deepEqual(report.alarms.map((a) => a.id), ["index.stale"]);
});

test("an index that never synced is critical, not fresh", () => {
  const report = evaluateHealth(healthy({ indexLastSyncAgeSec: null }), NOW);
  assert.equal(report.status, "critical");
  assert.deepEqual(report.alarms.map((a) => a.id), ["index.never_synced"]);
  assert.equal(report.measurements.indexLastSyncAgeSec, null);
});

test("queue lag escalates", () => {
  assert.equal(evaluateHealth(healthy({ oldestQueuedJobAgeSec: 299 }), NOW).status, "ok");
  assert.equal(evaluateHealth(healthy({ oldestQueuedJobAgeSec: 300 }), NOW).status, "warn");
  assert.equal(evaluateHealth(healthy({ oldestQueuedJobAgeSec: 1_800 }), NOW).status, "critical");
});

// ── Reporting ─────────────────────────────────────────────────────────────────

test("critical alarms sort ahead of warnings", () => {
  const report = evaluateHealth(
    healthy({
      workers: [{ name: "oracle", lastBeatAtMs: null }],
      oldestQueuedJobAgeSec: 400,
    }),
    NOW,
  );
  assert.equal(report.alarms[0].severity, "critical");
  assert.equal(report.alarms.at(-1)!.severity, "warn");
});

test("every alarm carries the value and the threshold it crossed", () => {
  const report = evaluateHealth(healthy({ oracleBacklog: 60 }), NOW);
  const alarm = report.alarms[0];
  assert.equal(alarm.observed, 60);
  assert.equal(alarm.threshold, DEFAULT_THRESHOLDS.oracleBacklogCritical);
  assert.equal(alarm.unit, "count");
});

test("measurements are present even when nothing alarms", () => {
  const report = evaluateHealth(healthy(), NOW);
  assert.equal(report.measurements.indexLastSyncAgeSec, 45);
  assert.equal(Object.keys(report.measurements.workerAgesSec).length, MONITORED_WORKERS.length);
});

test("thresholds can be overridden per environment", () => {
  const snapshot = healthy({ oldestQueuedJobAgeSec: 60 });
  assert.equal(evaluateHealth(snapshot, NOW).status, "ok");
  assert.equal(evaluateHealth(snapshot, NOW, { queueLagWarnSec: 30 }).status, "warn");
});

test("worstSeverity picks the loudest", () => {
  assert.equal(worstSeverity([]), "ok");
  assert.equal(
    worstSeverity([{ id: "a", severity: "warn", message: "", observed: 0, threshold: 0, unit: "count" }]),
    "warn",
  );
  assert.equal(
    worstSeverity([
      { id: "a", severity: "warn", message: "", observed: 0, threshold: 0, unit: "count" },
      { id: "b", severity: "critical", message: "", observed: 0, threshold: 0, unit: "count" },
    ]),
    "critical",
  );
});

test("a probe returns 503 only when something is actually broken", () => {
  assert.equal(healthHttpStatus("ok"), 200);
  // A warning must stay 200 or a load balancer pulls the app out of rotation for
  // a slow research source.
  assert.equal(healthHttpStatus("warn"), 200);
  assert.equal(healthHttpStatus("critical"), 503);
});

// ── Heartbeat storage ─────────────────────────────────────────────────────────

test("a heartbeat round-trips", () => {
  const decoded = decodeHeartbeat(encodeHeartbeat({ atMs: NOW, error: "boom", intervalSec: 60 }));
  assert.deepEqual(decoded, { atMs: NOW, error: "boom", intervalSec: 60 });
});

test("a worker reports its own cadence with the beat", () => {
  // The reader would otherwise have to guess it from another process's env.
  const decoded = decodeHeartbeat(encodeHeartbeat({ atMs: NOW, intervalSec: 21_600 }));
  assert.equal(decoded?.intervalSec, 21_600);
});

test("a nonsensical interval is dropped rather than trusted", () => {
  // A zero or negative interval would compute a staleness bar of zero.
  assert.equal(decodeHeartbeat('{"atMs":1,"intervalSec":0}')?.intervalSec, undefined);
  assert.equal(decodeHeartbeat('{"atMs":1,"intervalSec":-5}')?.intervalSec, undefined);
  assert.equal(decodeHeartbeat('{"atMs":1,"intervalSec":"soon"}')?.intervalSec, undefined);
});

test("heartbeat keys are namespaced per worker", () => {
  assert.equal(heartbeatKey("oracle"), "heartbeat:oracle");
  assert.notEqual(heartbeatKey("oracle"), heartbeatKey("council"));
});

test("a corrupt heartbeat decodes to never-reported instead of throwing", () => {
  // The health endpoint must survive a bad row; rule 1 already makes the
  // resulting "never reported" the loud case.
  assert.equal(decodeHeartbeat("not json"), null);
  assert.equal(decodeHeartbeat("null"), null);
  assert.equal(decodeHeartbeat('{"atMs":"soon"}'), null);
  assert.equal(decodeHeartbeat(null), null);
});

test("an empty error string is dropped rather than reported as an error", () => {
  assert.equal(decodeHeartbeat('{"atMs":1,"error":""}')?.error, undefined);
});

test("every monitored worker has something that writes its heartbeat", () => {
  // A name in MONITORED_WORKERS with no writer alarms as "never reported" forever,
  // which pins /api/health at 503 no matter how healthy the system is. This is
  // exactly how `sync` shipped: monitored, never beaten.
  const sources = [
    "agents/oracle/index.ts",
    "agents/market-creator/index.ts",
    "agents/council/index.ts",
    "agents/sync/index.ts",
    "agents/traders/index.ts",
  ].map((file) => readFileSync(path.join(ROOT, file), "utf8")).join("\n");

  for (const worker of MONITORED_WORKERS) {
    assert.ok(
      sources.includes(`beat("${worker}"`) || sources.includes(`reportingPoll("${worker}"`),
      `no beat("${worker}") or reportingPoll("${worker}") writer found`,
    );
  }
});

// ── Agent balances ────────────────────────────────────────────────────────────

test("a null agent balance (untrusted or unconfigured) alarms critical", () => {
  const report = evaluateHealth(healthy({ agentBalancesUsdc: { oracle: null } }), NOW);
  assert.equal(report.status, "critical");
  assert.deepEqual(
    report.alarms.map((a) => a.id),
    ["agent.oracle.untrusted"],
  );
});

test("agent balance escalates warn then critical", () => {
  const at = (balance: number) =>
    evaluateHealth(healthy({ agentBalancesUsdc: { oracle: balance } }), NOW);

  assert.equal(at(DEFAULT_THRESHOLDS.agentBalanceWarnUsdc + 0.1).status, "ok");
  assert.equal(at(DEFAULT_THRESHOLDS.agentBalanceWarnUsdc).status, "warn");
  assert.equal(at(DEFAULT_THRESHOLDS.agentBalanceCriticalUsdc).status, "critical");
  assert.equal(at(0.01).status, "critical");
});

test("agent balance metrics are included in the report", () => {
  const report = evaluateHealth(
    healthy({ agentBalancesUsdc: { oracle: 5.5 }, agentBalanceAgesSec: { oracle: 12 } }),
    NOW,
  );
  assert.equal(report.measurements.agentBalancesUsdc.oracle, 5.5);
  assert.equal(report.measurements.agentBalanceAgesSec.oracle, 12);
});

test("agentBalanceAgesSec defaults to empty object when omitted for backwards compatibility", () => {
  const report = evaluateHealth(healthy(), NOW);
  assert.deepEqual(report.measurements.agentBalanceAgesSec, {});
});

// ── Agent balance cache ───────────────────────────────────────────────────────

test("agent balance cache serves fresh hits without re-fetching and tracks ageSec", async () => {
  const cache = createAgentBalanceCache({ ttlMs: 30_000, maxAgeMs: 300_000 });
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return 42.5;
  };

  const first = await cache.get("oracle:GABC", fetcher, NOW);
  assert.deepEqual(first, { balance: 42.5, ageSec: 0 });
  assert.equal(calls, 1);

  const second = await cache.get("oracle:GABC", fetcher, NOW + 15_000);
  assert.deepEqual(second, { balance: 42.5, ageSec: 15 });
  assert.equal(calls, 1);

  // At or past ttlMs, the cache refreshes and resets ageSec to 0.
  const third = await cache.get("oracle:GABC", async () => {
    calls += 1;
    return 40;
  }, NOW + 30_000);
  assert.deepEqual(third, { balance: 40, ageSec: 0 });
  assert.equal(calls, 2);
});

test("agent balance cache deduplicates concurrent in-flight fetches", async () => {
  const cache = createAgentBalanceCache({ ttlMs: 30_000, maxAgeMs: 300_000 });
  let calls = 0;
  let resolveFetch!: (value: number) => void;
  const fetcher = () => {
    calls += 1;
    return new Promise<number>((resolve) => {
      resolveFetch = resolve;
    });
  };

  const p1 = cache.get("oracle:GABC", fetcher, NOW);
  const p2 = cache.get("oracle:GABC", fetcher, NOW);
  resolveFetch(99);
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(calls, 1);
  assert.deepEqual(r1, { balance: 99, ageSec: 0 });
  assert.deepEqual(r2, { balance: 99, ageSec: 0 });
});

test("agent balance cache serves stale value within maxAgeMs on refresh failure, then falls back to null", async () => {
  const cache = createAgentBalanceCache({
    ttlMs: AGENT_BALANCE_CACHE_TTL_MS,
    maxAgeMs: AGENT_BALANCE_MAX_AGE_MS,
  });

  const initial = await cache.get("oracle:GABC", async () => 25, NOW);
  assert.deepEqual(initial, { balance: 25, ageSec: 0 });

  const failingFetcher = async () => {
    throw new Error("horizon timeout");
  };

  // Past TTL (30s) but within maxAgeMs (300s): stale value is served with visible age.
  const stale = await cache.get("oracle:GABC", failingFetcher, NOW + 120_000);
  assert.deepEqual(stale, { balance: 25, ageSec: 120 });

  // At exact maxAgeMs boundary: still within bound.
  const atBound = await cache.get("oracle:GABC", failingFetcher, NOW + AGENT_BALANCE_MAX_AGE_MS);
  assert.deepEqual(atBound, { balance: 25, ageSec: 300 });

  // Beyond maxAgeMs: falls back to null while keeping ageSec visible.
  const expired = await cache.get(
    "oracle:GABC",
    failingFetcher,
    NOW + AGENT_BALANCE_MAX_AGE_MS + 1_000,
  );
  assert.deepEqual(expired, { balance: null, ageSec: 301 });

  // Feeding the expired result into evaluateHealth raises critical alarm and keeps age visible.
  const report = evaluateHealth(
    healthy({
      agentBalancesUsdc: { oracle: expired.balance },
      agentBalanceAgesSec: { oracle: expired.ageSec },
    }),
    NOW,
  );
  assert.equal(report.status, "critical");
  assert.deepEqual(report.alarms.map((a) => a.id), ["agent.oracle.untrusted"]);
  assert.equal(report.measurements.agentBalanceAgesSec.oracle, 301);
});

test("agent balance cache returns null balance and null age when initial fetch fails", async () => {
  const cache = createAgentBalanceCache();
  const result = await cache.get(
    "oracle:GABC",
    async () => {
      throw new Error("horizon unreachable");
    },
    NOW,
  );
  assert.deepEqual(result, { balance: null, ageSec: null });
});

// ── Probe deadline degradation ────────────────────────────────────────────────

test("a healthy report lists no timed-out probes", () => {
  const report = evaluateHealth(healthy(), NOW);
  assert.deepEqual(report.timedOutProbes, []);
});

test("a timed-out database probe is degraded, not missing or healthy", () => {
  // A hung database read must not page as five dead workers and an index that
  // never synced (missing), and must not read green either (healthy).
  const report = evaluateHealth(
    healthy({ workers: [], indexLastSyncAgeSec: null, timedOutProbes: ["database"] }),
    NOW,
  );
  assert.equal(report.status, "warn");
  assert.deepEqual(report.alarms.map((a) => a.id), ["probe.database.deadline"]);
  assert.equal(healthHttpStatus(report.status), 200);
});

test("a timed-out failure-window probe suppresses rate alarms instead of reading green", () => {
  const allFailing = { attempts: 100, failures: 100 };
  const report = evaluateHealth(
    healthy({
      rpc: allFailing,
      facilitator: allFailing,
      sources: allFailing,
      timedOutProbes: ["failure-window"],
    }),
    NOW,
  );
  assert.equal(report.status, "warn");
  assert.deepEqual(report.alarms.map((a) => a.id), ["probe.failure-window.deadline"]);
  assert.deepEqual(report.timedOutProbes, ["failure-window"]);
});

test("a timed-out balance probe is degraded rather than untrusted critical", () => {
  // Missing balance rows page as "agent has no trustline"; a slow Horizon read
  // is a different incident and must not borrow that alarm.
  const report = evaluateHealth(
    healthy({ agentBalancesUsdc: undefined, timedOutProbes: ["balance"] }),
    NOW,
  );
  assert.equal(report.status, "warn");
  assert.deepEqual(report.alarms.map((a) => a.id), ["probe.balance.deadline"]);
});

test("every probe group timing out still reports warn with one degraded alarm each", () => {
  const report = evaluateHealth(
    healthy({
      workers: [],
      indexLastSyncAgeSec: null,
      rpc: { attempts: 0, failures: 0 },
      facilitator: { attempts: 0, failures: 0 },
      sources: { attempts: 0, failures: 0 },
      agentBalancesUsdc: undefined,
      timedOutProbes: ["database", "failure-window", "balance"],
    }),
    NOW,
  );
  assert.equal(report.status, "warn");
  assert.deepEqual(report.alarms.map((a) => a.id), [
    "probe.database.deadline",
    "probe.failure-window.deadline",
    "probe.balance.deadline",
  ]);
  assert.equal(healthHttpStatus(report.status), 200);
});

test("a listed probe group is reported once even if listed twice", () => {
  const report = evaluateHealth(
    healthy({ agentBalancesUsdc: undefined, timedOutProbes: ["balance", "balance"] }),
    NOW,
  );
  assert.deepEqual(report.alarms.map((a) => a.id), ["probe.balance.deadline"]);
});

// ── Health probe deadline ─────────────────────────────────────────────────────

test("the health probe deadline defaults to 2.5 seconds", () => {
  // Long enough for a healthy read, short enough that a hung dependency cannot
  // stall the health response past what a load balancer will wait for.
  assert.equal(DEFAULT_HEALTH_PROBE_DEADLINE_MS, 2_500);
  assert.equal(healthProbeDeadlineMs({}), DEFAULT_HEALTH_PROBE_DEADLINE_MS);
});

test("a positive HEALTH_PROBE_DEADLINE_MS override is honored", () => {
  assert.equal(healthProbeDeadlineMs({ HEALTH_PROBE_DEADLINE_MS: "7000" }), 7_000);
});

test("an unparsable or non-positive deadline override falls back to the default", () => {
  // The health endpoint must answer even when its configuration is bad.
  for (const raw of ["", "abc", "0", "-5", "NaN"]) {
    assert.equal(
      healthProbeDeadlineMs({ HEALTH_PROBE_DEADLINE_MS: raw }),
      DEFAULT_HEALTH_PROBE_DEADLINE_MS,
      `override "${raw}" must not change the deadline`,
    );
  }
});

test("a probe that settles inside the deadline keeps its value", async () => {
  const outcome = await probeWithDeadline(Promise.resolve({ count: 3 }), 50);
  assert.deepEqual(outcome, { count: 3 });
  assert.equal(isProbeTimedOut(outcome), false);
});

test("a probe that outlasts the deadline resolves with the timeout sentinel", async () => {
  const hung = new Promise<never>(() => {});
  const outcome = await probeWithDeadline(hung, 5);
  assert.equal(isProbeTimedOut(outcome), true);
  assert.equal(outcome === (PROBE_TIMED_OUT as unknown), true);
});

test("a probe deadline does not swallow the probe's own failure", async () => {
  // The caller decides which failures are nulls and which are alarms; wrapping
  // must not turn a rejected read into a healthy-looking resolution.
  await assert.rejects(
    probeWithDeadline(Promise.reject(new Error("probe exploded")), 50),
    /probe exploded/,
  );
});

test("the health route bounds every probe group with the deadline and reports degradation", () => {
  // Source-level guard for the route wiring: importing the route module in a
  // node test also pulls the database layer, so the wiring contract is pinned
  // the same way this file already pins heartbeat writers.
  const route = readFileSync(path.join(ROOT, "app/api/health/route.ts"), "utf8");

  assert.ok(route.includes("healthProbeDeadlineMs("), "the route must derive its deadline from HEALTH_PROBE_DEADLINE_MS");
  const wrapped = route.match(/probeWithDeadline\(/g)?.length ?? 0;
  assert.equal(wrapped, 3, "database, failure-window and balance probe groups must each be bounded");
  assert.ok(route.includes('timedOutProbes.push("database")'));
  assert.ok(route.includes('timedOutProbes.push("failure-window")'));
  assert.ok(route.includes('timedOutProbes.push("balance")'));
  assert.ok(
    route.includes("timedOutProbes.length > 0 ? { timedOutProbes } : {}"),
    "a snapshot with a timed-out group must carry timedOutProbes into the evaluator",
  );
  assert.ok(
    route.includes('id: "db.claims_unreadable"') && route.includes("if (!dbTimedOut && backlog === null)"),
    "a deadline miss must not be misreported as an unreadable claims table",
  );
});
