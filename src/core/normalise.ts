import type { NormalisedEvent, RawEvent } from './types';

/**
 * Google's event as the plugin stores it. Every event is kept: there is no filtering. Times are
 * Google's own (it answers in the time zone the pull asked for); all-day events keep their dates, with
 * Google's exclusive end.
 */
export function normaliseEvent(raw: RawEvent): NormalisedEvent {
  const allDay = raw.start?.dateTime === undefined;
  return {
    title: raw.summary ?? '',
    start: raw.start?.dateTime ?? raw.start?.date ?? '',
    end: raw.end?.dateTime ?? raw.end?.date ?? '',
    allDay,
    location: raw.location ?? '',
    description: raw.description ?? '',
  };
}
