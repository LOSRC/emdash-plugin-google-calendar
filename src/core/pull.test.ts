import { describe, expect, it } from 'vitest';
import { createFakeCalendarClient } from './testing';
import { runPull, type StateStore } from './pull';
import type { CalendarState } from './types';

const NOW = new Date('2026-12-14T12:00:00Z');
const GOOD: CalendarState = {
  events: [{ title: 'Beginners', start: '2026-12-15T18:30:00+00:00', end: '2026-12-15T20:00:00+00:00', allDay: false, location: '', description: '' }],
  lastSuccessAt: '2026-12-14T11:45:00.000Z',
  timeZone: 'Europe/London',
  failureCount: 1,
  lastError: { message: 'earlier', at: '2026-12-14T11:30:00.000Z' },
};

/** A store holding one document, whose next `read` rejects when armed. */
function store(initial: CalendarState | null) {
  let held = initial && structuredClone(initial);
  let readFailure: Error | null = null;
  const writes: CalendarState[] = [];
  const stateStore: StateStore = {
    async read() {
      if (readFailure) {
        const error = readFailure;
        readFailure = null;
        throw error;
      }
      return held && structuredClone(held);
    },
    async write(state) {
      writes.push(structuredClone(state));
      held = structuredClone(state);
    },
  };
  return { stateStore, writes, failNextRead: (error: Error) => (readFailure = error), held: () => held };
}

describe('a failed pull whose stored copy cannot be read', () => {
  it('writes nothing, so the earlier copy survives', async () => {
    const { stateStore, writes, failNextRead, held } = store(GOOD);
    const client = createFakeCalendarClient();
    client.failNextWith(new Error('Google Calendar answered 500.'));
    failNextRead(new Error('database is locked'));

    const result = await runPull({ client, store: stateStore, now: NOW, daysAhead: 14, timeZone: 'Europe/London' });

    expect(result.ok).toBe(false);
    expect(writes).toEqual([]);
    expect(held()).toEqual(GOOD);
  });

  it('still reports the failure with its reason', async () => {
    const { stateStore, failNextRead } = store(GOOD);
    const client = createFakeCalendarClient();
    client.failNextWith(new Error('Google Calendar answered 500.'));
    failNextRead(new Error('database is locked'));

    const result = await runPull({ client, store: stateStore, now: NOW, daysAhead: 14, timeZone: 'Europe/London' });

    expect(result).toMatchObject({ ok: false, error: 'Google Calendar answered 500.' });
  });
});
