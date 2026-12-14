import type { CalendarState, NormalisedEvent } from './types';

export interface UpcomingEvents {
  events: NormalisedEvent[];
  /** ISO time of the last successful pull; null before the first. */
  lastSuccessAt: string | null;
}

/** Today's date as `yyyy-mm-dd` in an IANA time zone. */
export function dateIn(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * The stored events that are not over at `now`, and the last-success time. Past events are dropped
 * here, at read time, so a copy that has gone stale (Google failing) never shows a finished event.
 * A timed event is over at its end; an all-day event is over once its (exclusive) end date has come,
 * judged in the zone the copy was pulled in. Nothing is stored yet: empty, with no last success.
 */
export function readUpcoming(state: CalendarState | null, now: Date): UpcomingEvents {
  if (!state) return { events: [], lastSuccessAt: null };
  const today = state.timeZone ? dateIn(state.timeZone, now) : now.toISOString().slice(0, 10);
  const events = state.events.filter((event) => (event.allDay ? event.end > today : Date.parse(event.end) > now.getTime()));
  return { events, lastSuccessAt: state.lastSuccessAt };
}
