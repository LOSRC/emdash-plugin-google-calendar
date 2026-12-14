import { EVENTS_CACHE_TAG } from './cache-tag';
import { purgeFailure, type PurgeTags } from './purge';
import { dateIn } from './reader';
import type { NormalisedEvent } from './types';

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
}

/**
 * Purge the events tag when one is wanted: the stored events changed, a new day has begun in the
 * configured zone (the midnight purge, so a finished event or a "today" label never outlives its day),
 * or an earlier purge is still pending. One run makes at most one purge. A failed purge (it rejects or
 * resolves `{ success: false }`) sets the pending marker, which every later run retries; it is logged
 * and never thrown, and it is not a Google failure. The first run only records the date: nothing the
 * plugin could purge is cached yet.
 */
export async function refreshCache({ changed, now, timeZone, purge, store, log }: RefreshInput): Promise<void> {
  try {
    const stored = await store.read();
    const today = dateIn(timeZone, now);
    const pending = stored?.purgePending === true;
    const midnightDue = typeof stored?.lastMidnightPurged === 'string' && stored.lastMidnightPurged < today;
    if (!changed && !pending && !midnightDue) {
      if (typeof stored?.lastMidnightPurged !== 'string') await store.write({ purgePending: false, lastMidnightPurged: today });
      return;
    }

    let failed = false;
    try {
      // Checked here as well as in `purgeWorkerCache`: a `purge` hook a site supplies (a test's, or a
      // wrapper around `cache.purge`) may resolve `{ success: false }` without going through that check.
      const failure = purgeFailure(await purge([EVENTS_CACHE_TAG]));
      if (failure) throw new Error(failure);
    } catch (error) {
      failed = true;
      log.error('Google Calendar could not purge its cache tag; it will retry on the next run', error);
    }
    await store.write({ purgePending: failed, lastMidnightPurged: today });
  } catch (error) {
    log.error('Google Calendar could not record its cache purge', error);
  }
}
