/**
 * Test support, exported as `@losrc/emdash-plugin-google-calendar/core/testing`: a throwaway service
 * account key, an in-memory calendar client that can fail, and an in-memory plugin context. None of it
 * touches Google or the network.
 */
import type { PluginContextLike } from './context';
import { collectPages } from './paging';
import type { CalendarClient, CalendarState, EventWindow, RawEvent } from './types';

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export interface TestServiceAccountKey {
  /** The private key as Google issues it: a PKCS8 PEM. */
  privateKey: string;
  /** The matching public key, for checking a signature. */
  publicKey: CryptoKey;
}

/**
 * A fresh RSA-2048 key pair for signing tests. Generated on each call, never committed: a private key
 * in a public repository trips secret scanning even when it is a throwaway.
 */
export async function generateTestServiceAccountKey(): Promise<TestServiceAccountKey> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const lines = base64(pkcs8).match(/.{1,64}/g) ?? [];
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
  return { privateKey, publicKey: pair.publicKey };
}

// ---------------------------------------------------------------------------------------------
// The in-memory calendar client
// ---------------------------------------------------------------------------------------------

export interface FakeCalendarClient extends CalendarClient {
  /** Replace what the calendar holds. */
  setEvents(events: RawEvent[]): void;
  /** Add one event. */
  seed(event: RawEvent): void;
  /**
   * Arm a `listEvents` call to reject with `error`. One-shot. `afterPages` lets that many pages
   * through first, so a later page can fail (default 0: the first call fails).
   */
  failNextWith(error: Error, afterPages?: number): void;
  /** Every window asked for, one for each `listEvents` call, in order. */
  readonly calls: readonly EventWindow[];
  /** How many pages have been served, across all calls. */
  readonly pagesServed: number;
}

export interface FakeCalendarOptions {
  /** Events in each page. Default: all in one page. Like Google, the result then arrives as pages joined by `nextPageToken`. */
  pageSize?: number;
}

/** The instant an event ends, for the window test: Google applies `timeMin` to an event's end. */
function endsAfter(event: RawEvent, timeMin: string): boolean {
  const end = event.end?.dateTime ?? event.end?.date;
  if (!end) return true;
  return Date.parse(end) > Date.parse(timeMin);
}

function startsBefore(event: RawEvent, timeMax: string): boolean {
  const start = event.start?.dateTime ?? event.start?.date;
  if (!start) return true;
  return Date.parse(start) < Date.parse(timeMax);
}

/**
 * An in-memory calendar standing in for Google. Like Google it answers only events that end after
 * `timeMin` and start before `timeMax`, in the order they were given.
 */
export function createFakeCalendarClient(initial: RawEvent[] = [], options: FakeCalendarOptions = {}): FakeCalendarClient {
  let events = [...initial];
  let failure: { error: Error; afterPages: number } | null = null;
  let pagesServed = 0;
  const calls: EventWindow[] = [];
  const pageSize = options.pageSize !== undefined && options.pageSize >= 1 ? Math.floor(options.pageSize) : Infinity;

  /** One page, as Google serves it: the token is opaque and carries where the next page starts. */
  async function page(window: EventWindow, pageToken: string | undefined) {
    if (failure) {
      if (failure.afterPages > 0) failure.afterPages--;
      else {
        const { error } = failure;
        failure = null;
        throw error;
      }
    }
    const offset = pageToken === undefined ? 0 : Number(pageToken.replace(/^fake-page-/, ''));
    if (!Number.isInteger(offset) || offset < 0) throw new Error(`The fake calendar was given a page token it did not issue: ${pageToken}.`);
    const matching = events.filter((event) => endsAfter(event, window.timeMin) && startsBefore(event, window.timeMax));
    pagesServed++;
    const items = matching.slice(offset, offset + pageSize);
    return { items, nextPageToken: offset + pageSize < matching.length ? `fake-page-${offset + pageSize}` : undefined };
  }

  return {
    calls,
    get pagesServed() {
      return pagesServed;
    },
    setEvents(next) {
      events = [...next];
    },
    seed(event) {
      events.push(event);
    },
    failNextWith(error, afterPages = 0) {
      failure = { error, afterPages };
    },
    async listEvents(window) {
      calls.push(window);
      return collectPages((pageToken) => page(window, pageToken), (message) => new Error(message));
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The in-memory plugin context
// ---------------------------------------------------------------------------------------------

export interface SentEmail {
  to: string;
  subject: string;
  text: string;
}

export interface MemoryContextOptions {
  /** What `ctx.site` holds. Default: a site called "Test Site" at https://test.example.com. */
  site?: { name: string; url: string };
  /** Gives the context an email provider that records what is sent. Without it `ctx.email` is undefined, as on a site with no provider. */
  email?: boolean;
  /** Answers every `ctx.http.fetch`. Without it the context has no `http`, as a plugin without `network:request`. */
  http?: (url: string, init?: RequestInit) => Promise<{ status?: number; json: unknown }>;
}

export interface MemoryContext {
  ctx: PluginContextLike & {
    cron: {
      schedule(name: string, options: { schedule: string }): Promise<void>;
      list(): Promise<{ name: string; schedule: string }[]>;
    };
  };
  /** The stored state, or null before the first successful pull. */
  state(): CalendarState | null;
  /** Everything logged, one string each. */
  readonly logged: string[];
  /** The cron tasks registered, by name. */
  readonly cronTasks: { name: string; schedule: string }[];
  /** Every request made through `ctx.http.fetch`. */
  readonly requests: { url: string; init: RequestInit | undefined }[];
  /** Every `ctx.cron.schedule` call made, in order, including ones that replaced a task. */
  readonly scheduleCalls: { name: string; schedule: string }[];
  /** Make the next `ctx.cron.schedule` reject. */
  failScheduling(error: Error): void;
  /** Every email sent through `ctx.email`, in order. */
  readonly sent: SentEmail[];
  /** Make the next `ctx.email.send` reject. */
  failSending(error: Error): void;
}

/** A plugin context held in memory: storage, kv with revisions (as the host's), cron, log and optionally http. */
export function createMemoryContext(options: MemoryContextOptions = {}): MemoryContext {
  const docs = new Map<string, unknown>();
  const kv = new Map<string, unknown>();
  const revisions = new Map<string, number>();
  const logged: string[] = [];
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const tasks = new Map<string, string>();
  const scheduleCalls: { name: string; schedule: string }[] = [];
  let schedulingFailure: Error | null = null;
  let sendingFailure: Error | null = null;
  const sent: SentEmail[] = [];

  const record = (level: string) => (message: string, data?: unknown) => {
    logged.push(`${level}: ${message}${data === undefined ? '' : ` ${data instanceof Error ? data.message : JSON.stringify(data)}`}`);
  };

  const ctx: MemoryContext['ctx'] = {
    storage: {
      calendar: {
        async get(id) {
          return structuredClone(docs.get(id) ?? null);
        },
        async put(id, data) {
          docs.set(id, structuredClone(data));
        },
      },
    },
    kv: {
      async getVersioned<T>(key: string) {
        return kv.has(key) ? { value: kv.get(key) as T, revision: String(revisions.get(key) ?? 0) } : null;
      },
      // Like the host's: applies only when the stored revision is the one expected (null: only when absent).
      async compareAndSet(key, expected, value) {
        const current = kv.has(key) ? String(revisions.get(key) ?? 0) : null;
        if (current !== expected) return { applied: false as const };
        kv.set(key, value);
        revisions.set(key, (revisions.get(key) ?? 0) + 1);
        return { applied: true as const, revision: String(revisions.get(key)) };
      },
      async compareAndDelete(key, expected) {
        if (!kv.has(key) || String(revisions.get(key) ?? 0) !== expected) return { applied: false };
        kv.delete(key);
        return { applied: true };
      },
    },
    cron: {
      async schedule(name, { schedule }) {
        if (schedulingFailure) {
          const error = schedulingFailure;
          schedulingFailure = null;
          throw error;
        }
        scheduleCalls.push({ name, schedule });
        tasks.set(name, schedule);
      },
      async list() {
        return [...tasks].map(([name, schedule]) => ({ name, schedule }));
      },
    },
    site: options.site ?? { name: 'Test Site', url: 'https://test.example.com' },
    log: { info: record('info'), warn: record('warn'), error: record('error') },
  };
  if (options.email) {
    ctx.email = {
      async send(message) {
        if (sendingFailure) {
          const error = sendingFailure;
          sendingFailure = null;
          throw error;
        }
        sent.push({ ...message });
      },
    };
  }
  if (options.http) {
    const answer = options.http;
    ctx.http = {
      async fetch(url, init) {
        requests.push({ url, init });
        const { status = 200, json } = await answer(url, init);
        return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
      },
    };
  }

  return {
    ctx,
    state: () => structuredClone((docs.get('state') as CalendarState | undefined) ?? null),
    logged,
    get cronTasks() {
      return [...tasks].map(([name, schedule]) => ({ name, schedule }));
    },
    requests,
    scheduleCalls,
    failScheduling(error) {
      schedulingFailure = error;
    },
    sent,
    failSending(error) {
      sendingFailure = error;
    },
  };
}
