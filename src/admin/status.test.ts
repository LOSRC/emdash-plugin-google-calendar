/**
 * A deliberate exception to testing only through the plugin's public seams: this is the admin page's
 * pure logic (how times, counts and failures read to the editor), and the page itself is not rendered
 * in a browser by this package's tests. Testing these few functions directly is the cheapest way to
 * cover what the page does that is not drawing.
 */
import { describe, expect, it } from 'vitest';
import { eventCountText, formatWhen, lastErrorText, lastPullText, pullDoneText, readFailure, timeAgo } from './status';
import type { CalendarStatus } from '../core/status';

const NOW = new Date('2026-12-14T12:00:00Z');
const status = (patch: Partial<CalendarStatus> = {}): CalendarStatus => ({ lastSuccessAt: '2026-12-14T11:55:00.000Z', eventCount: 12, failureCount: 0, lastError: null, ...patch });

describe('eventCountText', () => {
  it('uses plain words for none, one and many', () => {
    expect(eventCountText(0)).toBe('No events');
    expect(eventCountText(1)).toBe('1 event');
    expect(eventCountText(12)).toBe('12 events');
  });
});

describe('timeAgo', () => {
  it('says how long ago in the largest whole unit', () => {
    expect(timeAgo('2026-12-14T11:59:30Z', NOW)).toBe('just now');
    expect(timeAgo('2026-12-14T11:59:00Z', NOW)).toBe('1 minute ago');
    expect(timeAgo('2026-12-14T11:45:00Z', NOW)).toBe('15 minutes ago');
    expect(timeAgo('2026-12-14T10:00:00Z', NOW)).toBe('2 hours ago');
    expect(timeAgo('2026-12-13T12:00:00Z', NOW)).toBe('1 day ago');
    expect(timeAgo('2026-12-09T12:00:00Z', NOW)).toBe('5 days ago');
  });

  it('shows a time it cannot read as it is, and a time in the future as just now', () => {
    expect(timeAgo('not a date', NOW)).toBe('not a date');
    expect(timeAgo('2026-12-14T12:05:00Z', NOW)).toBe('just now');
  });
});

describe('formatWhen', () => {
  it('writes day, month, year and 24-hour time in the zone asked for', () => {
    expect(formatWhen('2026-12-14T12:00:00Z', 'Europe/London')).toBe('14 Dec 2026, 12:00');
    expect(formatWhen('2026-07-14T12:00:00Z', 'Europe/London')).toBe('14 Jul 2026, 13:00');
  });

  it('returns what it cannot read unchanged', () => {
    expect(formatWhen('soon')).toBe('soon');
  });
});

describe('lastPullText', () => {
  it('says how long ago and when', () => {
    expect(lastPullText('2026-12-14T11:55:00.000Z', NOW, 'Europe/London')).toBe('5 minutes ago (14 Dec 2026, 11:55)');
  });

  it('says so when there has been no pull', () => {
    expect(lastPullText(null, NOW)).toBe('Not yet: the calendar has never been pulled.');
  });
});

describe('pullDoneText', () => {
  it('gives the count in words', () => {
    expect(pullDoneText(12)).toBe('Done. The calendar is up to date: 12 events.');
    expect(pullDoneText(1)).toBe('Done. The calendar is up to date: 1 event.');
    expect(pullDoneText(0)).toBe('Done. The calendar is up to date: no events.');
  });
});

describe('lastErrorText', () => {
  it('is null when the last pull worked', () => {
    expect(lastErrorText(status(), NOW)).toBeNull();
  });

  it('gives the reason and when, and says the site keeps the last good events', () => {
    const lines = lastErrorText(status({ failureCount: 1, lastError: { message: 'Google Calendar answered 404 (notFound).', at: '2026-12-14T11:50:00.000Z' } }), NOW, 'Europe/London');
    expect(lines).toEqual([
      'The last pull failed 10 minutes ago (14 Dec 2026, 11:50): Google Calendar answered 404 (notFound).',
      'The site keeps showing the events from the last good pull.',
    ]);
  });

  it('adds the run of failures, and says when there has never been a good pull', () => {
    const lines = lastErrorText(status({ lastSuccessAt: null, eventCount: 0, failureCount: 3, lastError: { message: 'No key.', at: '2026-12-14T11:50:00.000Z' } }), NOW, 'Europe/London');
    expect(lines).toEqual([
      'The last pull failed 10 minutes ago (14 Dec 2026, 11:50): No key.',
      '3 pulls have failed in a row.',
      'The site has no events to show yet.',
    ]);
  });
});

describe('readFailure', () => {
  it('says a pull is already running, in plain words, for a 409', () => {
    expect(readFailure(409, { error: { message: 'A pull is already running. Wait for it to finish, then run it again if you need to.' } }, 'x')).toEqual({
      status: 409,
      message: 'A pull is already running, try again in a moment.',
    });
  });

  it('says there is no access for a 403', () => {
    expect(readFailure(403, null, 'x').message).toMatch(/don't have access/);
  });

  it("gives the server's reason for any other failure, and the fallback when there is none", () => {
    expect(readFailure(500, { success: false, error: { code: 'PULL_FAILED', message: 'Google Calendar answered 404 (notFound).' } }, 'The pull failed')).toEqual({
      status: 500,
      message: 'Google Calendar answered 404 (notFound).',
    });
    expect(readFailure(500, null, 'The pull failed').message).toBe('The pull failed');
    expect(readFailure(502, { error: { message: '' } }, 'The pull failed').message).toBe('The pull failed');
  });
});
