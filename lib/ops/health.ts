/**
 * Health signals → alarms.
 *
 * A pure evaluator, deliberately separate from the code that collects the
 * signals, so the thresholds can be tested without a database or a chain.
 *
 * Three rules learned the hard way, each encoded below:
 *
 *  1. **Absence of signal is not health.** A worker that has never reported is
 *     `critical`, not `unknown`. The classic monitoring failure is a dashboard
 *     that goes green when the reporter dies.
 *  2. **A rate needs a sample size.** One failed RPC call out of one is a 100%
 *     failure rate and pages someone at 3am for nothing. Rates below
 *     `MIN_SAMPLES` are reported but never alarm.
 *  3. **Latency is measured on what has NOT finished.** An average over settled
 *     markets looks best exactly when settlement is stuck, because the stuck ones
 *     are not in the average. So the settlement alarm reads the age of the oldest
 *     overdue market instead.
 *  4. **Dependency health categories.** Dependencies are categorized by their
 *     impact on the system: `invalid` (never reported), `stale` (late),
 *     `duplicated` (conflicting state), `cancelled` (explicitly disabled),
 *     and `dependency-failure` (downstream errors).
 *     This categorization allows Mimir to keep contract-first, privacy-safe
 *     behavior at the API boundary by exposing these categories without
 *     leaking internal implementation details.
 */

import { isTraceId } from "./trace-id";

export type Severity = "ok" | "warn" | "critical";

/**
 * The dependency probe groups `/api/health` collects in parallel.
 *
 * A probe group that misses the route's overall deadline is reported as a
 * `warn` "degraded" alarm for that group. It must not be reported as healthy
 * (empty windows and zero backlogs read as green) nor as missing (absent worker
 * rows and a never-synced index page as critical), because a slow dependency is
 * degraded, not evidence of either.
 */
export type HealthProbeGroup = "database" | "failure-window" | "balance";

/** Operator-facing description of each probe group, for the degraded alarm line. */
export const HEALTH_PROBE_GROUP_LABELS: Record<HealthProbeGroup, string> = {
  database: "database probe (worker heartbeats, index sync age, settlement backlog)",
  "failure-window": "failure-window probe (rpc, facilitator and research sources)",
  balance: "agent balance probe (Horizon account reads)",
};

/** Re-exported so a collector can validate an id it did not mint itself. */
export { isTraceId };

export interface Alarm {
  /** Stable id so an alert route can dedupe and route it. */
  id: string;
  severity: Severity;
  /** What is wrong, in one line, for a pager. */
  message: string;
  /** The measured value and the threshold it crossed, for the graph. */
  observed: number;
  threshold: number;
  unit: "seconds" | "blocks" | "count" | "ratio";
}

export interface WorkerBeat {
  name: string;
  /** Epoch ms of the last heartbeat, or null if the worker has never reported. */
  lastBeatAtMs: number | null;
  /** Set when the worker reported a beat but with an error attached. */
  lastError?: string;
  /** Cycle detail the worker attached to its last beat, if any. */
  lastDetail?: string;
  /**
   * How often this worker is supposed to report.
   *
   * Required for anything slower than the default bar: the market creator runs
   * every six hours, so judging it against a three-minute staleness threshold
   * would alarm permanently and train everyone to ignore worker alarms.
   */
  expectedIntervalSec?: number;
  /**
   * Trace id of the cycle that produced this beat, when it ran inside one.
   *
   * This is what makes the alarm actionable: "the oracle is failing" becomes
   * "the oracle is failing, cycle `mh_…`, here are its spans" without reconstructing
   * a time window. Absent for a beat written outside a cycle, which is the honest
   * reading — an invented id would point an operator at the wrong logs.
   */
  lastTraceId?: string;
}

/**
 * Summary of a trader cycle, reported through the heartbeat so `/api/health`
 * can tell a healthy cycle from one where every persona failed.
 */
export interface TraderCycleSummary {
  personasRun: number;
  stakes: number;
  skips: number;
  failures: number;
  /** Personas skipped because a required key was missing. */
  missingKeySkips: number;
}

/**
 * Summary of a council cycle, reported through the heartbeat so `/api/health`
 * surfaces persona evaluation timeouts and failures.
 */
export interface CouncilCycleSummary {
  evaluations: number;
  stakes: number;
  timeouts: number;
  failures: number;
  /** Persona slugs that hit the per-persona evaluation deadline in this cycle. */
  timedOutPersonas?: string[];
}

export interface FailureWindow {
  attempts: number;
  failures: number;
}

export interface HealthSnapshot {
  workers: WorkerBeat[];
  /**
   * Seconds since the read-index last completed a sync, or null if it never has.
   *
   * Freshness rather than block lag, because the index syncs by claim count and
   * has no block cursor to compare against a chain head. Freshness is also the
   * signal that survives a change of sync strategy.
   */
  indexLastSyncAgeSec: number | null;
  /** Age of the oldest job still waiting in a worker queue. */
  oldestQueuedJobAgeSec: number;
  /** Age of the oldest market whose deadline has passed and is still unsettled. */
  oldestOverdueSettlementSec: number;
  /** Markets past deadline awaiting the oracle. */
  oracleBacklog: number;
  rpc: FailureWindow;
  facilitator: FailureWindow;
  /** Research source fetches — a soft dependency, so warn only. */
  sources: FailureWindow;
  /**
   * Decimal USDC balances for the worker agents, keyed by the worker role
   * (e.g., "oracle"). `null` means the agent has no account or trustline, or
   * the cached balance exceeded its maximum staleness bound.
   * Optional: collectors that do not read balances (the public status
   * surface, fault-injection profiles) omit it and raise no balance alarms.
   */
  agentBalancesUsdc?: Record<string, number | null>;
  /**
   * Age in seconds of each reported agent balance reading, keyed by worker role.
   * `null` when no reading has been fetched (e.g., unconfigured or never succeeded).
   * Optional for backwards compatibility with callers that omit balance readings.
   */
  agentBalanceAgesSec?: Record<string, number | null>;

  /**
   * Probe groups that missed the collector's overall deadline, so their
   * signals are unknown rather than absent. The evaluator reports one degraded
   * alarm per listed group and suppresses that group's healthy/missing
   * interpretation, so a hung dependency cannot page as a dead worker and
   * cannot read as green either.
   */
  timedOutProbes?: readonly HealthProbeGroup[];
}

export interface Thresholds {
  workerStaleWarnSec: number;
  workerStaleCriticalSec: number;
  indexStaleWarnSec: number;
  indexStaleCriticalSec: number;
  queueLagWarnSec: number;
  queueLagCriticalSec: number;
  settlementWarnSec: number;
  settlementCriticalSec: number;
  oracleBacklogWarn: number;
  oracleBacklogCritical: number;
  rpcFailureWarn: number;
  rpcFailureCritical: number;
  facilitatorFailureWarn: number;
  facilitatorFailureCritical: number;
  sourceFailureWarn: number;
  agentBalanceWarnUsdc: number;
  agentBalanceCriticalUsdc: number;
}

/**
 * The index syncs about once a minute, so five minutes stale is noticeable but
 * survivable and half an hour means the explorer is visibly wrong.
 *
 * Settlement thresholds are generous because the oracle batches: 15 minutes past
 * a deadline is late, an hour means a human should look.
 */
export const DEFAULT_THRESHOLDS: Thresholds = {
  workerStaleWarnSec: 180,
  workerStaleCriticalSec: 900,
  indexStaleWarnSec: 300,
  indexStaleCriticalSec: 1800,
  queueLagWarnSec: 300,
  queueLagCriticalSec: 1800,
  settlementWarnSec: 900,
  settlementCriticalSec: 3600,
  oracleBacklogWarn: 10,
  oracleBacklogCritical: 50,
  rpcFailureWarn: 0.1,
  rpcFailureCritical: 0.5,
  facilitatorFailureWarn: 0.05,
  facilitatorFailureCritical: 0.25,
  sourceFailureWarn: 0.3,
  agentBalanceWarnUsdc: 1,
  agentBalanceCriticalUsdc: 0.1,
};

/**
 * Below this, a failure ratio is noise. Rule 2: one failure out of one is not a
 * 100% outage, and paging on it trains people to ignore the pager.
 */
export const MIN_SAMPLES = 20;

/** Ratio of a window, or 0 when nothing was attempted. */
export function failureRatio(window: FailureWindow): number {
  if (window.attempts <= 0) return 0;
  return window.failures / window.attempts;
}

function threshold(
  id: string,
  observed: number,
  warn: number,
  critical: number,
  unit: Alarm["unit"],
  message: (level: Severity) => string,
): Alarm | null {
  if (observed >= critical) {
    return { id, severity: "critical", message: message("critical"), observed, threshold: critical, unit };
  }
  if (observed >= warn) {
    return { id, severity: "warn", message: message("warn"), observed, threshold: warn, unit };
  }
  return null;
}

/**
 * Map a trader cycle summary to a heartbeat error string, or undefined when the
 * cycle is healthy.
 *
 * A cycle where every configured persona failed or was skipped for a missing key
 * is a failing cycle even though the worker itself beat: the process is alive but
 * doing nothing useful. Partial failures are reported as an error too, so the
 * detail surfaces on `/api/health`, but the "all failed" case is the one that must
 * never read as healthy.
 */
export function traderCycleError(summary: TraderCycleSummary): string | undefined {
  const total = summary.personasRun + summary.skips;
  const bad = summary.failures + summary.missingKeySkips;
  if (total > 0 && bad >= total) {
    return `all ${total} trader personas failed or were skipped (failures=${summary.failures}, missingKeySkips=${summary.missingKeySkips})`;
  }
  if (summary.failures > 0 || summary.missingKeySkips > 0) {
    return `trader cycle had failures=${summary.failures}, missingKeySkips=${summary.missingKeySkips} of ${total} personas`;
  }
  return undefined;
}

/** Human-readable detail for a healthy trader cycle, for the heartbeat payload. */
export function traderCycleDetail(summary: TraderCycleSummary): string {
  return `personas=${summary.personasRun} stakes=${summary.stakes} skips=${summary.skips} failures=${summary.failures}`;
}

/** Type guard for a council cycle summary returned by `poll()`. */
export function isCouncilCycleSummary(value: unknown): value is CouncilCycleSummary {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<Record<keyof CouncilCycleSummary, unknown>>;
  const keys = ["evaluations", "stakes", "timeouts", "failures"] as const;
  return keys.every((k) => typeof r[k] === "number");
}

/**
 * Map a council cycle summary to a heartbeat error string when any persona
 * evaluation timed out, or undefined when the cycle completed without timeouts.
 */
export function councilCycleError(summary: CouncilCycleSummary): string | undefined {
  if (summary.timeouts <= 0) return undefined;
  const personas =
    summary.timedOutPersonas && summary.timedOutPersonas.length > 0
      ? `: ${summary.timedOutPersonas.join(", ")}`
      : "";
  return `council cycle had ${summary.timeouts} persona timeout(s)${personas}`;
}

/** Human-readable detail for a council cycle, for the heartbeat payload. */
export function councilCycleDetail(summary: CouncilCycleSummary): string {
  return `evaluations=${summary.evaluations} stakes=${summary.stakes} timeouts=${summary.timeouts} failures=${summary.failures}`;
}

function rateAlarm(
  id: string,
  window: FailureWindow,
  warn: number,
  critical: number,
  label: string,
): Alarm | null {
  // Rule 2: too small a sample cannot alarm, however bad the ratio looks.
  if (window.attempts < MIN_SAMPLES) return null;
  const ratio = failureRatio(window);
  return threshold(id, ratio, warn, critical, "ratio", (level) =>
    `${label} failure rate ${(ratio * 100).toFixed(1)}% over ${window.attempts} attempts (${level})`,
  );
}

/** The worst severity present. Empty means ok. */
export function worstSeverity(alarms: Alarm[]): Severity {
  if (alarms.some((a) => a.severity === "critical")) return "critical";
  if (alarms.some((a) => a.severity === "warn")) return "warn";
  return "ok";
}

export interface HealthReport {
  status: Severity;
  alarms: Alarm[];
  /** Probe groups reported as degraded because they missed the deadline. */
  timedOutProbes: HealthProbeGroup[];
  /** Every measurement, alarming or not, so a graph has data before an incident. */
  measurements: {
    indexLastSyncAgeSec: number | null;
    oldestQueuedJobAgeSec: number;
    oldestOverdueSettlementSec: number;
    oracleBacklog: number;
    rpcFailureRatio: number;
    facilitatorFailureRatio: number;
    sourceFailureRatio: number;
    workerAgesSec: Record<string, number | null>;
    /**
     * Trace id of each worker's last cycle, so the endpoint names the logs an
     * operator should open. Null where there is none to name — a beat written
     * outside a cycle, or a worker that has never reported.
     */
    workerTraceIds: Record<string, string | null>;
    /** Decimal USDC balance per worker agent; null where it has no trustline or cache expired past max age. */
    agentBalancesUsdc: Record<string, number | null>;
    /** Age in seconds of each agent balance reading; null when no reading exists. */
    agentBalanceAgesSec: Record<string, number | null>;
    /** Trader cycle detail per worker, when the beat carried one. */
    workerDetails: Record<string, string | null>;
  };
}

export function evaluateHealth(
  snapshot: HealthSnapshot,
  nowMs: number,
  overrides: Partial<Thresholds> = {},
): HealthReport {
  const t = { ...DEFAULT_THRESHOLDS, ...overrides };
  const alarms: Alarm[] = [];
  const workerAgesSec: Record<string, number | null> = {};
  const workerTraceIds: Record<string, string | null> = {};
  const workerDetails: Record<string, string | null> = {};

  // A probe group that missed the collector's deadline is degraded: one warn
  // alarm names it, and the group's signals are suppressed below so they can be
  // read as neither healthy nor missing.
  const timedOutProbes = [...new Set(snapshot.timedOutProbes ?? [])];
  const probeTimedOut = (group: HealthProbeGroup): boolean => timedOutProbes.includes(group);
  for (const group of timedOutProbes) {
    alarms.push({
      id: `probe.${group}.deadline`,
      severity: "warn",
      message: `${HEALTH_PROBE_GROUP_LABELS[group]} exceeded the health deadline and is reported as degraded`,
      observed: 0,
      threshold: 0,
      unit: "seconds",
    });
  }

  if (!probeTimedOut("database")) {
    for (const worker of snapshot.workers) {
    // Validated again here rather than trusted from the snapshot: this function
    // is the one place the id reaches a public, unauthenticated response.
    workerTraceIds[worker.name] = isTraceId(worker.lastTraceId) ? worker.lastTraceId : null;
    workerDetails[worker.name] = worker.lastDetail ?? null;
    if (worker.lastBeatAtMs === null) {
      // Rule 1: never reported is the worst case, not an unknown to ignore.
      workerAgesSec[worker.name] = null;
      alarms.push({
        id: `worker.${worker.name}.missing`,
        severity: "critical",
        message: `worker ${worker.name} has never reported a heartbeat`,
        observed: 0,
        threshold: t.workerStaleCriticalSec,
        unit: "seconds",
      });
      continue;
    }
    // A clock skew that puts a beat in the future must not read as "very fresh"
    // and it must not go negative either; treat it as fresh-but-clamped.
    const ageSec = Math.max(0, Math.round((nowMs - worker.lastBeatAtMs) / 1000));
    workerAgesSec[worker.name] = ageSec;
    // A slow worker sets its own bar: two missed cycles warn, four are critical.
    // Never tighter than the global default, so declaring a short interval cannot
    // make a worker alarm-happy.
    const interval = worker.expectedIntervalSec ?? 0;
    const stale = threshold(
      `worker.${worker.name}.stale`,
      ageSec,
      Math.max(t.workerStaleWarnSec, interval * 2),
      Math.max(t.workerStaleCriticalSec, interval * 4),
      "seconds",
      (level) => `worker ${worker.name} last reported ${ageSec}s ago (${level})`,
    );
    if (stale) alarms.push(stale);
    if (worker.lastError) {
      // A worker that beats while failing is alive and broken, which a staleness
      // check alone would call healthy.
      alarms.push({
        id: `worker.${worker.name}.error`,
        severity: "warn",
        message: `worker ${worker.name} reported an error: ${worker.lastError}`,
        observed: 1,
        threshold: 1,
        unit: "count",
      });
    }
    }
  }

  if (!probeTimedOut("database")) {
    if (snapshot.indexLastSyncAgeSec === null) {
      // Rule 1 again: an index that has never synced is empty, not fresh.
      alarms.push({
        id: "index.never_synced",
        severity: "critical",
        message: "read-index has never completed a sync",
        observed: 0,
        threshold: t.indexStaleCriticalSec,
        unit: "seconds",
      });
    } else {
      const stale = threshold(
        "index.stale",
        snapshot.indexLastSyncAgeSec,
        t.indexStaleWarnSec,
        t.indexStaleCriticalSec,
        "seconds",
        (level) => `read-index last synced ${snapshot.indexLastSyncAgeSec}s ago (${level})`,
      );
      if (stale) alarms.push(stale);
    }

    const queue = threshold(
      "queue.lag",
      snapshot.oldestQueuedJobAgeSec,
      t.queueLagWarnSec,
      t.queueLagCriticalSec,
      "seconds",
      (level) => `oldest queued job is ${snapshot.oldestQueuedJobAgeSec}s old (${level})`,
    );
    if (queue) alarms.push(queue);

    // Rule 3: the age of the oldest UNSETTLED market, not the average of settled
    // ones — the latter improves as things get stuck.
    const settlement = threshold(
      "settlement.overdue",
      snapshot.oldestOverdueSettlementSec,
      t.settlementWarnSec,
      t.settlementCriticalSec,
      "seconds",
      (level) =>
        `a market has been awaiting settlement for ${snapshot.oldestOverdueSettlementSec}s past its deadline (${level})`,
    );
    if (settlement) alarms.push(settlement);

    const backlog = threshold(
      "oracle.backlog",
      snapshot.oracleBacklog,
      t.oracleBacklogWarn,
      t.oracleBacklogCritical,
      "count",
      (level) => `${snapshot.oracleBacklog} markets are past deadline awaiting the oracle (${level})`,
    );
    if (backlog) alarms.push(backlog);
  }

  if (!probeTimedOut("failure-window")) {
    const rpc = rateAlarm("rpc.failures", snapshot.rpc, t.rpcFailureWarn, t.rpcFailureCritical, "RPC");
    if (rpc) alarms.push(rpc);

    const facilitator = rateAlarm(
      "facilitator.failures",
      snapshot.facilitator,
      t.facilitatorFailureWarn,
      t.facilitatorFailureCritical,
      "x402 facilitator",
    );
    if (facilitator) alarms.push(facilitator);

    // Research sources are a soft dependency: a dead source degrades evidence
    // quality, it does not take the product down, so it can only ever warn.
    const sources = rateAlarm(
      "sources.failures",
      snapshot.sources,
      t.sourceFailureWarn,
      Number.POSITIVE_INFINITY,
      "research source",
    );
    if (sources) alarms.push(sources);
  }

  if (!probeTimedOut("balance")) {
    for (const [name, balance] of Object.entries(snapshot.agentBalancesUsdc ?? {})) {
    if (balance === null) {
      alarms.push({
        id: `agent.${name}.untrusted`,
        severity: "critical",
        message: `agent ${name} has no USDC trustline or account`,
        observed: 0,
        threshold: t.agentBalanceCriticalUsdc,
        unit: "count",
      });
    } else {
      const balanceAlarm = threshold(
        `agent.${name}.balance`,
        -balance,
        -t.agentBalanceWarnUsdc,
        -t.agentBalanceCriticalUsdc,
        "count",
        (level) => `agent ${name} USDC balance is low: ${balance.toFixed(2)} (${level})`,
      );
      if (balanceAlarm) {
        alarms.push({
          ...balanceAlarm,
          observed: balance,
          threshold: balanceAlarm.severity === "critical" ? t.agentBalanceCriticalUsdc : t.agentBalanceWarnUsdc,
        });
      }
    }
    }
  }

  return {
    status: worstSeverity(alarms),
    // Critical first so a truncated pager message still carries the worst news.
    alarms: alarms.sort((a, b) => severityRank(b.severity) - severityRank(a.severity)),
    timedOutProbes,
    measurements: {
      indexLastSyncAgeSec: snapshot.indexLastSyncAgeSec,
      oldestQueuedJobAgeSec: snapshot.oldestQueuedJobAgeSec,
      oldestOverdueSettlementSec: snapshot.oldestOverdueSettlementSec,
      oracleBacklog: snapshot.oracleBacklog,
      rpcFailureRatio: failureRatio(snapshot.rpc),
      facilitatorFailureRatio: failureRatio(snapshot.facilitator),
      sourceFailureRatio: failureRatio(snapshot.sources),
      workerAgesSec,
      workerTraceIds,
      agentBalancesUsdc: { ...(snapshot.agentBalancesUsdc ?? {}) },
      agentBalanceAgesSec: { ...(snapshot.agentBalanceAgesSec ?? {}) },
      workerDetails,
    },
  };
}

function severityRank(severity: Severity): number {
  return severity === "critical" ? 2 : severity === "warn" ? 1 : 0;
}

/** HTTP status for a probe: 503 only when something is actually broken. */
export function healthHttpStatus(status: Severity): number {
  return status === "critical" ? 503 : 200;
}

// ── Health probe deadline ─────────────────────────────────────────────────────

/**
 * Default overall deadline (ms) bounding `/api/health`'s parallel dependency
 * probes. The endpoint is what a load balancer and an operator both read during
 * an incident, so a single hung dependency (a database socket that never errors,
 * a Horizon read that never returns) must not be able to stall the response past
 * this bound.
 */
export const DEFAULT_HEALTH_PROBE_DEADLINE_MS = 2_500;

/** Environment override for the health probe deadline. */
export const HEALTH_PROBE_DEADLINE_ENV = "HEALTH_PROBE_DEADLINE_MS";

/**
 * Deadline for `/api/health`'s dependency probes, in milliseconds.
 *
 * A non-positive or unparsable override falls back to the default rather than
 * throwing: the health endpoint must answer even when its configuration is bad.
 */
export function healthProbeDeadlineMs(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): number {
  const raw = env[HEALTH_PROBE_DEADLINE_ENV]?.trim();
  if (!raw) return DEFAULT_HEALTH_PROBE_DEADLINE_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_HEALTH_PROBE_DEADLINE_MS;
}

/**
 * The sentinel a deadline race resolves with. A class rather than a bare symbol
 * so typed outcomes narrow cleanly and nobody can forge a timeout mid-signal.
 */
class HealthProbeTimedOut {
  readonly timedOut = true as const;
}

/** Shared instance: timeouts are distinguished by identity, not contents. */
export const PROBE_TIMED_OUT = new HealthProbeTimedOut();

/** Either a probe group's result or the shared timeout sentinel. */
export type HealthProbeOutcome<T> = T | HealthProbeTimedOut;

/** True when a probe group outcome is the timeout sentinel. */
export function isProbeTimedOut<T>(outcome: HealthProbeOutcome<T>): outcome is HealthProbeTimedOut {
  return (outcome as unknown) === (PROBE_TIMED_OUT as unknown);
}

/** Timer injection for `probeWithDeadline`, so tests need no real sleeps. */
export interface HealthProbeTimers {
  setTimeout?: typeof globalThis.setTimeout;
  clearTimeout?: typeof globalThis.clearTimeout;
}

/**
 * Bound one probe group by the overall deadline.
 *
 * Resolves with the probe's own value when it settles in time, with
 * {@link PROBE_TIMED_OUT} when the deadline wins, and rejects with the probe's
 * own error otherwise — the caller decides which failures are nulls and which
 * are alarms, so wrapping cannot change existing error semantics.
 *
 * Timers are released as soon as the probe settles, and unref'd so a pending
 * deadline cannot keep a shutting-down process alive. Kept in this pure module
 * rather than `lib/ops/heartbeat.ts` so its coverage does not depend on the
 * database layer loading.
 */
export function probeWithDeadline<T>(
  probe: Promise<T>,
  deadlineMs: number,
  timers: HealthProbeTimers = {},
): Promise<HealthProbeOutcome<T>> {
  if (!(deadlineMs > 0)) return probe;
  const schedule = timers.setTimeout ?? globalThis.setTimeout;
  const cancel = timers.clearTimeout ?? globalThis.clearTimeout;
  return new Promise<HealthProbeOutcome<T>>((resolve, reject) => {
    const timer = schedule(() => resolve(PROBE_TIMED_OUT as HealthProbeOutcome<T>), deadlineMs);
    if (typeof (timer as { unref?: () => void } | undefined)?.unref === "function") {
      (timer as { unref: () => void }).unref();
    }
    const settle = (finish: () => void) => {
      cancel(timer);
      finish();
    };
    probe.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
  });
}


// ── Heartbeat storage ─────────────────────────────────────────────────────────

/** Workers expected to report. A worker missing from a snapshot cannot alarm. */
export const MONITORED_WORKERS = ["oracle", "market_creator", "council", "sync", "traders"] as const;
export type MonitoredWorker = (typeof MONITORED_WORKERS)[number];

/**
 * Heartbeats live in `sync_meta` rather than a table of their own. They are a
 * handful of rows overwritten in place, and a new table would need a migration to
 * hold less than a kilobyte.
 */
export function heartbeatKey(worker: MonitoredWorker): string {
  return `heartbeat:${worker}`;
}

export interface HeartbeatPayload {
  atMs: number;
  error?: string;
  /**
   * The worker's own poll cadence, reported with the beat.
   *
   * The worker knows its cadence; the reader would have to guess it from another
   * process's environment variables.
   */
  intervalSec?: number;
  /** Trace id of the cycle this beat came from, for log correlation. */
  traceId?: string;
  /** Free-form cycle detail, e.g. the trader summary, for `/api/health`. */
  detail?: string;
}

export function encodeHeartbeat(payload: HeartbeatPayload): string {
  return JSON.stringify(payload);
}

/**
 * A malformed or missing heartbeat decodes to "never reported" rather than
 * throwing — a corrupt row must not take the health endpoint down with it, and
 * rule 1 already makes "never reported" the loud case.
 *
 * `traceId` is validated on read with the same rule the HTTP edge applies. The row
 * is written by a worker, but a health endpoint that echoes whatever a `sync_meta`
 * row contains is a public endpoint echoing whatever is in that row — and this one
 * is unauthenticated on purpose. A row that cannot be a trace id yields no trace
 * id, which is the fail-closed direction.
 */
export function decodeHeartbeat(raw: string | null): HeartbeatPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const atMs = (parsed as { atMs?: unknown }).atMs;
    if (typeof atMs !== "number" || !Number.isFinite(atMs)) return null;
    const error = (parsed as { error?: unknown }).error;
    const intervalSec = (parsed as { intervalSec?: unknown }).intervalSec;
    const traceId = (parsed as { traceId?: unknown }).traceId;
    const detail = (parsed as { detail?: unknown }).detail;
    const payload: HeartbeatPayload = {
      atMs,
      error: typeof error === "string" && error.length > 0 ? error : undefined,
      intervalSec:
        typeof intervalSec === "number" && Number.isFinite(intervalSec) && intervalSec > 0
          ? intervalSec
          : undefined,
    };
    if (typeof detail === "string" && detail.length > 0) payload.detail = detail;
    // Omitted rather than set to `undefined`: this field is additive, and a row
    // written before it existed must decode to exactly what it always did. An
    // explicit `traceId: undefined` key is a different object under deep equality,
    // which is the kind of difference that breaks a caller's comparison for no
    // reason. A malformed id is dropped the same way — the row is still a good
    // heartbeat, it just cannot name a trace.
    if (isTraceId(traceId)) payload.traceId = traceId;
    return payload;
  } catch {
    return null;
  }
}

// ── Agent balance cache ───────────────────────────────────────────────────────

/**
 * Default time-to-live (30s) for cached agent USDC balance lookups behind
 * `/api/health`, preventing unauthenticated health polls from hitting Horizon
 * on every request.
 */
export const AGENT_BALANCE_CACHE_TTL_MS = 30_000;

/**
 * Maximum age bound (300s / 5m) for serving a stale cached balance when Horizon
 * refreshes fail. Once a cached entry exceeds this bound, lookups fall back to
 * `null` while keeping the reported balance age visible.
 */
export const AGENT_BALANCE_MAX_AGE_MS = 300_000;

export interface CachedAgentBalance {
  /** Cached USDC balance, or `null` if unavailable or older than `maxAgeMs`. */
  balance: number | null;
  /** Age in seconds of the last successful balance fetch, or `null` if never fetched. */
  ageSec: number | null;
}

export interface AgentBalanceCacheOptions {
  /** Freshness window before triggering a Horizon refresh. Defaults to 30s. */
  ttlMs?: number;
  /** Maximum staleness bound before falling back to `null`. Defaults to 300s. */
  maxAgeMs?: number;
}

export interface AgentBalanceCache {
  get(
    key: string,
    fetcher: () => Promise<number | null>,
    nowMs?: number,
  ): Promise<CachedAgentBalance>;
  clear(): void;
}

interface CacheEntry {
  balance: number | null;
  fetchedAtMs: number;
}

/**
 * Short-lived in-memory cache for agent USDC balance lookups.
 *
 * - Serves fresh entries within `ttlMs` without invoking `fetcher`.
 * - Deduplicates concurrent in-flight refreshes for the same key.
 * - On refresh failure, serves the last cached value up to `maxAgeMs`, and
 *   falls back to `null` once older than `maxAgeMs`, always keeping `ageSec`
 *   visible for observability.
 */
export function createAgentBalanceCache(
  options: AgentBalanceCacheOptions = {},
): AgentBalanceCache {
  const ttlMs = options.ttlMs ?? AGENT_BALANCE_CACHE_TTL_MS;
  const maxAgeMs = options.maxAgeMs ?? AGENT_BALANCE_MAX_AGE_MS;
  const entries = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<CachedAgentBalance>>();

  const ageSecOf = (fetchedAtMs: number, nowMs: number): number =>
    Math.max(0, Math.round((nowMs - fetchedAtMs) / 1000));

  return {
    async get(
      key: string,
      fetcher: () => Promise<number | null>,
      nowMs: number = Date.now(),
    ): Promise<CachedAgentBalance> {
      const existing = entries.get(key);
      if (existing) {
        const ageMs = nowMs - existing.fetchedAtMs;
        if (ageMs < ttlMs && ageMs <= maxAgeMs) {
          return { balance: existing.balance, ageSec: ageSecOf(existing.fetchedAtMs, nowMs) };
        }
      }

      const pending = inflight.get(key);
      if (pending) return pending;

      const promise = (async (): Promise<CachedAgentBalance> => {
        try {
          const balance = await fetcher();
          entries.set(key, { balance, fetchedAtMs: nowMs });
          return { balance, ageSec: 0 };
        } catch {
          if (existing) {
            const ageMs = nowMs - existing.fetchedAtMs;
            const ageSec = ageSecOf(existing.fetchedAtMs, nowMs);
            if (ageMs <= maxAgeMs) {
              return { balance: existing.balance, ageSec };
            }
            return { balance: null, ageSec };
          }
          return { balance: null, ageSec: null };
        } finally {
          inflight.delete(key);
        }
      })();

      inflight.set(key, promise);
      return promise;
    },

    clear(): void {
      entries.clear();
      inflight.clear();
    },
  };
}
