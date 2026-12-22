/**
 * Bounded deadline enforcement for a single council persona evaluation.
 *
 * Wraps a persona's paid peer reads + evaluation in an AbortController-backed
 * deadline so one slow or wedged persona cannot stall the rest of the cycle.
 */

export class PersonaEvaluationTimeoutError extends Error {
  readonly personaSlug: string;
  readonly claimId: number;
  readonly deadlineMs: number;

  constructor(personaSlug: string, claimId: number, deadlineMs: number) {
    super(
      `persona ${personaSlug} timed out after ${deadlineMs}ms on claim #${claimId}`,
    );
    this.name = "PersonaEvaluationTimeoutError";
    this.personaSlug = personaSlug;
    this.claimId = claimId;
    this.deadlineMs = deadlineMs;
  }
}

export interface RunWithPersonaDeadlineOptions<T> {
  personaSlug: string;
  claimId: number;
  /**
   * Maximum time in ms for this persona's peer reads + evaluation.
   * A value of 0 or less disables the deadline.
   */
  deadlineMs: number;
  /** Work to run with an AbortSignal that fires when the deadline expires. */
  task: (signal: AbortSignal) => Promise<T>;
  /** Injectable timer functions for deterministic fake-clock tests. */
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
}

/**
 * Run `task` under a bounded deadline. When `deadlineMs` expires, the
 * `AbortSignal` passed to `task` is aborted with a
 * {@link PersonaEvaluationTimeoutError} and the returned promise rejects
 * immediately with that error so the caller can move on to the next persona.
 */
export async function runWithPersonaDeadline<T>(
  opts: RunWithPersonaDeadlineOptions<T>,
): Promise<T> {
  const {
    personaSlug,
    claimId,
    deadlineMs,
    task,
    setTimeout: setTimeoutFn = globalThis.setTimeout,
    clearTimeout: clearTimeoutFn = globalThis.clearTimeout,
  } = opts;

  const controller = new AbortController();

  if (deadlineMs <= 0) {
    return await task(controller.signal);
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeoutFn(() => {
      timedOut = true;
      const err = new PersonaEvaluationTimeoutError(personaSlug, claimId, deadlineMs);
      controller.abort(err);
      reject(err);
    }, deadlineMs);
  });

  const taskPromise = Promise.resolve().then(() => task(controller.signal));
  // Prevent an unhandled rejection if the underlying task rejects after the
  // deadline has already fired and been returned to the caller.
  taskPromise.catch(() => {});

  try {
    return await Promise.race([taskPromise, timeoutPromise]);
  } finally {
    if (timer !== null && !timedOut) {
      clearTimeoutFn(timer);
    }
    timer = null;
  }
}
