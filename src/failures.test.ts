import { beforeAll, describe, expect, it } from 'vitest';
import tokenOk from './core/fixtures/token-ok.json';
import eventsSinglePage from './core/fixtures/events-single-page.json';
import error403 from './core/fixtures/error-403.json';
import error403RateLimit from './core/fixtures/error-403-rate-limit.json';
import error404 from './core/fixtures/error-404.json';
import error429 from './core/fixtures/error-429.json';
import { createFakeCalendarClient, createMemoryContext, generateTestServiceAccountKey, type MemoryContextOptions } from './core/testing';
import type { RawEvent } from './core/types';
import { buildPluginDefinition, type GoogleCalendarPluginHooks, type GoogleCalendarPluginOptions } from './plugin';

const NOW = new Date('2026-12-14T12:00:00Z');
const ENV = {
  GOOGLE_CALENDAR_ID: 'abc123@group.calendar.google.com',
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'calendar-reader@test-project.iam.gserviceaccount.com',
  GOOGLE_CALENDAR_TIME_ZONE: 'Europe/London',
};

const timed = (summary: string, start: string, end: string): RawEvent => ({ summary, start: { dateTime: start }, end: { dateTime: end } });

/** A plugin wired to a fake calendar, an in-memory context and a fixed clock. */
function setup(
  env: Record<string, unknown> = ENV,
  options: GoogleCalendarPluginOptions = {},
  hooks: GoogleCalendarPluginHooks = {},
  memoryOptions: MemoryContextOptions = {},
) {
  const calendar = createFakeCalendarClient();
  const memory = createMemoryContext(memoryOptions);
  const definition = buildPluginDefinition(options, { client: calendar, readEnv: async () => env, now: () => NOW, ...hooks });
  const cron = () => definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);
  return { calendar, memory, definition, cron };
}

describe('a failed pull', () => {
  it('keeps the last good copy and its time, and counts the failure with its reason', async () => {
    const { calendar, memory, cron } = setup();
    calendar.setEvents([timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);
    await cron();
    const good = memory.state()!;

    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await cron();

    const after = memory.state()!;
    expect(after.events).toEqual(good.events);
    expect(after.lastSuccessAt).toBe(good.lastSuccessAt);
    expect(after.failureCount).toBe(1);
    expect(after.lastError).toEqual({ message: 'Google Calendar answered 500.', at: NOW.toISOString() });
  });

  it('counts failures in a row, and a success resets the count and replaces the copy', async () => {
    const { calendar, memory, cron } = setup();
    calendar.setEvents([timed('Old', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);
    await cron();

    for (const count of [1, 2, 3]) {
      calendar.failNextWith(new Error('Google Calendar answered 503.'));
      await cron();
      expect(memory.state()?.failureCount).toBe(count);
    }

    calendar.setEvents([timed('New', '2026-12-16T18:30:00Z', '2026-12-16T20:00:00Z')]);
    await cron();

    expect(memory.state()).toMatchObject({ failureCount: 0, lastError: null });
    expect(memory.state()?.events.map((event) => event.title)).toEqual(['New']);
  });

  it('is counted even before there is a good copy, and leaves no copy and no last success', async () => {
    const { calendar, memory, cron } = setup();
    calendar.failNextWith(new Error('Google Calendar answered 404 (notFound).'));
    await cron();

    expect(memory.state()).toMatchObject({ events: [], lastSuccessAt: null, failureCount: 1 });
  });
});

const ALERTING_ENV = { ...ENV, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '3', GOOGLE_CALENDAR_ALERT_EMAIL: 'rob@example.com' };

describe('the failure alert', () => {
  /** Fail the next `times` pulls, one after another. */
  async function fail(times: number, calendar: ReturnType<typeof setup>['calendar'], cron: () => Promise<void>, reason = 'Google Calendar answered 404 (notFound).') {
    for (let i = 0; i < times; i++) {
      calendar.failNextWith(new Error(reason));
      await cron();
    }
  }

  it('sends nothing before the threshold, then one email to the configured address when the count reaches it', async () => {
    const { calendar, memory, cron } = setup(ALERTING_ENV, {}, {}, { email: true });

    await fail(2, calendar, cron);
    expect(memory.sent).toEqual([]);

    await fail(1, calendar, cron, 'Google Calendar answered 403 (rateLimitExceeded).');
    expect(memory.sent).toHaveLength(1);
    const [mail] = memory.sent;
    expect(mail?.to).toBe('rob@example.com');
    expect(mail?.subject).toMatch(/calendar/i);
    expect(mail?.text).toContain('3');
    expect(mail?.text).toContain('403 (rateLimitExceeded)');
  });

  it('sends no more for the rest of the outage', async () => {
    const { calendar, memory, cron } = setup(ALERTING_ENV, {}, {}, { email: true });

    await fail(6, calendar, cron);

    expect(memory.sent).toHaveLength(1);
  });

  it('alerts again for a later outage, once a success has reset the count', async () => {
    const { calendar, memory, cron } = setup(ALERTING_ENV, {}, {}, { email: true });

    await fail(3, calendar, cron);
    await cron();
    await fail(2, calendar, cron);
    expect(memory.sent).toHaveLength(1);
    await fail(1, calendar, cron);

    expect(memory.sent).toHaveLength(2);
  });

  it('reads the threshold and the address from the variables the options name', async () => {
    const env = { ...ENV, FAILS: 1, MAIL_TO: 'paul@example.com' };
    const { calendar, memory, cron } = setup(env, { failureThresholdEnv: 'FAILS', alertEmailEnv: 'MAIL_TO' }, {}, { email: true });

    await fail(1, calendar, cron);

    expect(memory.sent.map((mail) => mail.to)).toEqual(['paul@example.com']);
  });

  it('alerts after 3 failures when no threshold is set, and for an unusable one', async () => {
    for (const threshold of [undefined, '0', 'abc', '-2']) {
      const env = { ...ENV, GOOGLE_CALENDAR_ALERT_EMAIL: 'rob@example.com', ...(threshold === undefined ? {} : { GOOGLE_CALENDAR_FAILURE_THRESHOLD: threshold }) };
      const { calendar, memory, cron } = setup(env, {}, {}, { email: true });
      await fail(2, calendar, cron);
      expect(memory.sent).toEqual([]);
      await fail(1, calendar, cron);
      expect(memory.sent).toHaveLength(1);
    }
  });

  it('is skipped without an error when the site has no email provider, and the count still rises', async () => {
    const { calendar, memory, cron } = setup(ALERTING_ENV);
    expect(memory.ctx.email).toBeUndefined();

    await expect(fail(4, calendar, cron)).resolves.toBeUndefined();

    expect(memory.state()?.failureCount).toBe(4);
    expect(memory.logged.join('\n')).toMatch(/no email provider/i);
  });

  it('is skipped quietly when no alert address is set', async () => {
    const { calendar, memory, cron } = setup({ ...ENV, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1' }, {}, {}, { email: true });

    await expect(fail(1, calendar, cron)).resolves.toBeUndefined();

    expect(memory.sent).toEqual([]);
    expect(memory.state()?.failureCount).toBe(1);
    expect(memory.logged.join('\n')).toContain('GOOGLE_CALENDAR_ALERT_EMAIL');
  });

  it('logs a send that fails, leaves the count alone and does not try again in the same outage', async () => {
    const { calendar, memory, cron } = setup(ALERTING_ENV, {}, {}, { email: true });
    memory.failSending(new Error('provider is down'));

    await expect(fail(3, calendar, cron)).resolves.toBeUndefined();

    expect(memory.state()?.failureCount).toBe(3);
    expect(memory.logged.join('\n')).toContain('provider is down');
    await fail(2, calendar, cron);
    expect(memory.sent).toEqual([]);
  });
});

describe('failures from Google, through the real client', () => {
  let privateKey: string;
  beforeAll(async () => {
    privateKey = (await generateTestServiceAccountKey()).privateKey;
  });

  type Answer = { status?: number; json: unknown } | Error;

  /** A plugin with the real client over a context whose `http` answers from `answer`, and a good copy already stored. */
  async function withGoodCopy(env: Record<string, unknown> = { ...ALERTING_ENV, GOOGLE_SERVICE_ACCOUNT_KEY: privateKey }) {
    let answer: (url: string) => Answer = (url) => ({ json: url.startsWith('https://oauth2.googleapis.com/') ? tokenOk : eventsSinglePage });
    const memory = createMemoryContext({
      email: true,
      http: async (url) => {
        const next = answer(url);
        if (next instanceof Error) throw next;
        return next;
      },
    });
    const definition = buildPluginDefinition({}, { readEnv: async () => env, now: () => NOW });
    const cron = () => definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);
    await cron();
    const good = memory.state()!;
    expect(good.events.length).toBeGreaterThan(0);
    return { memory, cron, good, answerWith: (next: (url: string) => Answer) => (answer = next) };
  }

  const events = (response: Answer) => (url: string): Answer => (url.startsWith('https://oauth2.googleapis.com/') ? { json: tokenOk } : response);

  it.each([
    ['403 forbidden', { status: 403, json: error403 }, '403 (forbidden)'],
    ['403 rateLimitExceeded', { status: 403, json: error403RateLimit }, '403 (rateLimitExceeded)'],
    ['404 notFound', { status: 404, json: error404 }, '404 (notFound)'],
    ['429 rateLimitExceeded', { status: 429, json: error429 }, '429 (rateLimitExceeded)'],
    ['a 200 that is not an events list', { status: 200, json: '<html>' }, 'not an events list'],
  ] as [string, Answer, string][])('%s is a failure: the copy is kept and the reason recorded', async (_name, response, reason) => {
    const { memory, cron, good, answerWith } = await withGoodCopy();
    answerWith(events(response));

    await expect(cron()).resolves.toBeUndefined();

    const after = memory.state()!;
    expect(after.events).toEqual(good.events);
    expect(after.lastSuccessAt).toBe(good.lastSuccessAt);
    expect(after.failureCount).toBe(1);
    expect(after.lastError?.message).toContain(reason);
  });

  it('a network error is a failure: the copy is kept', async () => {
    const { memory, cron, good, answerWith } = await withGoodCopy();
    answerWith(() => new TypeError('fetch failed'));

    await cron();

    expect(memory.state()).toMatchObject({ events: good.events, failureCount: 1, lastError: { message: 'fetch failed' } });
  });

  it('a failed sign-in at Google is a failure', async () => {
    const { memory, cron, good, answerWith } = await withGoodCopy();
    answerWith(() => ({ status: 400, json: { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' } }));

    await cron();

    expect(memory.state()).toMatchObject({ events: good.events, failureCount: 1 });
    expect(memory.state()?.lastError?.message).toContain('invalid_grant');
  });

  it('a private key that is not a key is a failure, and neither the state, the log nor the alert carries any of it', async () => {
    const garbage = 'not-a-real-key-SECRETMARKER';
    const good = await withGoodCopy();
    const badKey = buildPluginDefinition({}, {
      readEnv: async () => ({ ...ALERTING_ENV, GOOGLE_SERVICE_ACCOUNT_KEY: garbage, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1' }),
      now: () => NOW,
    });

    await badKey.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, good.memory.ctx);

    expect(good.memory.state()).toMatchObject({ events: good.good.events, failureCount: 1 });
    expect(good.memory.state()?.lastError?.message).toMatch(/private key/i);
    expect(JSON.stringify([good.memory.state(), good.memory.sent, good.memory.logged])).not.toContain('SECRETMARKER');
    expect(good.memory.sent).toHaveLength(1);
  });
});

describe('a failed pull on its configuration', () => {
  const NO_ZONE = { GOOGLE_CALENDAR_ID: 'x', GOOGLE_CALENDAR_FAILURE_THRESHOLD: '2', GOOGLE_CALENDAR_ALERT_EMAIL: 'rob@example.com' };

  it('counts like any failure, naming the missing variable, and keeps the last good copy', async () => {
    const good = setup();
    good.calendar.setEvents([timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);
    await good.cron();
    const before = good.memory.state()!;
    const broken = buildPluginDefinition({}, { client: good.calendar, readEnv: async () => NO_ZONE, now: () => NOW });

    await broken.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, good.memory.ctx);

    const after = good.memory.state()!;
    expect(after.events).toEqual(before.events);
    expect(after.lastSuccessAt).toBe(before.lastSuccessAt);
    expect(after.failureCount).toBe(1);
    expect(after.lastError?.message).toContain('GOOGLE_CALENDAR_TIME_ZONE');
  });

  it('is counted before there is any copy, and alerts at the threshold, once', async () => {
    const { memory, cron } = setup(NO_ZONE, {}, {}, { email: true });

    await cron();
    expect(memory.state()).toMatchObject({ events: [], lastSuccessAt: null, failureCount: 1 });
    expect(memory.sent).toEqual([]);
    await cron();
    await cron();

    expect(memory.state()?.failureCount).toBe(3);
    expect(memory.sent).toHaveLength(1);
    expect(memory.sent[0]?.to).toBe('rob@example.com');
    expect(memory.sent[0]?.text).toContain('GOOGLE_CALENDAR_TIME_ZONE');
  });

  it('reads the threshold and the address from the variables the options name', async () => {
    const env = { GOOGLE_CALENDAR_ID: 'x', FAILS: 1, MAIL_TO: 'paul@example.com' };
    const { memory, cron } = setup(env, { failureThresholdEnv: 'FAILS', alertEmailEnv: 'MAIL_TO' }, {}, { email: true });

    await cron();

    expect(memory.sent.map((mail) => mail.to)).toEqual(['paul@example.com']);
  });

  it('is counted and alerted when the time zone is not one', async () => {
    const { memory, cron } = setup({ ...NO_ZONE, GOOGLE_CALENDAR_TIME_ZONE: 'Mars/Olympus', GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1' }, {}, {}, { email: true });

    await cron();

    expect(memory.state()?.failureCount).toBe(1);
    expect(memory.sent).toHaveLength(1);
  });

  it('is counted and alerted when the plugin has no network access', async () => {
    const { privateKey } = await generateTestServiceAccountKey();
    const memory = createMemoryContext({ email: true });
    const definition = buildPluginDefinition({}, {
      readEnv: async () => ({ ...ALERTING_ENV, GOOGLE_SERVICE_ACCOUNT_KEY: privateKey, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1' }),
      now: () => NOW,
    });
    expect(memory.ctx.http).toBeUndefined();

    await definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);

    expect(memory.state()?.failureCount).toBe(1);
    expect(memory.state()?.lastError?.message).toContain('network:request');
    expect(memory.sent).toHaveLength(1);
  });

  it('is counted by "pull now" too, and the route still answers with the reason', async () => {
    const { memory, definition } = setup(NO_ZONE);

    await expect(definition.routes['pull-now'].handler({ ...memory.ctx, input: undefined })).rejects.toThrow('GOOGLE_CALENDAR_TIME_ZONE');

    expect(memory.state()?.failureCount).toBe(1);
  });
});

describe('a failed pull on its configuration still refreshes the cache', () => {
  const beginners = timed('Beginners', '2026-12-20T18:30:00Z', '2026-12-20T20:00:00Z');
  /** The environment a configuration failure leaves: everything but the private key, so the real client cannot start. */
  const NO_KEY = { ...ENV, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '9' };

  /**
   * One site with a clock the test moves. `healthy()` is a run with a fake client and a good
   * environment (it seeds the stored copy, its zone and the last-purged date); `broken(env)` is a
   * run with the real client and the environment given, which fails before it can ask Google.
   */
  function site(start: string) {
    let now = new Date(start);
    const memory = createMemoryContext();
    const purges: string[][] = [];
    let purgeFailure: Error | null = null;
    const purge = async (tags: string[]) => {
      purges.push(tags);
      if (purgeFailure) throw purgeFailure;
    };
    const run = (hooks: GoogleCalendarPluginHooks) =>
      buildPluginDefinition({}, { now: () => now, purge, ...hooks }).hooks.cron.handler({ name: 'pull' }, memory.ctx);
    return {
      memory,
      purges,
      healthy: (events: RawEvent[] = [beginners]) => run({ client: createFakeCalendarClient(events), readEnv: async () => ENV }),
      broken: (env: Record<string, unknown>) => run({ readEnv: async () => env }),
      at: (iso: string) => void (now = new Date(iso)),
      failPurge: (error: Error | null) => void (purgeFailure = error),
    };
  }

  it('runs the midnight purge when the time zone is readable, though a required variable is missing', async () => {
    const s = site('2026-12-14T12:00:00Z');
    await s.healthy();
    s.purges.length = 0;
    s.at('2026-12-15T00:05:00Z');

    await s.broken(NO_KEY);

    expect(s.memory.state()?.lastError?.message).toContain('GOOGLE_SERVICE_ACCOUNT_KEY');
    expect(s.memory.state()?.failureCount).toBe(1);
    expect(s.purges).toEqual([['google-calendar-events']]);
  });

  it('does not purge before midnight, as on any other run', async () => {
    const s = site('2026-12-14T12:00:00Z');
    await s.healthy();
    s.purges.length = 0;
    s.at('2026-12-14T23:30:00Z');

    await s.broken(NO_KEY);

    expect(s.purges).toEqual([]);
  });

  it('falls back to the stored copy\'s time zone when the time zone variable is missing', async () => {
    const s = site('2026-12-14T12:00:00Z');
    await s.healthy();
    s.purges.length = 0;
    s.at('2026-12-15T00:05:00Z');

    await s.broken({});

    expect(s.memory.state()?.failureCount).toBe(1);
    expect(s.purges).toHaveLength(1);
  });

  it('falls back to the stored zone when the variable is not a time zone', async () => {
    const s = site('2026-12-14T12:00:00Z');
    await s.healthy();
    s.purges.length = 0;
    s.at('2026-12-15T00:05:00Z');

    await s.broken({ ...NO_KEY, GOOGLE_CALENDAR_TIME_ZONE: 'Mars/Olympus' });

    expect(s.purges).toHaveLength(1);
  });

  it('prefers the zone in the environment to the stored one', async () => {
    const s = site('2026-12-14T12:00:00Z');
    await s.healthy();
    s.purges.length = 0;
    // 13:30 UTC on the 14th is already the 15th in Sydney, still the 14th in London.
    s.at('2026-12-14T13:30:00Z');

    await s.broken({ ...NO_KEY, GOOGLE_CALENDAR_TIME_ZONE: 'Australia/Sydney' });

    expect(s.purges).toHaveLength(1);
  });

  it('retries a pending purge while the configuration is broken', async () => {
    const s = site('2026-12-14T12:00:00Z');
    await s.healthy();
    s.purges.length = 0;
    s.failPurge(new Error('cache is down'));
    await s.healthy([timed('Intermediate', '2026-12-21T18:30:00Z', '2026-12-21T20:00:00Z')]);
    expect(s.purges).toHaveLength(1);
    s.failPurge(null);

    await s.broken(NO_KEY);

    expect(s.memory.state()?.failureCount).toBe(1);
    expect(s.purges).toHaveLength(2);
  });

  it('does nothing, and does not throw, when no time zone can be read at all', async () => {
    const s = site('2026-12-14T12:00:00Z');

    await expect(s.broken({})).resolves.toBeUndefined();

    expect(s.memory.state()?.failureCount).toBe(1);
    expect(s.purges).toEqual([]);
  });

  it('is refreshed for a pull that cannot start for want of network access, too', async () => {
    const { privateKey } = await generateTestServiceAccountKey();
    const s = site('2026-12-14T12:00:00Z');
    await s.healthy();
    s.purges.length = 0;
    s.at('2026-12-15T00:05:00Z');

    // The memory context has no `http`, as a plugin without network:request.
    await s.broken({ ...ENV, GOOGLE_SERVICE_ACCOUNT_KEY: privateKey });

    expect(s.memory.state()?.lastError?.message).toContain('network:request');
    expect(s.purges).toHaveLength(1);
  });
});

describe('the failure alert names the site and the calendar', () => {
  it('has both in the subject and the body', async () => {
    const { calendar, memory, cron } = setup({ ...ALERTING_ENV, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1' }, {}, {}, { email: true, site: { name: 'Paul Jackson Yoga', url: 'https://pauljackson.yoga' } });

    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await cron();

    const [mail] = memory.sent;
    expect(mail?.subject).toContain('Paul Jackson Yoga');
    expect(mail?.subject).toContain('abc123@group.calendar.google.com');
    expect(mail?.text).toContain('Paul Jackson Yoga');
    expect(mail?.text).toContain('https://pauljackson.yoga');
    expect(mail?.text).toContain('abc123@group.calendar.google.com');
  });

  it('names the calendar from the variable the options name', async () => {
    const env = { ...ALERTING_ENV, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1', OTHER_CAL: 'other@group.calendar.google.com' };
    const { calendar, memory, cron } = setup(env, { calendarIdEnv: 'OTHER_CAL' }, {}, { email: true });

    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await cron();

    expect(memory.sent[0]?.text).toContain('other@group.calendar.google.com');
  });

  it('says the calendar is not set when no calendar id is configured', async () => {
    const { GOOGLE_CALENDAR_ID: _omitted, ...env } = { ...ALERTING_ENV, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1' };
    const { calendar, memory, cron } = setup(env, {}, {}, { email: true });

    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await cron();

    expect(memory.sent).toHaveLength(1);
    expect(memory.sent[0]?.text).toMatch(/calendar.*not set/i);
  });

  it('falls back to the site address when the site has no name', async () => {
    const { calendar, memory, cron } = setup({ ...ALERTING_ENV, GOOGLE_CALENDAR_FAILURE_THRESHOLD: '1' }, {}, {}, { email: true, site: { name: '', url: 'https://pauljackson.yoga/' } });

    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await cron();

    expect(memory.sent[0]?.subject).toContain('pauljackson.yoga');
  });
});
