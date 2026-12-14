/**
 * The admin page's logic that is not drawing: how times, counts and failures read to the editor, in
 * plain words. Plain TypeScript with type-only imports, so the host bundles it with the page and the
 * tests run it in Node.
 */
import type { CalendarStatus } from '../core/status';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "No events", "1 event", "12 events". */
export function eventCountText(count: number): string {
  return count === 0 ? 'No events' : plural(count, 'event', 'events');
}

/** An ISO time written for a person: "14 Dec 2026, 12:00". `timeZone` is the viewer's own unless a test names one. */
export function formatWhen(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) }).format(date);
}

/** How long ago, in words: "just now", "5 minutes ago", "2 hours ago", "3 days ago". */
export function timeAgo(iso: string, now: Date): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const elapsed = now.getTime() - then;
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${plural(Math.floor(elapsed / MINUTE), 'minute', 'minutes')} ago`;
  if (elapsed < DAY) return `${plural(Math.floor(elapsed / HOUR), 'hour', 'hours')} ago`;
  return `${plural(Math.floor(elapsed / DAY), 'day', 'days')} ago`;
}

/** When the last good pull was: "5 minutes ago (14 Dec 2026, 12:00)", or that there has not been one. */
export function lastPullText(lastSuccessAt: string | null, now: Date, timeZone?: string): string {
  if (!lastSuccessAt) return 'Not yet: the calendar has never been pulled.';
  return `${timeAgo(lastSuccessAt, now)} (${formatWhen(lastSuccessAt, timeZone)})`;
}

/** The sentence after a pull that worked. */
export function pullDoneText(eventCount: number): string {
  return `Done. The calendar is up to date: ${eventCountText(eventCount).toLowerCase()}.`;
}

/** What the page says about the latest failed pull, or null when the last pull worked. */
export function lastErrorText(status: CalendarStatus, now: Date, timeZone?: string): string[] | null {
  if (!status.lastError) return null;
  const lines = [`The last pull failed ${timeAgo(status.lastError.at, now)} (${formatWhen(status.lastError.at, timeZone)}): ${status.lastError.message}`];
  if (status.failureCount > 1) lines.push(`${plural(status.failureCount, 'pull has', 'pulls have')} failed in a row.`);
  lines.push(status.lastSuccessAt ? 'The site keeps showing the events from the last good pull.' : 'The site has no events to show yet.');
  return lines;
}

export interface ApiFailure {
  status: number;
  message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What went wrong in a failed plugin route response, from its status and parsed JSON body (null when
 * the body was not JSON). A pull already running (409) and a missing permission (403) get fixed,
 * plain sentences; anything else gives the server's reason.
 */
export function readFailure(status: number, body: unknown, fallback: string): ApiFailure {
  if (status === 409) return { status, message: 'A pull is already running, try again in a moment.' };
  if (status === 403) return { status, message: "You don't have access to this. Ask an administrator of the site." };
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  const message = typeof error.message === 'string' && error.message ? error.message : fallback;
  return { status, message };
}
