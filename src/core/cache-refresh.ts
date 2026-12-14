import { EVENTS_CACHE_TAG } from './cache-tag';
import { purgeFailure, type PurgeTags } from './purge';
import { dateIn } from './reader';
import { TimeoutError, withTimeout } from './timeout';
import type { NormalisedEvent } from './types';

/** The purge is given this long; a purge that never answers counts as a failed one. */
export const PURGE_TIMEOUT_MS = 5000;

/** Whether a pull changed what is stored. Compared event by event, in order. */
export function eventsChanged(before: NormalisedEvent[], after: NormalisedEvent[]): boolean {
  return JSON.stringify(before) !== JSON.stringify(after);
}

/** What the cache refresh remembers between runs. */
export interface PurgeState {
  /** A purge was wanted and failed: every run retries it until one succeeds. */
  purgePending: boolean;
  /** The local date (`yyyy-mm-dd`, in the configured zone) whose midnight purge was last requested; null before the first run. */
  lastMidnightPurged: string | null;
}

/** Where the {@link PurgeState} lives. */
export interface PurgeStateStore {
  read(): Promise<Partial<PurgeState> | null>;
  write(state: PurgeState): Promise<void>;
}

export interface RefreshInput {
  /** Whether this run changed the stored events. */
  changed: boolean;
  now: Date;
  /** IANA name: the zone whose midnight triggers a purge. */
  timeZone: string;
  purge: PurgeTags;
  store: PurgeStateStore;
  log: { error(message: string, data?: unknown): void };
  /** Default {@link PURGE_TIMEOUT_MS}. */
  purgeTimeoutMs?: number;
}

/**
 * Purge the events tag when one is wanted: the stored events changed, a new day has begun in the
 * configured zone (the midnight purge, so a finished event or a "today" label never outlives its day),
 * or an earlier purge is still pending. One run makes at most one purge. A failed purge (it rejects or
 * resolves `{ success: false }`) sets the pending marker, which every later run retries; it is logged
 * and never thrown, and it is not a Google failure. The first run only records the date: nothing the
 * plugin could purge is cached yet.
 */
export async function refreshCache({ changed, now, timeZone, purge, store, log, purgeTimeoutMs = PURGE_TIMEOUT_MS }: RefreshInput): Promise<void> {
  try {
    const stored = await store.read();
    const today = dateIn(timeZone, now);
    const pending = stored?.purgePending === true;
    const midnightDue = typeof stored?.lastMidnightPurged === 'string' && stored.lastMidnightPurged < today;
    if (!changed && !pending && !midnightDue) {
      if (typeof stored?.lastMidnightPurged !== 'string') await store.write({ purgePending: false, lastMidnightPurged: today });
      return;
    }

    // The marker goes down first and is cleared only once the purge has succeeded: a run that is cut
    // off between storing the events and purging (the host abandons a handler past its timeout, or the
    // Worker is evicted) leaves it set, and the next run retries.
    try {
      await store.write({ purgePending: true, lastMidnightPurged: today });
    } catch (error) {
      log.error('Google Calendar could not record that a cache purge is pending', error);
    }

    let failed = false;
    try {
      // Checked here as well as in `purgeWorkerCache`: a `purge` hook a site supplies (a test's, or a
      // wrapper around `cache.purge`) may resolve `{ success: false }` without going through that check.
      const failure = purgeFailure(
        await withTimeout(
          purgeTimeoutMs,
          () => new TimeoutError(`the purge did not answer within ${Math.round(purgeTimeoutMs / 1000)} s`, purgeTimeoutMs),
          () => purge([EVENTS_CACHE_TAG]),
        ),
      );
      if (failure) throw new Error(failure);
    } catch (error) {
      failed = true;
      log.error('Google Calendar could not purge its cache tag; it will retry on the next run', error);
    }
    if (!failed) await store.write({ purgePending: false, lastMidnightPurged: today });
  } catch (error) {
    log.error('Google Calendar could not record its cache purge', error);
  }
}
