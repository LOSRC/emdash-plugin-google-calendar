import { beforeAll, describe, expect, it } from 'vitest';
import tokenOk from './fixtures/token-ok.json';
import eventsSinglePage from './fixtures/events-single-page.json';
import error403 from './fixtures/error-403.json';
import error403RateLimit from './fixtures/error-403-rate-limit.json';
import eventsPage1 from './fixtures/events-multi-page-1.json';
import eventsPage2 from './fixtures/events-multi-page-2.json';
import eventsPage3 from './fixtures/events-multi-page-3.json';
import error404 from './fixtures/error-404.json';
import error429 from './fixtures/error-429.json';
import { createGoogleCalendarClient, GoogleCalendarError } from './google-client';
import { generateTestServiceAccountKey } from './testing';

const NOW = new Date('2026-12-14T12:00:00Z');
const WINDOW = { timeMin: '2026-12-14T12:00:00.000Z', timeMax: '2027-02-12T12:00:00.000Z', timeZone: 'Europe/London' };

interface Recorded {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** Replays recorded answers in order and records each request. */
function stubFetch(answers: { status?: number; json: unknown }[]) {
  const requests: Recorded[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    const answer = answers[requests.length - 1];
    if (!answer) throw new Error('unexpected request');
    return new Response(JSON.stringify(answer.json), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}

let privateKey: string;
beforeAll(async () => {
  privateKey = (await generateTestServiceAccountKey()).privateKey;
});

function client(fetch: typeof globalThis.fetch) {
  return createGoogleCalendarClient({
    calendarId: 'abc123@group.calendar.google.com',
    email: 'calendar-reader@test-project.iam.gserviceaccount.com',
    privateKey,
    fetch,
    now: () => NOW,
  });
}

describe('the Google Calendar client, against recorded responses', () => {
  it('signs in, then lists single events in the window and returns them', async () => {
    const { fetch, requests } = stubFetch([{ json: tokenOk }, { json: eventsSinglePage }]);

    const events = await client(fetch).listEvents(WINDOW);

    expect(events).toEqual(eventsSinglePage.items);
    expect(requests).toHaveLength(2);

    const [token, list] = requests as [Recorded, Recorded];
    expect(token.method).toBe('POST');
    expect(token.url.href).toBe('https://oauth2.googleapis.com/token');
    expect(token.headers['content-type']).toBe('application/x-www-form-urlencoded');
    const form = new URLSearchParams(token.body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(form.get('assertion')?.split('.')).toHaveLength(3);

    expect(list.method).toBe('GET');
    expect(list.url.origin + list.url.pathname).toBe('https://www.googleapis.com/calendar/v3/calendars/abc123%40group.calendar.google.com/events');
    expect(list.headers.authorization).toBe('Bearer REDACTED');
    expect(Object.fromEntries(list.url.searchParams)).toEqual({
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '250',
      timeMin: '2026-12-14T12:00:00.000Z',
      timeMax: '2027-02-12T12:00:00.000Z',
      timeZone: 'Europe/London',
    });
  });

  it('follows nextPageToken to the last page, repeating every other parameter, and returns every event', async () => {
    const { fetch, requests } = stubFetch([{ json: tokenOk }, { json: eventsPage1 }, { json: eventsPage2 }, { json: eventsPage3 }]);

    const events = await client(fetch).listEvents(WINDOW);

    expect(events).toEqual([...eventsPage1.items, ...eventsPage2.items, ...eventsPage3.items]);
    expect(events).toHaveLength(13);
    expect(requests.map((request) => request.url.host)).toEqual(['oauth2.googleapis.com', 'www.googleapis.com', 'www.googleapis.com', 'www.googleapis.com']);
    const [, first, second, third] = requests as [Recorded, Recorded, Recorded, Recorded];
    expect(first.url.searchParams.has('pageToken')).toBe(false);
    expect(second.url.searchParams.get('pageToken')).toBe(eventsPage1.nextPageToken);
    expect(third.url.searchParams.get('pageToken')).toBe(eventsPage2.nextPageToken);
    const withoutToken = (url: URL) => Object.fromEntries([...url.searchParams].filter(([key]) => key !== 'pageToken'));
    expect(withoutToken(second.url)).toEqual(withoutToken(first.url));
    expect(withoutToken(third.url)).toEqual(withoutToken(first.url));
    expect(second.headers.authorization).toBe(first.headers.authorization);
    expect(third.headers.authorization).toBe(first.headers.authorization);
  });

  it('fails the whole listing when a later page fails, rather than returning part of it', async () => {
    const { fetch } = stubFetch([{ json: tokenOk }, { json: eventsPage1 }, { status: 429, json: { error: { code: 429, message: 'Rate Limit Exceeded', errors: [{ reason: 'rateLimitExceeded' }] } } }]);

    const error = await client(fetch).listEvents(WINDOW).catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 429, reason: 'rateLimitExceeded' });
  });

  it('stops with an error when Google keeps handing back the same page token', async () => {
    const { fetch } = stubFetch([{ json: tokenOk }, { json: eventsPage1 }, { json: eventsPage1 }]);

    const error = await client(fetch).listEvents(WINDOW).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GoogleCalendarError);
    expect((error as Error).message).toMatch(/page token/i);
  });

  it('reports a calendar Google cannot find as an error carrying the status and reason', async () => {
    const { fetch } = stubFetch([{ json: tokenOk }, { status: 404, json: error404 }]);

    const error = await client(fetch).listEvents(WINDOW).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GoogleCalendarError);
    expect(error).toMatchObject({ status: 404, reason: 'notFound' });
  });

  it.each([
    [403, error403, 'forbidden'],
    [403, error403RateLimit, 'rateLimitExceeded'],
    [429, error429, 'rateLimitExceeded'],
  ])('reports a recorded %i as an error carrying the status and reason', async (status, body, reason) => {
    const { fetch } = stubFetch([{ json: tokenOk }, { status, json: body }]);

    const error = await client(fetch).listEvents(WINDOW).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GoogleCalendarError);
    expect(error).toMatchObject({ status, reason });
  });

  it('reports an answer that is not JSON as an error, not as an empty calendar', async () => {
    let calls = 0;
    const fetch = (async () => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify(tokenOk), { status: 200 })
        : new Response('<html>Bad gateway</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }) as typeof globalThis.fetch;

    const error = await client(fetch).listEvents(WINDOW).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GoogleCalendarError);
  });
});

describe('a request Google never answers', () => {
  /** A fetch that never settles, as a hung connection does; it ignores the abort signal, so the client cannot lean on it. */
  const hung = (() => new Promise<Response>(() => undefined)) as typeof globalThis.fetch;

  it('fails the sign-in with a timeout error instead of waiting for ever', async () => {
    const hungClient = createGoogleCalendarClient({
      calendarId: 'abc123@group.calendar.google.com',
      email: 'calendar-reader@test-project.iam.gserviceaccount.com',
      privateKey,
      fetch: hung,
      now: () => NOW,
      requestTimeoutMs: 25,
    });

    const error = await hungClient.listEvents(WINDOW).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GoogleCalendarError);
    expect((error as Error).message).toMatch(/sign-in did not answer within/i);
    expect(error).toMatchObject({ reason: 'timeout' });
  });

  it('fails an events page with a timeout error, and passes the request an abort signal', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let calls = 0;
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      calls += 1;
      if (calls === 1) return new Response(JSON.stringify(tokenOk), { status: 200 });
      return new Promise<Response>(() => undefined);
    }) as typeof globalThis.fetch;
    const c = createGoogleCalendarClient({
      calendarId: 'abc123@group.calendar.google.com',
      email: 'calendar-reader@test-project.iam.gserviceaccount.com',
      privateKey,
      fetch,
      now: () => NOW,
      requestTimeoutMs: 25,
    });

    const error = await c.listEvents(WINDOW).catch((e: unknown) => e);

    expect(error).toMatchObject({ reason: 'timeout' });
    expect((error as Error).message).toMatch(/Google Calendar did not answer within/i);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
    expect(signals[1]?.aborted).toBe(true);
  });
});

describe('what counts as an events list', () => {
  const answer = (body: unknown) => client(stubFetch([{ json: tokenOk }, { json: body }]).fetch).listEvents(WINDOW).catch((e: unknown) => e);

  it('rejects a 200 with neither a calendar#events kind nor an items array', async () => {
    const error = await answer({});

    expect(error).toBeInstanceOf(GoogleCalendarError);
    expect((error as Error).message).toMatch(/not an events list/i);
  });

  it('rejects a body that has other fields but no kind and no items', async () => {
    expect(await answer({ summary: 'A calendar', nextSyncToken: 'x' })).toBeInstanceOf(GoogleCalendarError);
  });

  it('accepts a calendar#events body with no items as an empty calendar', async () => {
    expect(await answer({ kind: 'calendar#events' })).toEqual([]);
  });

  it('accepts an items array without a kind', async () => {
    expect(await answer({ items: [] })).toEqual([]);
  });

  it('rejects items that is not an array, even with the right kind', async () => {
    expect(await answer({ kind: 'calendar#events', items: 'nope' })).toBeInstanceOf(GoogleCalendarError);
  });
});
