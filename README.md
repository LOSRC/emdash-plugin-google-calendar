# @losrc/emdash-plugin-google-calendar

A native [EmDash](https://emdashcms.com) plugin that reads a Google Calendar through a service account, keeps the coming events in plugin storage, and gives the site a reader for them. When Google fails, the last good copy stays.

Status: the pull, the failure alert, cache refresh, paging, time zones and all-day events, plain-text descriptions and the admin page are in.

## What it does

- Signs in as a Google service account itself (RS256 JWT with WebCrypto), exchanges the JWT for an access token, and calls events.list read-only with repeating events expanded (`singleEvents`), from now to a number of days ahead, following every page of results.
- Stores the normalised events (title, start, end, all-day flag, location, description) with the time of the last successful pull. Every event the calendar returns is stored: nothing is filtered. If any page fails, the whole pull fails and the last good copy stays.
- Writes a timed event's start and end as an ISO time in the configured time zone, with that zone's offset at that moment (`2027-03-29T18:30:00+01:00`), so a weekly 18:30 class is 18:30 either side of a clock change. An all-day event keeps its dates (`2026-12-25`) and Google's **exclusive** end: a single day on 25 December ends `2026-12-26`, a three-day event from the 25th ends `2026-12-28`.
- Turns an HTML description into plain text: tags dropped, `<br>`, paragraphs and list items become line breaks, a link `<a href="U">T</a>` becomes `T (U)` (just `U` when T is empty or the same as U), only for http, https and mailto addresses (any other link, `javascript:` or a relative path, keeps its text alone), entities decoded, `<script>` and `<style>` removed with their content. A `<` with no closing `>` stays as text. The result is **plain text, not sanitised markup**: it can still contain `<` and `&` (an escaped `&lt;script&gt;` comes out as the text `<script>`). Render it escaped (Astro's `{description}` does this) and never put it in `set:html`.
- Pulls on the `cron` hook, about every 15 minutes (see "What the site needs" below: the Worker must have a cron trigger), and on demand from an admin page with a "Pull now" button (an admin-only route behind it).
- Exposes `getUpcomingEvents()`, which returns the stored events that have not finished, and the last-success time.

## Cache refresh

The plugin purges its own cache tag, `EVENTS_CACHE_TAG` (`google-calendar-events`, exported from the package and from `/core`), so a cached page that shows the events is never stale. The page that shows them must carry it: `Astro.cache.set({ tags: [EVENTS_CACHE_TAG] })`, or a `Cache-Tag` header.

- **On change.** A pull that changes the stored events purges the tag. A finished event drops out of the next pull, so that counts. A pull that finds the same events purges nothing.
- **At midnight.** The first run after midnight in the configured time zone purges the tag, whether or not Google is answering, so a "today" or a just-finished event never outlives its day.
- **Retry.** A failed purge (a throw, or `cache.purge` resolving `{ success: false }`) sets a purge-pending marker in plugin storage and is logged. Every later run, cron or "pull now", retries it until one succeeds. A failed purge is not a Google failure: the stored copy is untouched.
- **Cron registration.** Every run and every "pull now" checks that the `pull` task is registered at the configured interval, and registers it again when it is missing or the interval differs. A registration that cannot be made is logged and never fails the pull.

Purges use `cache.purge` from `cloudflare:workers`, imported when needed. Under `wrangler dev --local` there is no Workers cache, so the purge fails and is retried: harmless.

## What the site needs

The plugin does nothing until the site's host provides these.

- **A cron trigger on the Worker.** EmDash drives plugin tasks from the Worker's scheduled event, so `wrangler.jsonc` needs a `triggers.crons` entry. Every minute is the usual choice; EmDash then runs each registered task when it is due, so the plugin's own 15-minute (or configured) interval still applies. Without a trigger the plugin registers its task but it never runs.

  ```jsonc
  { "triggers": { "crons": ["* * * * *"] } }
  ```

- **An email provider, for the failure alert.** The alert is sent through EmDash's `email:send`, which needs an email provider plugin or integration configured on the site. Without one the alert is skipped and logged, and the pull carries on.
- **Worker variables and secrets**, in `wrangler.jsonc` `vars` or the dashboard, and as secrets for the key (`wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY`). Use the names below, or the names your options give:

  | variable | kind | required |
  | --- | --- | --- |
  | `GOOGLE_CALENDAR_ID` | variable | yes |
  | `GOOGLE_SERVICE_ACCOUNT_EMAIL` | variable | yes |
  | `GOOGLE_SERVICE_ACCOUNT_KEY` | secret | yes |
  | `GOOGLE_CALENDAR_TIME_ZONE` | variable | yes |
  | `GOOGLE_CALENDAR_ALERT_EMAIL` | variable | for the alert |
  | `GOOGLE_CALENDAR_DAYS_AHEAD`, `GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES`, `GOOGLE_CALENDAR_FAILURE_THRESHOLD` | variable | no (defaults 14, 15, 3) |

## Install

```sh
pnpm add @losrc/emdash-plugin-google-calendar
```

```js
// astro.config.mjs
import { googleCalendarPlugin } from '@losrc/emdash-plugin-google-calendar';

emdash({ plugins: [googleCalendarPlugin()] });
```

It is a native plugin: list it in `plugins`, never in `sandboxed`.

## Configuration

The options name the Worker variables the plugin reads at run time; they hold no values. Values differ per environment through the variables, not the config. Every option is optional: the default variable name applies.

| option | default variable | holds |
| --- | --- | --- |
| `calendarIdEnv` | `GOOGLE_CALENDAR_ID` | the calendar to read |
| `serviceAccountEmailEnv` | `GOOGLE_SERVICE_ACCOUNT_EMAIL` | the service account's email |
| `privateKeyEnv` | `GOOGLE_SERVICE_ACCOUNT_KEY` | the service account's private key, a **Worker secret**: the PKCS8 PEM from the JSON key file (line breaks as `\n` are fine) |
| `timeZoneEnv` | `GOOGLE_CALENDAR_TIME_ZONE` | the IANA time zone, such as `Europe/London`. **Required**: there is no default, so nothing is hard-coded |
| `daysAheadEnv` | `GOOGLE_CALENDAR_DAYS_AHEAD` | days ahead to pull, 1 to 365. Default 14 |
| `pullIntervalEnv` | `GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES` | minutes between pulls: 1, 2, 3, 4, 5, 6, 10, 12, 15, 20 or 30 (a divisor of 60, so the runs are evenly spaced). Anything else, 45 for example, falls back to the default, 15 |
| `failureThresholdEnv` | `GOOGLE_CALENDAR_FAILURE_THRESHOLD` | failed pulls in a row before the alert email is sent, 1 to 1000. Default 3 |
| `alertEmailEnv` | `GOOGLE_CALENDAR_ALERT_EMAIL` | the address the alert goes to. Optional: with none set the alert is skipped and logged |

A value that is missing or unusable (a number that is not a whole number in range) falls back to the default; a missing required variable makes the pull a failure, logged by name, that is counted and alerted like any other (see below), and leaves the stored copy alone.

Share the calendar with the service account at "See all event details". Free/busy sharing returns events without titles.

The plugin declares `network:request` (limited to `oauth2.googleapis.com` and `www.googleapis.com`) and `email:send`.

## When Google fails

Any failed pull (a 403, 404 or 429 from Google, a network error, an answer that is not an events list, a sign-in Google refuses or a private key that cannot be read) keeps the last good copy and its last-success time, adds one to a consecutive-failure count in the plugin's storage and keeps the reason. The next successful pull replaces the copy and sets the count back to 0. A pull that cannot start because a setting is missing or invalid, or because the plugin has no network access, is counted the same way: the reason names the variable. The threshold and the alert address are read on their own, so a missing time zone or key cannot stop the alert. If the stored copy cannot be read while recording a failure, nothing is written, so the last good copy is never replaced.

When the count reaches the threshold (it is at or above it and was below it before this failure) the plugin sends one email, through the site's EmDash email provider, to the configured address: the count, the latest error and the time of the last good pull. The subject and the body name the site (its name, else its address) and the calendar id, so an alert from a site with several calendars or several sites says which. It sends no more for the rest of that outage; once a pull succeeds, the next outage alerts again at the threshold. A site with no email provider, or no address set, skips the alert (logged, never an error); a send that fails is logged, does not change the count and is not retried in the same outage.

### Time limits

EmDash abandons a hook handler that runs past its timeout (5 s unless the hook sets one). The plugin sets its cron hook to 30 s and keeps every wait inside that: each request to Google (the sign-in and each page of events) is given 8 s, the whole pull 15 s, the cache purge 5 s and the alert email 5 s. A request that does not answer in time fails the pull like any other error (counted, alerted, last good copy kept; the reason says it timed out). The activation hook is given 10 s and, like the rest, never throws. The purge-pending marker is written before a purge is attempted and cleared only when it succeeds, so a run cut off between storing the events and purging is retried by the next one.

A pull that fails on its configuration (a missing variable, no network access) still runs the cache refresh, the midnight purge and the retry of a pending purge, whenever a time zone can be read: the configured one, else the one stored with the last good copy.

## Reading the events

```ts
import { getUpcomingEvents } from '@losrc/emdash-plugin-google-calendar';

const { events, lastSuccessAt } = await getUpcomingEvents();
```

Finished events are dropped when read. A timed event is over at its end; an all-day event is over once its end date (Google's end is exclusive) has come, in the time zone the copy was pulled in. `lastSuccessAt` is null before the first pull.

An event is `{ title, start, end, allDay, location, description }`. For a timed event `start` and `end` are ISO times with an offset in the configured zone; for an all-day event they are `yyyy-mm-dd` dates and `end` is exclusive.

## Admin page

The admin has a **Google Calendar** page (in the sidebar; `/_emdash/admin/plugins/google-calendar/calendar`) so the site owner can refresh the calendar without waiting for the next scheduled pull. It shows:

- when the calendar was last pulled, in words and as a date and time ("5 minutes ago (14 Dec 2026, 11:55)"), or that it never has been;
- how many events are stored;
- the reason the last pull failed, when it did, how many have failed in a row, and that the site keeps showing the events from the last good pull;
- a **Pull now** button. It runs the same pull as the schedule and says "Done" with the event count, or the error. If a pull is already running it says "A pull is already running, try again in a moment." The page then reads the status again, so a failed pull's reason appears at once.

It is a React page (`./admin`, built into `dist/admin` with the rest of the package; React and `emdash/plugin-utils` are the host's, not bundled), plain HTML and a small scoped stylesheet with no component library, like the Appearance plugin's. It calls two private routes with `apiFetch`:

- `POST .../google-calendar/status` answers `{ lastSuccessAt, eventCount, failureCount, lastError }`: counts and times only, never the events. It changes nothing.
- `POST .../google-calendar/pull-now`, below.

`status` needs `settings:read` and `pull-now` needs `content:publish_any`. In EmDash 1.7.1 both are **Editor** level, so the site's editor can see the page and press Pull now; Authors, Contributors and Subscribers can open the page (EmDash 1.7.1 has no per-page role filter for a plugin's pages) but are told they do not have access.

The pure part of the page (how times, counts and failures read) is in `src/admin/status.ts`; its tests (`src/admin/status.test.ts`) call those functions directly, since the page itself is not rendered in a browser by this package's tests.

## Pull now

`POST /_emdash/api/plugins/google-calendar/pull-now` runs the same pull as the cron task and answers `{ eventCount, lastSuccessAt }`. It needs the `content:publish_any` permission (a signed-in Editor or Admin) or an `admin`-scoped API token. A pull that fails answers an error with the reason; one that finds another pull running answers 409. Pulls never overlap: the run lock is held in `ctx.kv`, and a second caller while a pull runs is refused (409); the cron runs it again next time.

## For tests: `core/testing` and hooks

`@losrc/emdash-plugin-google-calendar/core/testing` is for tests and for a site's local-only wrapper (a development build pointed at a fake Google). It is never production wiring: do not import it from a page, a route or the production `astro.config`. It exports an in-memory calendar client that can fail on the next call, an in-memory plugin context and a throwaway signing key. A site that wants to point the plugin at a fake Google wraps it in a small local module and passes `hooks` to `createPlugin(options, hooks)`: `client` (replaces Google), `readEnv` (replaces the Worker environment), `purge` (replaces `cache.purge`: `(tags) => Promise<unknown>`, rejecting or resolving `{ success: false }` for a failure) and `now`.

## Development

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

The recorded Google responses under `src/core/fixtures/` are hand-written from Google's documentation until real recordings replace them: see the README there.

## Licence

MIT
