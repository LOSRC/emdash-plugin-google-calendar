import { normaliseEvent } from './normalise';
import { TimeoutError, withTimeout } from './timeout';
import type { CalendarClient, CalendarState } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The whole pull, every request included, is given this long. EmDash abandons a cron handler after 30 s
 * (the plugin sets that timeout explicitly), so a slow or hung Google must become a recorded failure
 * well before then, leaving time to store it, purge and send the alert.
 */
export const PULL_TIMEOUT_MS = 15_000;

/** Where the latest good copy lives. */
export interface StateStore {
  read(): Promise<CalendarState | null>;
  write(state: CalendarState): Promise<void>;
}

export interface PullInput {
  client: CalendarClient;
  store: StateStore;
  now: Date;
  daysAhead: number;
  timeZone: string;
  /** How long the pull may take before it counts as a failure. Default {@link PULL_TIMEOUT_MS}. */
  timeoutMs?: number;
}

export type PullResult =
  | { ok: true; state: CalendarState }
  /** `state` is what is stored after the failure: the last good copy, the count so far and the reason. */
  | { ok: false; error: string; state: CalendarState };

/**
 * One pull: ask Google for the events from now to `daysAhead` days on and, only if Google answers,
 * replace the stored copy and record the success (the failure count back to 0). Never rejects: a
 * pull that takes longer than `timeoutMs` is a failure too, the hung request abandoned. A failure leaves the stored copy as it was, adds one to the consecutive-failure count, keeps the reason,
 * and is reported in the result.
 */
export async function runPull({ client, store, now, daysAhead, timeZone, timeoutMs = PULL_TIMEOUT_MS }: PullInput): Promise<PullResult> {
  try {
    const window = {
      timeMin: now.toISOString(),
      timeMax: new Date(now.getTime() + daysAhead * DAY_MS).toISOString(),
      timeZone,
    };
    const raw = await withTimeout(
      timeoutMs,
      () => new TimeoutError(`The pull did not finish within ${Math.round(timeoutMs / 1000)} s.`, timeoutMs),
      () => client.listEvents(window),
    );
    const state: CalendarState = {
      events: raw.map((event) => normaliseEvent(event, timeZone)),
      lastSuccessAt: now.toISOString(),
      timeZone,
      failureCount: 0,
      lastError: null,
    };
    await store.write(state);
    return { ok: true, state };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The pull failed.';
    return { ok: false, error: message, state: await recordFailure(store, message, now, timeZone) };
  }
}

/**
 * Add one to the failure count and keep the reason, leaving the copy as it is, and return the state
 * as it now stands. Never rejects. When the stored copy cannot be read nothing is written: a state
 * built from nothing would replace the good copy with an empty one. The returned state is then the
 * count and reason alone, not stored.
 */
export async function recordFailure(store: StateStore, message: string, now: Date, timeZone: string | null): Promise<CalendarState> {
  const lastError = { message, at: now.toISOString() };
  let previous: CalendarState | null;
  try {
    previous = await store.read();
  } catch {
    return { events: [], lastSuccessAt: null, timeZone, failureCount: 1, lastError };
  }
  const state: CalendarState = {
    ...(previous ?? { events: [], lastSuccessAt: null, timeZone }),
    failureCount: (previous?.failureCount ?? 0) + 1,
    lastError,
  };
  await store.write(state).catch(() => undefined);
  return state;
}
