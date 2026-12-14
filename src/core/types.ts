/** An event as Google's events.list returns it: only the fields the plugin reads. */
export interface RawEvent {
  id?: string;
  status?: string;
  /** May be absent: an untitled event. */
  summary?: string;
  /** May hold HTML. */
  description?: string;
  location?: string;
  /** A timed event has `dateTime` (RFC 3339 with an offset); an all-day event has `date` (`yyyy-mm-dd`). */
  start?: { dateTime?: string; date?: string; timeZone?: string };
  /** Exclusive: an all-day event on 25 December ends on 2026-12-26. */
  end?: { dateTime?: string; date?: string; timeZone?: string };
  /** On an instance of a repeating event (`singleEvents`): the id of the series it belongs to. */
  recurringEventId?: string;
  /** On an instance of a repeating event: when the series would have started it, before any edit of that one instance. */
  originalStartTime?: { dateTime?: string; date?: string; timeZone?: string };
}

/** The window one pull asks Google for. `timeMin` is applied to an event's end, `timeMax` to its start. */
export interface EventWindow {
  /** RFC 3339. */
  timeMin: string;
  /** RFC 3339. */
  timeMax: string;
  /** IANA name; Google answers times in this zone. */
  timeZone: string;
}

/** What the pull needs from Google. The real client and the in-memory fake both satisfy it. */
export interface CalendarClient {
  /** Rejects when Google cannot be reached or answers an error. */
  listEvents(window: EventWindow): Promise<RawEvent[]>;
}

/**
 * An event as the plugin stores it and the reader returns it. Every event the calendar returns is
 * stored: nothing is filtered.
 */
export interface NormalisedEvent {
  /** Empty when the calendar event has no title. */
  title: string;
  /** A timed event: RFC 3339 with an offset. An all-day event: `yyyy-mm-dd`. */
  start: string;
  /** As `start`. For an all-day event the date is exclusive, as Google's is. */
  end: string;
  allDay: boolean;
  /** Free text; empty when there is none. */
  location: string;
  /** Empty when there is none. */
  description: string;
}

/** The stored state: the latest good copy of the events, and when it was pulled. */
export interface CalendarState {
  events: NormalisedEvent[];
  /** ISO time of the last successful pull; null before the first. */
  lastSuccessAt: string | null;
  /** The time zone the copy was pulled in; the reader needs it to tell when an all-day event is over. */
  timeZone: string | null;
  /** Pulls that have failed in a row; 0 or absent after a success. Absent in a copy stored before failures were counted. */
  failureCount?: number;
  /** The latest failure, kept until a pull succeeds; null or absent when the last pull worked. */
  lastError?: PullError | null;
}

/** Why the latest pull failed. Holds no secret: it is what Google's error, or the plugin's own, said. */
export interface PullError {
  message: string;
  /** ISO time of the failed pull. */
  at: string;
}
