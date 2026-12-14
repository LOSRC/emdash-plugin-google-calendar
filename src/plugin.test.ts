import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PluginRouteError } from 'emdash';
import tokenOk from './core/fixtures/token-ok.json';
import eventsSinglePage from './core/fixtures/events-single-page.json';
import eventsPage1 from './core/fixtures/events-multi-page-1.json';
import eventsPage2 from './core/fixtures/events-multi-page-2.json';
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
  pageSize?: number,
) {
  const calendar = createFakeCalendarClient([], pageSize === undefined ? {} : { pageSize });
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
        { title: 'Beginners', start: '2026-12-15T18:30:00+00:00', end: '2026-12-15T20:00:00+00:00', allDay: false, location: 'Yogahome, N16 0AA', description: 'Bring a mat' },
        { title: '', start: '2026-12-16T10:00:00+00:00', end: '2026-12-16T11:00:00+00:00', allDay: false, location: '', description: '' },
        { title: 'Cancelled?', start: '2026-12-17T10:00:00+00:00', end: '2026-12-17T11:00:00+00:00', allDay: false, location: '', description: '' },
        { title: 'Winter retreat', start: '2026-12-25', end: '2026-12-26', allDay: true, location: '', description: '' },
      ],
      lastSuccessAt: NOW.toISOString(),
      timeZone: 'Europe/London',
      failureCount: 0,
      lastError: null,
    });
  });

  it('stores every event of a result that comes in several pages', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, {}, 2);
    calendar.setEvents(Array.from({ length: 5 }, (_, i) => timed(`Class ${i + 1}`, `2026-12-${15 + i}T18:30:00Z`, `2026-12-${15 + i}T20:00:00Z`)));

    await cron();

    expect(memory.state()?.events.map((event) => event.title)).toEqual(['Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5']);
    expect(calendar.pagesServed).toBe(3);
  });

  it('keeps the last good copy when a later page fails, never a partial one', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, {}, 2);
    calendar.setEvents([timed('Old', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z')]);
    await cron();
    const before = structuredClone(memory.state());

    calendar.setEvents(Array.from({ length: 5 }, (_, i) => timed(`New ${i + 1}`, `2026-12-${15 + i}T18:30:00Z`, `2026-12-${15 + i}T20:00:00Z`)));
    calendar.failNextWith(new Error('Google Calendar answered 500.'), 1);
    await cron();

    expect(memory.state()?.events).toEqual(before?.events);
    expect(memory.state()?.lastSuccessAt).toBe(before?.lastSuccessAt);
    expect(memory.logged.join('\n')).toContain('500');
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

  it('asks for 14 days ahead when the days-ahead variable is unset or unusable', async () => {
    const { GOOGLE_CALENDAR_DAYS_AHEAD: _unused, ...withoutDays } = ENV;
    for (const env of [withoutDays, { ...withoutDays, GOOGLE_CALENDAR_DAYS_AHEAD: 'soon' }, { ...withoutDays, GOOGLE_CALENDAR_DAYS_AHEAD: '0' }]) {
      const { calendar, cron } = setup(env);
      await cron();
      expect(calendar.calls).toEqual([{ timeMin: '2026-12-14T12:00:00.000Z', timeMax: '2026-12-28T12:00:00.000Z', timeZone: 'Europe/London' }]);
    }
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
    expect(memory.state()).toMatchObject({ events: [], lastSuccessAt: null, failureCount: 1 });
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

describe('times and time zones', () => {
  const storedTimes = (memory: MemoryContext) => memory.state()?.events.map((event) => [event.title, event.start, event.end]);

  it('expresses times in the configured zone, correct either side of the UK clock change in autumn', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, { now: () => new Date('2026-10-20T12:00:00Z') });
    // A weekly 18:30 class: 17:30Z while the clocks are on BST, 18:30Z once they are back on GMT.
    calendar.setEvents([
      timed('Before', '2026-10-24T17:30:00Z', '2026-10-24T19:00:00Z'),
      timed('After', '2026-10-26T18:30:00Z', '2026-10-26T20:00:00Z'),
    ]);

    await cron();

    expect(storedTimes(memory)).toEqual([
      ['Before', '2026-10-24T18:30:00+01:00', '2026-10-24T20:00:00+01:00'],
      ['After', '2026-10-26T18:30:00+00:00', '2026-10-26T20:00:00+00:00'],
    ]);
  });

  it('is correct either side of the clock change in spring, including the minutes around it', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, { now: () => new Date('2027-03-20T12:00:00Z') });
    calendar.setEvents([
      timed('Saturday', '2027-03-27T18:30:00Z', '2027-03-27T20:00:00Z'),
      timed('Last minute of GMT', '2027-03-28T00:59:00Z', '2027-03-28T01:00:00Z'),
      timed('Monday', '2027-03-29T17:30:00Z', '2027-03-29T19:00:00Z'),
    ]);

    await cron();

    expect(storedTimes(memory)).toEqual([
      ['Saturday', '2027-03-27T18:30:00+00:00', '2027-03-27T20:00:00+00:00'],
      ['Last minute of GMT', '2027-03-28T00:59:00+00:00', '2027-03-28T02:00:00+01:00'],
      ['Monday', '2027-03-29T18:30:00+01:00', '2027-03-29T20:00:00+01:00'],
    ]);
  });

  it('tells the repeated hour when the clocks go back apart by the instant', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, { now: () => new Date('2026-10-20T12:00:00Z') });
    calendar.setEvents([
      timed('First 01:30', '2026-10-25T00:30:00Z', '2026-10-25T00:45:00Z'),
      timed('Second 01:30', '2026-10-25T01:30:00Z', '2026-10-25T01:45:00Z'),
    ]);

    await cron();

    expect(storedTimes(memory)).toEqual([
      ['First 01:30', '2026-10-25T01:30:00+01:00', '2026-10-25T01:45:00+01:00'],
      ['Second 01:30', '2026-10-25T01:30:00+00:00', '2026-10-25T01:45:00+00:00'],
    ]);
  });

  it('uses whatever zone is configured: nothing is London', async () => {
    const { calendar, memory, cron } = setup({ ...ENV, GOOGLE_CALENDAR_TIME_ZONE: 'America/New_York' }, {}, { now: () => new Date('2027-03-10T12:00:00Z') });
    // New York's clocks go forward on 2027-03-14, two weeks before London's.
    calendar.setEvents([
      timed('Saturday', '2027-03-13T23:30:00Z', '2027-03-14T01:00:00Z'),
      timed('Monday', '2027-03-15T22:30:00Z', '2027-03-16T00:00:00Z'),
    ]);

    await cron();

    expect(storedTimes(memory)).toEqual([
      ['Saturday', '2027-03-13T18:30:00-05:00', '2027-03-13T20:00:00-05:00'],
      ['Monday', '2027-03-15T18:30:00-04:00', '2027-03-15T20:00:00-04:00'],
    ]);
  });

  it('stores each instance of a weekly class apart, with the offset of its own day, either side of the spring clock change', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, { now: () => new Date('2027-03-20T12:00:00Z') });
    // As events.list with singleEvents returns a Monday 18:30 class: an id per instance, the series id,
    // and the start the series gave that instance. 18:30 London is 18:30Z on GMT and 17:30Z on BST.
    const instance = (day: string, startZ: string, endZ: string): RawEvent => ({
      id: `weekly_${day.replaceAll('-', '')}T${startZ.replace(':', '')}00Z`,
      recurringEventId: 'weekly',
      originalStartTime: { dateTime: `${day}T${startZ}:00Z`, timeZone: 'Europe/London' },
      ...timed('Beginners', `${day}T${startZ}:00Z`, `${day}T${endZ}:00Z`),
    });
    calendar.setEvents([
      instance('2027-03-22', '18:30', '20:00'),
      instance('2027-03-29', '17:30', '19:00'),
      instance('2027-04-05', '17:30', '19:00'),
    ]);

    await cron();

    expect(storedTimes(memory)).toEqual([
      ['Beginners', '2027-03-22T18:30:00+00:00', '2027-03-22T20:00:00+00:00'],
      ['Beginners', '2027-03-29T18:30:00+01:00', '2027-03-29T20:00:00+01:00'],
      ['Beginners', '2027-04-05T18:30:00+01:00', '2027-04-05T20:00:00+01:00'],
    ]);
  });

  it('rewrites a time Google gave in another zone into the configured one, naming the same instant', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, { now: () => new Date('2026-07-01T12:00:00Z') });
    calendar.setEvents([timed('Elsewhere', '2026-07-03T13:30:00-04:00', '2026-07-03T15:00:00-04:00')]);

    await cron();

    expect(storedTimes(memory)).toEqual([['Elsewhere', '2026-07-03T18:30:00+01:00', '2026-07-03T20:00:00+01:00']]);
  });
});

describe('all-day and multi-day events', () => {
  const allDay = (summary: string, start: string, end: string): RawEvent => ({ summary, start: { date: start }, end: { date: end } });
  const stored = (memory: MemoryContext) => memory.state()?.events.map((event) => [event.title, event.allDay, event.start, event.end]);

  it('keeps all-day dates as dates, with Google\'s exclusive end, in any zone', async () => {
    for (const timeZone of ['Europe/London', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      const { calendar, memory, cron } = setup({ ...ENV, GOOGLE_CALENDAR_TIME_ZONE: timeZone });
      calendar.setEvents([
        allDay('Workshop day', '2026-12-25', '2026-12-26'),
        allDay('Retreat', '2026-12-28', '2026-12-31'),
      ]);

      await cron();

      expect(stored(memory), timeZone).toEqual([
        ['Workshop day', true, '2026-12-25', '2026-12-26'],
        ['Retreat', true, '2026-12-28', '2026-12-31'],
      ]);
    }
  });

  it('keeps an all-day event across the clock change as the same dates', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, { now: () => new Date('2027-03-20T12:00:00Z') });
    calendar.setEvents([allDay('Weekend away', '2027-03-27', '2027-03-30')]);

    await cron();

    expect(stored(memory)).toEqual([['Weekend away', true, '2027-03-27', '2027-03-30']]);
  });

  it('stores a timed event that runs past midnight as one event, both ends in the configured zone', async () => {
    const { calendar, memory, cron } = setup(ENV, {}, { now: () => new Date('2026-07-01T12:00:00Z') });
    calendar.setEvents([timed('Night vigil', '2026-07-04T21:00:00Z', '2026-07-05T05:00:00Z')]);

    await cron();

    expect(stored(memory)).toEqual([['Night vigil', false, '2026-07-04T22:00:00+01:00', '2026-07-05T06:00:00+01:00']]);
  });

  it('is told an all-day event by its date, not by the lack of a time zone', async () => {
    const { calendar, memory, cron } = setup();
    calendar.setEvents([{ summary: 'Odd', start: { date: '2026-12-20', timeZone: 'Europe/London' }, end: { date: '2026-12-21' } }]);

    await cron();

    expect(stored(memory)).toEqual([['Odd', true, '2026-12-20', '2026-12-21']]);
  });
});

describe('descriptions', () => {
  /** What the plugin stores for an event whose description Google holds as `description`. */
  async function storedDescription(description: string | undefined): Promise<string | undefined> {
    const { calendar, memory, cron } = setup();
    calendar.setEvents([timed('Class', '2026-12-15T18:30:00Z', '2026-12-15T20:00:00Z', description === undefined ? {} : { description })]);
    await cron();
    return memory.state()?.events[0]?.description;
  }

  const cases: [name: string, html: string | undefined, text: string][] = [
    ['tags and entities', '<b>Level 1</b><br>Bring a mat &amp; blocks', 'Level 1\nBring a mat & blocks'],
    ['paragraphs', '<p>First</p><p>Second</p>', 'First\n\nSecond'],
    ['lists', '<ul><li>Mat</li><li>Blocks</li></ul>', 'Mat\nBlocks'],
    ['a link keeps its text', 'Book on <a href="https://x.test/book">the site</a>.', 'Book on the site.'],
    ['escaped markup is text, not markup', '&lt;script&gt;alert(1)&lt;/script&gt;', '<script>alert(1)</script>'],
    ['a decoded entity is decoded once', '&amp;lt;b&amp;gt;', '&lt;b&gt;'],
    ['script and style are dropped with their content', 'Hello<script>alert(1)</script><style>p{}</style> there', 'Hello there'],
    ['a less-than with no closing greater-than is kept as text, not swallowed', 'if a<b then', 'if a<b then'],
    ['a tag that never closes is kept as text to its end, not dropped with what follows', 'Bring a mat <b and a block', 'Bring a mat <b and a block'],
    ['a comment is dropped', 'Hi<!-- hidden -->there', 'Hithere'],
    ['numeric and named entities', 'It&#39;s &quot;fine&quot;&nbsp;&#x2013; ok &bogus; &pound;5', 'It\'s "fine" \u2013 ok &bogus; \u00a35'],
    ['a bare less-than is kept', '2 < 3 and 5 > 4', '2 < 3 and 5 > 4'],
    ['plain text keeps its line breaks', 'Line one\r\nLine two\n\n\n\nLine three', 'Line one\nLine two\n\nLine three'],
    ['runs of spaces collapse and the ends are trimmed', '  Spaced   out \t text  ', 'Spaced out text'],
    ['nothing at all', undefined, ''],
  ];
  it.each(cases)('stores %s as plain text', async (_name, html, text) => {
    expect(await storedDescription(html)).toBe(text);
  });

  it('never leaves a tag in what it stores', async () => {
    const result = await storedDescription('<div onclick="x()"><img src=x onerror=y><a href="javascript:z">Click</a></div>');
    expect(result).toBe('Click');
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

  it('follows every page Google gives and stores them all, in the configured zone', async () => {
    const { privateKey } = await generateTestServiceAccountKey();
    const memory = createMemoryContext({
      http: async (url) => {
        if (url.startsWith('https://oauth2.googleapis.com/')) return { json: tokenOk };
        return { json: new URL(url).searchParams.has('pageToken') ? eventsPage2 : eventsPage1 };
      },
    });
    const definition = buildPluginDefinition({}, { readEnv: async () => ({ ...ENV, GOOGLE_SERVICE_ACCOUNT_KEY: privateKey }), now: () => new Date('2027-03-20T12:00:00Z') });

    await definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);

    expect(memory.state()?.events.map((event) => [event.title, event.start])).toEqual([
      ['Beginners', '2027-03-22T18:30:00+00:00'],
      ['Spring workshop', '2027-03-27'],
      ['Beginners', '2027-03-29T18:30:00+01:00'],
    ]);
  });

  it('is a reported failure when the private key is not set', async () => {
    const memory = createMemoryContext();
    const definition = buildPluginDefinition({}, { readEnv: async () => ENV, now: () => NOW });

    await definition.hooks.cron.handler({ name: 'pull', scheduledAt: NOW.toISOString() }, memory.ctx);

    expect(memory.state()).toMatchObject({ events: [], lastSuccessAt: null, failureCount: 1 });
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

  it.each(['1', '2', '3', '4', '5', '6', '10', '12', '15', '20', '30'])('registers every %s minutes: it divides the hour', async (minutes) => {
    const { definition, memory } = setup({ ...ENV, GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES: minutes });
    await activate(definition, memory);
    expect(memory.cronTasks).toEqual([{ name: 'pull', schedule: `*/${minutes} * * * *` }]);
  });

  it('falls back to 15 minutes for an interval it cannot use', async () => {
    // 7, 25, 45 and 59 do not divide the hour, so an every-N-minutes schedule would run unevenly.
    for (const bad of ['0', 'abc', '1000', '-5', '7', '25', '45', '59', '60']) {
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
