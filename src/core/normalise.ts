import { htmlToText } from './html';
import type { NormalisedEvent, RawEvent } from './types';

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * An RFC 3339 time as the same instant written in `timeZone`: its wall-clock time and that zone's UTC
 * offset at that instant (`2027-03-29T18:30:00+01:00`), so the offset is right on both sides of a clock
 * change. Anything that is not a time is returned as it came.
 */
export function inTimeZone(dateTime: string, timeZone: string): string {
  const instant = Date.parse(dateTime);
  if (Number.isNaN(instant)) return dateTime;
  const whole = Math.floor(instant / 1000) * 1000;
  const part: Record<string, number> = {};
  for (const { type, value } of wallClock(timeZone).formatToParts(new Date(whole))) {
    if (type !== 'literal') part[type] = Number(value);
  }
  const wall = Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!);
  const offsetMinutes = Math.round((wall - whole) / 60_000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const two = (n: number) => String(n).padStart(2, '0');
  return (
    `${String(part.year).padStart(4, '0')}-${two(part.month!)}-${two(part.day!)}` +
    `T${two(part.hour!)}:${two(part.minute!)}:${two(part.second!)}` +
    `${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
  );
}

/**
 * Google's event as the plugin stores it. Every event is kept: there is no filtering. A timed event's
 * times are written in the configured time zone, whatever zone Google answered in; an all-day event
 * keeps its dates, which belong to no zone, with Google's exclusive end. A description's HTML becomes
 * plain text; a title or location typed with stray spaces at either end (a real calendar has them) is stored without.
 */
export function normaliseEvent(raw: RawEvent, timeZone: string): NormalisedEvent {
  const allDay = raw.start?.dateTime === undefined;
  const when = (point: RawEvent['start']) => (point?.dateTime !== undefined ? inTimeZone(point.dateTime, timeZone) : (point?.date ?? ''));
  return {
    title: (raw.summary ?? '').trim(),
    start: when(raw.start),
    end: when(raw.end),
    allDay,
    location: (raw.location ?? '').trim(),
    description: htmlToText(raw.description ?? ''),
  };
}
