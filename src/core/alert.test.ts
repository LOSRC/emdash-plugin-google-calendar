import { describe, expect, it } from 'vitest';
import { alertOnFailure } from './alert';
import { createMemoryContext } from './testing';
import type { CalendarState } from './types';

const stateWith = (failureCount: number): CalendarState => ({
  events: [],
  lastSuccessAt: null,
  timeZone: 'Europe/London',
  failureCount,
  lastError: { message: 'Google Calendar answered 500.', at: '2026-12-14T12:00:00.000Z' },
});

async function alert(previousCount: number, count: number, threshold: number) {
  const memory = createMemoryContext({ email: true });
  await alertOnFailure({ ctx: memory.ctx, state: stateWith(count), previousCount, threshold, to: 'rob@example.com', toVariable: 'MAIL_TO' });
  return memory.sent;
}

describe('the failure alert', () => {
  it('goes when the count reaches the threshold from below', async () => {
    expect(await alert(2, 3, 3)).toHaveLength(1);
  });

  it('goes when the count passes the threshold from below, as when the threshold was lowered', async () => {
    expect(await alert(1, 3, 2)).toHaveLength(1);
  });

  it('does not go when the count was already at or past the threshold', async () => {
    expect(await alert(3, 4, 3)).toEqual([]);
    expect(await alert(5, 6, 3)).toEqual([]);
  });

  it('does not go below the threshold', async () => {
    expect(await alert(1, 2, 3)).toEqual([]);
  });
});
