import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PluginRouteError } from 'emdash';
import tokenOk from './core/fixtures/token-ok.json';
import eventsSinglePage from './core/fixtures/events-single-page.json';
import {
  createFakeCalendarClient,
  createMemoryContext,
  generateTestServiceAccountKey,
  type MemoryContext,
} from './core/testing';
import type { RawEvent } from './core/types';
import { buildPluginDefinition, PLUGIN_ID, PLUGIN_VERSION, type GoogleCalendarPluginHooks, type GoogleCalendarPluginOptions } from './plugin';

const NOW = new Date('2026-12-14T12:00:00Z');
const ENV = {
  GOOGLE_CALENDAR_ID: 'abc123@group.calendar.google.com',
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'calendar-reader@test-project.iam.gserviceaccount.com',
  GOOGLE_CALENDAR_TIME_ZONE: 'Europe/London',
  GOOGLE_CALENDAR_DAYS_AHEAD: '30',
};

const timed = (summary: string | undefined, start: string, end: string, extra: Partial<RawEvent> = {}): RawEvent => ({
  ...(summary === undefined ? {} : { summary }),
  start: { dateTime: start },
  end: { dateTime: end },
  ...extra,
});

/** A plugin wired to a fake calendar, an in-memory context and a fixed clock. */
function setup(
  env: Record<string, unknown> = ENV,
  options: GoogleCalendarPluginOptions = {},
  hooks: GoogleCalendarPluginHooks = {},
) {
  const calendar = createFakeCalendarClient();
  const memory = createMemoryContext();
  const purges: string[][] = [];
  const cache = { result: undefined as unknown, failure: null as Error | null };
  const purge = async (tags: string[]) => {
    purges.push(tags);
    if (cache.failure) throw cache.failure;
    return cache.result;
  };
  const definition = buildPluginDefinition(options, { client: calendar, readEnv: async () => env, now: () => NOW, purge, ...hooks });
  const cron = () => definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);
  const pullNow = () => definition.routes['pull-now'].handler({ ...memory.ctx, input: undefined });
  return { calendar, memory, definition, cron, pullNow, purges, cache };
}

describe('a cron run', () => {
  it('replaces the stored copy with every event the calendar returns, unfiltered', async () => {
    const { calendar, memory, cron } = setup();
    calendar.setEvents([
      timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z', { location: 'Yogahome, N16 0AA', description: 'Bring a mat' }),
      timed(undefined, '2026-12-16T10:00:00Z', '2026-12-16T11:00:00Z'),
      timed('Cancelled?', '2026-12-17T10:00:00Z', '2026-12-17T11:00:00Z'),
      { summary: 'Winter retreat', start: { date: '2026-12-25' }, end: { date: '2026-12-26' } },
    ]);

    await cron();

    expect(memory.state()).toEqual({
      events: [
        { title: 'Beginners', start: '2026-12-15T18:30:00Z', end: '2026-12-15T20:00:00Z', allDay: false, location: 'Yogahome, N16 0AA', description: 'Bring a mat' },
        { title: '', start: '2026-12-16T10:00:00Z', end: '2026-12-16T11:00:00Z', allDay: false, location: '', description: '' },
        { title: 'Cancelled?', start: '2026-12-17T10:00:00Z', end: '2026-12-17T11:00:00Z', allDay: false, location: '', description: '' },
        { title: 'Winter retreat', start: '2026-12-25', end: '2026-12-26', allDay: true, location: '', description: '' },
      ],
      lastSuccessAt: NOW.toISOString(),
      timeZone: 'Europe/London',
      failureCount: 0,
      lastError: null,
    });
  });

  it('replaces the previous copy rather than adding to it', async () => {
    const { calendar, memory, cron } = setup();
    calendar.setEvents([timed('Old', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);
    await cron();
    calendar.setEvents([timed('New', '2026-12-16T18:30:00Z', '2026-12-16T20:00:00Z')]);
    await cron();

    expect(memory.state()?.events.map((event) => event.title)).toEqual(['New']);
  });

  it('asks for the window from now to the configured days ahead, in the configured time zone', async () => {
    const { calendar, cron } = setup();
    await cron();

    expect(calendar.calls).toEqual([
      { timeMin: '2026-12-14T12:00:00.000Z', timeMax: '2027-01-13T12:00:00.000Z', timeZone: 'Europe/London' },
    ]);
  });

  it('reads the settings from the Worker variables the options name', async () => {
    const { calendar, memory, cron } = setup(
      { CAL_TZ: 'America/New_York', CAL_DAYS: 7 },
      { timeZoneEnv: 'CAL_TZ', daysAheadEnv: 'CAL_DAYS' },
    );
    await cron();

    expect(calendar.calls).toEqual([
      { timeMin: '2026-12-14T12:00:00.000Z', timeMax: '2026-12-21T12:00:00.000Z', timeZone: 'America/New_York' },
    ]);
    expect(memory.state()?.timeZone).toBe('America/New_York');
  });

  it('keeps the last good copy and records no success when Google fails', async () => {
    const { calendar, memory, cron } = setup();
    calendar.setEvents([timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);
    await cron();
    const before = structuredClone(memory.state());

    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await expect(cron()).resolves.toBeUndefined();

    // The copy and its time stay; what a failure adds is covered in failures.test.ts.
    expect(memory.state()).toMatchObject({ events: before?.events, lastSuccessAt: before?.lastSuccessAt });
  });

  it('is a reported failure, not a throw, when a required variable is missing', async () => {
    const { calendar, memory, cron } = setup({ GOOGLE_CALENDAR_ID: 'x' });

    await expect(cron()).resolves.toBeUndefined();

    expect(calendar.calls).toEqual([]);
    expect(memory.state()).toBeNull();
    expect(memory.logged.join('\n')).toContain('GOOGLE_CALENDAR_TIME_ZONE');
  });

  it('ignores a cron task that is not its own', async () => {
    const { calendar, definition, memory } = setup();
    await definition.hooks.cron.handler({ name: 'something-else', scheduledAt: NOW.toISOString() }, memory.ctx);
    expect(calendar.calls).toEqual([]);
  });

  it('exits without pulling when another run holds the lock', async () => {
    const { calendar, memory, cron } = setup();
    await memory.ctx.kv.compareAndSet('pull:lock', null, { at: NOW.toISOString() });

    await cron();

    expect(calendar.calls).toEqual([]);
  });
});

describe('a run with the real client', () => {
  it('signs in with the key from the Worker secret and stores what Google answers', async () => {
    const { privateKey } = await generateTestServiceAccountKey();
    const memory = createMemoryContext({
      http: async (url) => ({ json: url.startsWith('https://oauth2.googleapis.com/') ? tokenOk : eventsSinglePage }),
    });
    const definition = buildPluginDefinition({}, { readEnv: async () => ({ ...ENV, GOOGLE_SERVICE_ACCOUNT_KEY: privateKey }), now: () => NOW });

    await definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);

    expect(memory.requests.map((request) => new URL(request.url).host)).toEqual(['oauth2.googleapis.com', 'www.googleapis.com']);
    expect(memory.state()?.events.map((event) => event.title)).toEqual(['Beginners', 'Winter retreat', '']);
  });

  it('is a reported failure when the private key is not set', async () => {
    const memory = createMemoryContext();
    const definition = buildPluginDefinition({}, { readEnv: async () => ENV, now: () => NOW });

    await definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);

    expect(memory.state()).toBeNull();
    expect(memory.logged.join('\n')).toContain('GOOGLE_SERVICE_ACCOUNT_KEY');
  });
});

describe('the cache purge', () => {
  const beginners = timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z');

  it('purges the plugin\'s own tag when a pull changes the stored events', async () => {
    const { calendar, cron, purges } = setup();
    calendar.setEvents([beginners]);
    await cron();
    expect(purges).toEqual([['google-calendar-events']]);
  });

  it('does not purge when a pull finds the same events and none is pending', async () => {
    const { calendar, cron, purges } = setup();
    calendar.setEvents([beginners]);
    await cron();
    purges.length = 0;

    await cron();

    expect(purges).toEqual([]);
  });

  it('does not purge when the first pull finds an empty calendar', async () => {
    const { cron, purges } = setup();
    await cron();
    expect(purges).toEqual([]);
  });

  it('purges when an event has finished and dropped out of the pull', async () => {
    let now = NOW;
    const { calendar, cron, purges } = setup(ENV, {}, { now: () => now });
    calendar.setEvents([beginners, timed('Later', '2026-12-18T18:30:00Z', '2026-12-18T20:00:00Z')]);
    await cron();
    purges.length = 0;

    now = new Date('2026-12-15T20:30:00Z');
    await cron();

    expect(purges).toEqual([['google-calendar-events']]);
  });

  it('purges when an event is added, removed or edited', async () => {
    const { calendar, cron, purges } = setup();
    calendar.setEvents([beginners]);
    await cron();
    for (const events of [
      [beginners, timed('Added', '2026-12-16T18:30:00Z', '2026-12-16T20:00:00Z')],
      [timed('Added', '2026-12-16T18:30:00Z', '2026-12-16T20:00:00Z')],
      [timed('Renamed', '2026-12-16T18:30:00Z', '2026-12-16T20:00:00Z')],
    ]) {
      purges.length = 0;
      calendar.setEvents(events);
      await cron();
      expect(purges).toEqual([['google-calendar-events']]);
    }
  });

  it('retries a pending purge on the next run until it succeeds, without changing the stored copy or counting a Google failure', async () => {
    const { calendar, memory, cron, purges, cache } = setup();
    calendar.setEvents([beginners]);
    cache.failure = new Error('cache is down');
    await cron();
    expect(purges).toHaveLength(1);
    const stored = structuredClone(memory.state());

    await cron();
    expect(purges).toHaveLength(2);

    cache.failure = null;
    await cron();
    expect(purges).toHaveLength(3);

    await cron();
    expect(purges).toHaveLength(3);
    expect(memory.state()).toEqual(stored);
  });
});

describe('the midnight purge', () => {
  const beginners = timed('Beginners', '2026-12-28T18:30:00Z', '2026-12-28T20:00:00Z');

  /** A plugin whose clock the test moves. */
  function clocked(start: string, env: Record<string, unknown> = ENV) {
    let now = new Date(start);
    const run = setup(env, {}, { now: () => now });
    return { ...run, at: (iso: string) => void (now = new Date(iso)) };
  }

  it('purges once after midnight in the configured zone, though nothing changed', async () => {
    const { calendar, cron, purges, at } = clocked('2026-12-14T12:00:00Z');
    calendar.setEvents([beginners]);
    await cron();
    purges.length = 0;

    at('2026-12-14T23:45:00Z');
    await cron();
    expect(purges).toEqual([]);

    at('2026-12-15T00:05:00Z');
    await cron();
    expect(purges).toEqual([['google-calendar-events']]);

    at('2026-12-15T00:20:00Z');
    await cron();
    at('2026-12-15T18:00:00Z');
    await cron();
    expect(purges).toHaveLength(1);

    at('2026-12-16T00:05:00Z');
    await cron();
    expect(purges).toHaveLength(2);
  });

  it('follows daylight saving: London midnight in summer is 23:00 UTC', async () => {
    const { calendar, cron, purges, at } = clocked('2026-06-14T12:00:00Z');
    calendar.setEvents([timed('Beginners', '2026-06-20T18:30:00Z', '2026-06-20T20:00:00Z')]);
    await cron();
    purges.length = 0;

    at('2026-06-14T22:55:00Z');
    await cron();
    expect(purges).toEqual([]);

    at('2026-06-14T23:05:00Z');
    await cron();
    expect(purges).toHaveLength(1);
  });

  it('takes the zone from the configuration, not London', async () => {
    const { calendar, cron, purges, at } = clocked('2026-12-14T12:00:00Z', { ...ENV, GOOGLE_CALENDAR_TIME_ZONE: 'America/New_York' });
    calendar.setEvents([beginners]);
    await cron();
    purges.length = 0;

    at('2026-12-15T00:05:00Z');
    await cron();
    expect(purges).toEqual([]);

    at('2026-12-15T05:05:00Z');
    await cron();
    expect(purges).toHaveLength(1);
  });

  it('runs while Google is failing, and leaves the stored copy and its success time alone', async () => {
    const { calendar, memory, cron, purges, at } = clocked('2026-12-14T12:00:00Z');
    calendar.setEvents([beginners]);
    await cron();
    purges.length = 0;
    const stored = structuredClone(memory.state());

    at('2026-12-15T00:05:00Z');
    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await cron();

    expect(purges).toEqual([['google-calendar-events']]);
    // The purge leaves the copy and its success time alone; only the failure bookkeeping moves.
    expect(memory.state()).toEqual({
      ...stored,
      failureCount: 1,
      lastError: { at: '2026-12-15T00:05:00.000Z', message: 'Google Calendar answered 500.' },
    });
  });

  it('makes one purge when the copy also changed in the same run, and one after several missed days', async () => {
    const { calendar, cron, purges, at } = clocked('2026-12-14T12:00:00Z');
    calendar.setEvents([beginners]);
    await cron();
    purges.length = 0;

    at('2026-12-15T00:05:00Z');
    calendar.setEvents([]);
    await cron();
    expect(purges).toHaveLength(1);

    purges.length = 0;
    at('2026-12-19T09:00:00Z');
    await cron();
    expect(purges).toHaveLength(1);
  });

  it('retries a failed midnight purge on the following runs', async () => {
    const { calendar, cron, purges, cache, at } = clocked('2026-12-14T12:00:00Z');
    calendar.setEvents([beginners]);
    await cron();
    purges.length = 0;

    at('2026-12-15T00:05:00Z');
    cache.failure = new Error('cache is down');
    await cron();
    at('2026-12-15T00:20:00Z');
    await cron();
    expect(purges).toHaveLength(2);

    cache.failure = null;
    at('2026-12-15T00:35:00Z');
    await cron();
    at('2026-12-15T00:50:00Z');
    await cron();
    expect(purges).toHaveLength(3);
  });

  it('does not purge on the very first run when nothing is cached yet', async () => {
    const { cron, purges } = clocked('2026-12-14T00:05:00Z');
    await cron();
    expect(purges).toEqual([]);
  });
});

describe('a failed purge', () => {
  const beginners = timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z');

  it('counts a resolved { success: false } as a failure, as it counts a throw', async () => {
    const { calendar, cron, purges, cache } = setup();
    calendar.setEvents([beginners]);
    cache.result = { success: false, errors: [{ code: 1, message: 'rate limited' }] };
    await cron();
    await cron();
    expect(purges).toHaveLength(2);

    cache.result = { success: true };
    await cron();
    await cron();
    expect(purges).toHaveLength(3);
  });

  it('is logged, and the pull still succeeds and answers "pull now" normally', async () => {
    const { calendar, memory, pullNow, cache } = setup();
    calendar.setEvents([beginners]);
    cache.failure = new Error('cache is down');

    await expect(pullNow()).resolves.toEqual({ eventCount: 1, lastSuccessAt: NOW.toISOString() });

    expect(memory.logged.join('\n')).toContain('cache is down');
  });

  it('is retried by "pull now" too', async () => {
    const { calendar, pullNow, purges, cache } = setup();
    calendar.setEvents([beginners]);
    cache.failure = new Error('cache is down');
    await pullNow();
    cache.failure = null;
    await pullNow();
    await pullNow();
    expect(purges).toHaveLength(2);
  });

  it('is retried while Google is failing, and the retry does not touch the stored copy', async () => {
    const { calendar, memory, cron, purges, cache } = setup();
    calendar.setEvents([beginners]);
    cache.failure = new Error('cache is down');
    await cron();
    const stored = structuredClone(memory.state());
    cache.failure = null;

    calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await cron();

    expect(purges).toHaveLength(2);
    // The purge leaves the copy and its success time alone; only the failure bookkeeping moves.
    expect(memory.state()).toEqual({
      ...stored,
      failureCount: 1,
      lastError: { at: '2026-12-14T12:00:00.000Z', message: 'Google Calendar answered 500.' },
    });
  });
});

describe('the "pull now" route', () => {
  it('is private, POST-only and for admins', () => {
    const { definition } = setup();
    const route = definition.routes['pull-now'] as { public?: boolean; methods: string[]; permission: string };
    expect(route.public).not.toBe(true);
    expect(route.methods).toEqual(['POST']);
    expect(route.permission).toBe('plugins:manage');
  });

  it('runs the same pull and answers with a summary', async () => {
    const { calendar, memory, pullNow } = setup();
    calendar.setEvents([timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);

    const summary = await pullNow();

    expect(summary).toEqual({ eventCount: 1, lastSuccessAt: NOW.toISOString() });
    expect(memory.state()?.events).toHaveLength(1);
  });

  it('answers a failed pull with a route error that keeps the reason', async () => {
    const { calendar, pullNow } = setup();
    calendar.failNextWith(new Error('Google Calendar answered 404 (notFound).'));

    const error = await pullNow().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PluginRouteError);
    expect((error as PluginRouteError).message).toContain('404');
    expect((error as PluginRouteError).status).toBe(500);
  });

  it('answers a conflict while another run holds the lock', async () => {
    const { memory, pullNow } = setup();
    await memory.ctx.kv.compareAndSet('pull:lock', null, { at: NOW.toISOString() });

    const error = await pullNow().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PluginRouteError);
    expect((error as PluginRouteError).status).toBe(409);
  });
});

describe('activation', () => {
  const activate = (definition: ReturnType<typeof setup>['definition'], memory: MemoryContext) =>
    definition.hooks['plugin:activate'].handler({}, memory.ctx);

  it('registers the pull task every 15 minutes by default', async () => {
    const { definition, memory } = setup();
    await activate(definition, memory);
    expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/15 * * * *' }]);
  });

  it('registers the interval the Worker variable gives', async () => {
    const { definition, memory } = setup({ ...ENV, GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES: '30' });
    await activate(definition, memory);
    expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/30 * * * *' }]);
  });

  it('falls back to 15 minutes for an interval it cannot use', async () => {
    for (const bad of ['0', 'abc', '1000', '-5']) {
      const { definition, memory } = setup({ ...ENV, GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES: bad });
      await activate(definition, memory);
      expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/15 * * * *' }]);
    }
  });

  it('never throws: not with no cron, no environment, or a schedule that rejects', async () => {
    const withoutCron = setup();
    delete (withoutCron.memory.ctx as { cron?: unknown }).cron;
    await expect(activate(withoutCron.definition, withoutCron.memory)).resolves.toBeUndefined();

    const withoutEnv = setup(ENV, {}, { readEnv: async () => { throw new Error('no cloudflare:workers'); } });
    await expect(activate(withoutEnv.definition, withoutEnv.memory)).resolves.toBeUndefined();
    expect(withoutEnv.memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/15 * * * *' }]);

    const rejecting = setup();
    rejecting.memory.failScheduling(new Error('database is locked'));
    await expect(activate(rejecting.definition, rejecting.memory)).resolves.toBeUndefined();
    expect(rejecting.memory.logged.join('\n')).toContain('database is locked');
  });
});

describe('the cron registration check', () => {
  const INTERVAL = 'GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES';

  it('restores a registration that was lost, on a cron run', async () => {
    const { memory, cron } = setup();
    expect(memory.cronTasks).toEqual([]);

    await cron();

    expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/15 * * * *' }]);
  });

  it('restores it on "pull now" too', async () => {
    const { memory, pullNow } = setup();
    await pullNow();
    expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/15 * * * *' }]);
  });

  it('re-registers when the configured interval no longer matches the registered one', async () => {
    const env: Record<string, unknown> = { ...ENV };
    const { memory, cron, pullNow } = setup(env);
    await memory.ctx.cron.schedule('pull', { schedule: '*/15 * * * *' });

    env[INTERVAL] = '30';
    await cron();
    expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/30 * * * *' }]);

    env[INTERVAL] = '10';
    await pullNow();
    expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/10 * * * *' }]);
  });

  it('leaves a matching registration alone', async () => {
    const { memory, cron } = setup();
    await memory.ctx.cron.schedule('pull', { schedule: '*/15 * * * *' });
    memory.scheduleCalls.length = 0;

    await cron();

    expect(memory.scheduleCalls).toEqual([]);
  });

  it('checks it even when Google is failing or the settings are missing', async () => {
    const failing = setup();
    failing.calendar.failNextWith(new Error('Google Calendar answered 500.'));
    await failing.cron();
    expect(failing.memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/15 * * * *' }]);

    const unset = setup({});
    await unset.cron();
    expect(unset.memory.cronTasks).toEqual([{ name: 'pull', schedule: '*/15 * * * *' }]);
  });

  it('does not fail the pull when it cannot register, only logs', async () => {
    const { calendar, memory, cron, pullNow } = setup();
    calendar.setEvents([timed('Beginners', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);
    memory.failScheduling(new Error('database is locked'));

    await expect(pullNow()).resolves.toEqual({ eventCount: 1, lastSuccessAt: NOW.toISOString() });
    expect(memory.logged.join('\n')).toContain('database is locked');

    delete (memory.ctx as { cron?: unknown }).cron;
    await expect(cron()).resolves.toBeUndefined();
  });
});

describe('the plugin definition', () => {
  it('declares the id, version, capabilities, hosts and storage', () => {
    const { definition } = setup();
    expect(definition.id).toBe(PLUGIN_ID);
    expect(PLUGIN_ID).toBe('google-calendar');
    expect(definition.version).toBe(PLUGIN_VERSION);
    expect(definition.capabilities).toEqual(['network:request', 'email:send']);
    expect(definition.allowedHosts).toEqual(['oauth2.googleapis.com', 'www.googleapis.com']);
    expect(Object.keys(definition.storage)).toEqual(['calendar']);
  });

  it('has the version package.json has', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(PLUGIN_VERSION).toBe(pkg.version);
  });
});
