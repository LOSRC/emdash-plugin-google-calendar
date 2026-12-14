import { afterEach, describe, expect, it, vi } from 'vitest';
import { alertOnFailure, EMAIL_TIMEOUT_MS } from './alert';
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

describe('the failure alert text', () => {
  const send = async (site: { name: string; url: string } | undefined, calendarId: string | undefined) => {
    const memory = createMemoryContext({ email: true });
    await alertOnFailure({ ctx: { ...memory.ctx, site }, state: stateWith(3), previousCount: 2, threshold: 3, to: 'rob@example.com', toVariable: 'MAIL_TO', calendarId });
    return memory.sent[0]!;
  };

  it('names the site and the calendar in the subject and the body', async () => {
    const mail = await send({ name: 'Sirius Yoga', url: 'https://sirius.example.com' }, 'cal123@group.calendar.google.com');

    expect(mail.subject).toBe('Google Calendar is failing on Sirius Yoga: cal123@group.calendar.google.com (3 failed pulls)');
    expect(mail.text).toContain('Sirius Yoga (https://sirius.example.com)');
    expect(mail.text).toContain('cal123@group.calendar.google.com');
  });

  it('names the host when the site has no name', async () => {
    const mail = await send({ name: '', url: 'https://sirius.example.com/some/path' }, 'cal');

    expect(mail.subject).toContain('sirius.example.com');
    expect(mail.subject).not.toContain('/some/path');
  });

  it('says so when the host gives no site, and when no calendar is set', async () => {
    const mail = await send(undefined, undefined);

    expect(mail.subject).toContain('this site');
    expect(mail.text).toMatch(/calendar.*not set/i);
  });
});

describe('an email provider that never answers', () => {
  afterEach(() => vi.useRealTimers());

  it('is given up on, logged, and does not hold the run', async () => {
    vi.useFakeTimers();
    const logged: string[] = [];
    const ctx = {
      email: { send: () => new Promise<void>(() => undefined) },
      log: { info: () => undefined, warn: () => undefined, error: (message: string) => void logged.push(message) },
    };

    const done = alertOnFailure({ ctx, state: stateWith(3), previousCount: 2, threshold: 3, to: 'rob@example.com', toVariable: 'MAIL_TO' });
    await vi.advanceTimersByTimeAsync(EMAIL_TIMEOUT_MS);
    await done;

    expect(logged.join('\n')).toMatch(/could not send/i);
  });
});
