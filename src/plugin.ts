import { PluginRouteError } from 'emdash';
import { alertOnFailure } from './core/alert';
import type { PluginContextLike } from './core/context';
import { createGoogleCalendarClient } from './core/google-client';
import { eventsChanged, refreshCache, type PurgeState } from './core/cache-refresh';
import type { PurgeTags } from './core/purge';
import { recordFailure, runPull } from './core/pull';
import { acquireRunLock } from './core/run-lock';
import { TimeoutError, withTimeout } from './core/timeout';
import { alertEmail, calendarId, failureThreshold, pullIntervalMinutes, readSettings, readTimeZone, resolveName, type SettingNames } from './core/settings';
import { PURGE_ID, STATE_ID, STORAGE_COLLECTION } from './core/storage-keys';
import type { CalendarClient, CalendarState } from './core/types';
import { describeState, type CalendarStatus } from './core/status';
import { purgeWorkerCache, readWorkerEnv } from './emdash/workers';
import { ADMIN_ENTRY, ADMIN_PAGES, PLUGIN_ID } from './constants';

export { PLUGIN_ID };
/** Kept equal to package.json's version (a test checks). */
export const PLUGIN_VERSION = '0.1.0';

/** The cron task's name. */
const PULL_TASK = 'pull';

/**
 * EmDash gives a hook 5 s unless it says otherwise, and abandons a handler that runs past it. A pull
 * (up to 15 s), a purge (5 s) and an alert email (5 s) fit in 30 s, with room to record the failure.
 */
export const CRON_TIMEOUT_MS = 30_000;
/** Activation only reads the environment and registers the task: short, and always settles before this. */
export const ACTIVATE_TIMEOUT_MS = 10_000;
/** Registration gives up before the host does, so activation returns instead of being cut off. */
const REGISTRATION_TIMEOUT_MS = ACTIVATE_TIMEOUT_MS - 2000;

/** Options the site passes in `astro.config`. Serialised into a virtual module: never put a secret here, only variable names. */
export type GoogleCalendarPluginOptions = SettingNames;

/**
 * Parts a site can replace. They are not serialisable, so a site that needs one wraps the plugin in a
 * small local module of its own (see the README).
 */
export interface GoogleCalendarPluginHooks {
  /** The Worker environment. Default: `env` from `cloudflare:workers`. */
  readEnv?: () => Promise<Record<string, unknown>>;
  /** Talks to Google in place of the real client, for tests. With it no calendar, email or key is needed. */
  client?: CalendarClient;
  /** Invalidates cache tags. Default: `cache.purge` from `cloudflare:workers`. Resolving `{ success: false }` counts as a failure, as does rejecting. */
  purge?: PurgeTags;
  /** The clock. Default: the real one. */
  now?: () => Date;
}

type RouteContextLike = PluginContextLike & { input: unknown };

/** One document in the `calendar` collection, read and written whole. */
function documentStore<T>(ctx: PluginContextLike, id: string): { read(): Promise<T | null>; write(value: T): Promise<void> } {
  const collection = ctx.storage[STORAGE_COLLECTION];
  if (!collection) throw new Error(`The ${STORAGE_COLLECTION} storage collection is not available.`);
  return {
    read: async () => (await collection.get(id)) as T | null,
    write: (value) => collection.put(id, value),
  };
}

type PullOutcome =
  | { status: 'ok'; state: CalendarState }
  | { status: 'failed'; error: string }
  | { status: 'busy' };

const BUSY = 'A pull is already running. Wait for it to finish, then run it again if you need to.';

/**
 * Run one pull with whatever the context allows. Never rejects: a refusal or a failure is reported in
 * the outcome and logged, and the stored copy is left as it was. One pull at a time.
 */
async function performPull(ctx: PluginContextLike, hooks: GoogleCalendarPluginHooks, names: SettingNames): Promise<PullOutcome> {
  const fail = (error: string): PullOutcome => {
    ctx.log.error(`Google Calendar pull failed: ${error}`);
    return { status: 'failed', error };
  };

  try {
    const now = (hooks.now ?? (() => new Date()))();
    const env = await (hooks.readEnv ?? readWorkerEnv)();
    // Checked on every run and every "pull now", before anything that can fail, so a lost registration is restored.
    await ensurePullTask(ctx, names, env);

    const lock = await acquireRunLock(ctx.kv, now.getTime());
    if (!lock) {
      ctx.log.info('Google Calendar pull not started: another run holds the lock.');
      return { status: 'busy' };
    }
    try {
      const store = documentStore<CalendarState>(ctx, STATE_ID);
      const before = await store.read();
      const previousCount = before?.failureCount ?? 0;
      // The threshold and the address are read apart from the other settings, so a pull that failed on
      // its settings counts and alerts like any other failure.
      const alert = (state: CalendarState) =>
        alertOnFailure({
          ctx,
          state,
          previousCount,
          threshold: failureThreshold(names, env),
          to: alertEmail(names, env),
          toVariable: resolveName(names, 'alertEmailEnv'),
          calendarId: calendarId(names, env),
        });
      const refresh = (timeZone: string, changed: boolean) =>
        refreshCache({
          now,
          timeZone,
          changed,
          purge: hooks.purge ?? purgeWorkerCache,
          store: documentStore<PurgeState>(ctx, PURGE_ID),
          log: ctx.log,
        });
      const failConfiguration = async (error: string): Promise<PullOutcome> => {
        const state = await recordFailure(store, error, now, before?.timeZone ?? null);
        // The midnight purge and a pending retry do not depend on Google or on the settings that failed,
        // only on knowing the time zone: the configured one when it is a real one, else the stored copy's.
        const timeZone = readTimeZone(names, env) ?? before?.timeZone ?? undefined;
        if (timeZone) await refresh(timeZone, false);
        await alert(state);
        return fail(error);
      };

      const read = readSettings(names, env, !hooks.client);
      if (!read.ok) return await failConfiguration(read.error);
      const { settings } = read;

      let client = hooks.client;
      if (!client) {
        const http = ctx.http;
        if (!http) return await failConfiguration('The plugin has no network access: it needs the network:request capability.');
        client = createGoogleCalendarClient({
          ...settings.credentials!,
          // Every request goes through `ctx.http.fetch`, which only reaches the hosts the plugin declared.
          fetch: ((input: string | URL | Request, init?: RequestInit) => http.fetch(String(input), init)) as typeof fetch,
          now: () => now,
        });
      }

      const result = await runPull({
        client,
        store,
        now,
        daysAhead: settings.daysAhead,
        timeZone: settings.timeZone,
      });
      await refresh(settings.timeZone, result.ok && eventsChanged(before?.events ?? [], result.state.events));
      if (!result.ok) {
        await alert(result.state);
        return fail(result.error);
      }
      ctx.log.info(`Google Calendar pull: ${result.state.events.length} events`);
      return { status: 'ok', state: result.state };
    } finally {
      await lock.release();
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'The pull failed.');
  }
}

/**
 * Make the registered pull task match the configured interval: schedule it when it is missing or its
 * schedule differs (scheduling again replaces it). Logs a failure, never throws, so a registration
 * that cannot be made never fails the pull or, on activation, disables the plugin.
 */
async function ensurePullTask(ctx: PluginContextLike, names: SettingNames, env: Record<string, unknown>): Promise<void> {
  try {
    if (!ctx.cron) {
      ctx.log.warn('Google Calendar could not register its cron task: the host offers no cron.');
      return;
    }
    const schedule = `*/${pullIntervalMinutes(names, env)} * * * *`;
    // A host that cannot list gets the task scheduled every time, which is harmless: it replaces itself.
    const registered = await ctx.cron.list?.().catch(() => null);
    if (registered?.some((task) => task.name === PULL_TASK && task.schedule === schedule)) return;
    await ctx.cron.schedule(PULL_TASK, { schedule });
  } catch (error) {
    ctx.log.error('Google Calendar could not register its cron task', error);
  }
}

/** Register the pull task on activation, with the interval the Worker environment gives (the default when it cannot be read). */
async function registerPullTask(ctx: PluginContextLike, hooks: GoogleCalendarPluginHooks, names: SettingNames): Promise<void> {
  try {
    // Bounded, so a host call that never answers is logged and left, not a handler the host cuts off.
    await withTimeout(
      REGISTRATION_TIMEOUT_MS,
      () => new TimeoutError('The registration of the cron task did not finish in time.', REGISTRATION_TIMEOUT_MS),
      async () => {
        let env: Record<string, unknown> = {};
        try {
          env = await (hooks.readEnv ?? readWorkerEnv)();
        } catch (error) {
          ctx.log.warn('Google Calendar could not read the Worker environment; registering the default interval.', error);
        }
        await ensurePullTask(ctx, names, env);
      },
    );
  } catch (error) {
    ctx.log.error('Google Calendar could not register its cron task', error);
  }
}

/**
 * The plugin definition, as `definePlugin` takes it. The only thing it takes from `emdash` is
 * `PluginRouteError`, so tests run in plain Node; `src/index.ts` passes it to `definePlugin`.
 */
export function buildPluginDefinition(options: GoogleCalendarPluginOptions, hooks: GoogleCalendarPluginHooks = {}) {
  return {
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    // Network access is limited to Google's two hosts by allowedHosts. email:send is for the failure alert.
    capabilities: ['network:request', 'email:send'] as ('network:request' | 'email:send')[],
    allowedHosts: ['oauth2.googleapis.com', 'www.googleapis.com'],
    storage: { [STORAGE_COLLECTION]: { indexes: [] as string[] } },
    admin: {
      entry: ADMIN_ENTRY,
      pages: ADMIN_PAGES.map((page) => ({ ...page })),
    },
    hooks: {
      // Runs once per environment database, and a throw disables the plugin: it must never throw.
      'plugin:activate': {
        timeout: ACTIVATE_TIMEOUT_MS,
        handler: async (_event: unknown, ctx: PluginContextLike): Promise<void> => registerPullTask(ctx, hooks, options),
      },
      cron: {
        timeout: CRON_TIMEOUT_MS,
        handler: async (event: { name: string; scheduledAt?: string }, ctx: PluginContextLike): Promise<void> => {
          if (event.name !== PULL_TASK) return;
          await performPull(ctx, hooks, options);
        },
      },
    },
    routes: {
      // What the admin page shows: when the last pull worked, how many events are stored and the latest
      // failure. Private: `settings:read` is Editor-level in EmDash 1.7.1, so the site's editor sees it.
      status: {
        methods: ['POST' as const],
        permission: 'settings:read' as const,
        handler: async (ctx: RouteContextLike): Promise<CalendarStatus> => describeState(await documentStore<CalendarState>(ctx, STATE_ID).read()),
      },
      // The same pull, on demand: the admin page's Pull now button. Private: `content:publish_any` is
      // Editor-level in EmDash 1.7.1, so the site's editor can press it; a pull only reads the calendar.
      'pull-now': {
        methods: ['POST' as const],
        permission: 'content:publish_any' as const,
        handler: async (ctx: RouteContextLike): Promise<{ eventCount: number; lastSuccessAt: string }> => {
          const outcome = await performPull(ctx, hooks, options);
          if (outcome.status === 'busy') throw PluginRouteError.conflict(BUSY);
          // `PluginRouteError` (not a plain Error) so the host keeps the reason instead of a generic 500.
          if (outcome.status === 'failed') throw new PluginRouteError('PULL_FAILED', outcome.error, 500);
          return { eventCount: outcome.state.events.length, lastSuccessAt: outcome.state.lastSuccessAt! };
        },
      },
    },
  };
}
