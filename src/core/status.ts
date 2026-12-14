import type { CalendarState, PullError } from './types';

/** What the admin page shows about the stored copy: no events, only how many. */
export interface CalendarStatus {
  /** ISO time of the last successful pull; null before the first. */
  lastSuccessAt: string | null;
  /** Events held in the stored copy. */
  eventCount: number;
  /** Pulls that have failed in a row; 0 when the last pull worked. */
  failureCount: number;
  /** The latest failure, kept until a pull succeeds; null when the last pull worked. */
  lastError: PullError | null;
}

/** The status of a stored state (null before anything is stored). */
export function describeState(state: CalendarState | null): CalendarStatus {
  return {
    lastSuccessAt: state?.lastSuccessAt ?? null,
    eventCount: Array.isArray(state?.events) ? state.events.length : 0,
    failureCount: state?.failureCount ?? 0,
    lastError: state?.lastError ?? null,
  };
}
