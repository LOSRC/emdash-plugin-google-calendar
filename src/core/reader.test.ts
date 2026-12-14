import { describe, expect, it } from 'vitest';
import { readUpcoming } from './reader';
import type { CalendarState, NormalisedEvent } from './types';

const NOW = new Date('2026-12-14T12:00:00Z');

const timed = (title: string, start: string, end: string): NormalisedEvent => ({ title, start, end, allDay: false, location: '', description: '' });
const allDay = (title: string, start: string, end: string): NormalisedEvent => ({ title, start, end, allDay: true, location: '', description: '' });

const stored = (events: NormalisedEvent[], timeZone = 'Europe/London'): CalendarState => ({
  events,
  lastSuccessAt: '2026-12-14T11:50:00.000Z',
  timeZone,
});

describe('readUpcoming', () => {
  it('drops finished events, keeps ones in progress or to come, and returns the last-success time', () => {
    const result = readUpcoming(
      stored([
        timed('Finished', '2026-12-14T10:00:00Z', '2026-12-14T11:00:00Z'),
        timed('Ends exactly now', '2026-12-14T11:00:00Z', '2026-12-14T12:00:00Z'),
        timed('In progress', '2026-12-14T11:30:00Z', '2026-12-14T12:30:00Z'),
        timed('Later', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z'),
      ]),
      NOW,
    );

    expect(result.events.map((event) => event.title)).toEqual(['In progress', 'Later']);
    expect(result.lastSuccessAt).toBe('2026-12-14T11:50:00.000Z');
  });

  it('keeps an all-day event through its last day, in the stored time zone', () => {
    const events = stored([
      allDay('Yesterday', '2026-12-13', '2026-12-14'),
      allDay('Today', '2026-12-14', '2026-12-15'),
      allDay('Three days, on its second', '2026-12-13', '2026-12-16'),
    ]);

    expect(readUpcoming(events, NOW).events.map((event) => event.title)).toEqual(['Today', 'Three days, on its second']);
  });

  it('decides what day it is from the stored time zone', () => {
    // 2026-12-14T23:30Z is already the 15th in Auckland (UTC+13), still the 14th in London.
    const late = new Date('2026-12-14T23:30:00Z');
    const events = [allDay('The 14th', '2026-12-14', '2026-12-15')];

    expect(readUpcoming(stored(events, 'Europe/London'), late).events).toHaveLength(1);
    expect(readUpcoming(stored(events, 'Pacific/Auckland'), late).events).toHaveLength(0);
  });

  it('answers empty, with no last success, before the first pull', () => {
    expect(readUpcoming(null, NOW)).toEqual({ events: [], lastSuccessAt: null });
  });
});
