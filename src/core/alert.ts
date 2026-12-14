import type { PluginContextLike } from './context';
import { TimeoutError, withTimeout } from './timeout';
import type { CalendarState } from './types';

/** The email provider is given this long: the alert is the last step of a cron run, which EmDash abandons at 30 s. */
export const EMAIL_TIMEOUT_MS = 5000;

export interface AlertInput {
  ctx: Pick<PluginContextLike, 'email' | 'log' | 'site'>;
  /** The state stored after the failed pull. */
  state: CalendarState;
  /** The consecutive-failure count before this failure. */
  previousCount: number;
  /** Failures in a row at which the email goes. */
  threshold: number;
  /** Where it goes; absent when none is configured. */
  to: string | undefined;
  /** The name of the variable that would hold the address, for the log. */
  toVariable: string;
  /** The calendar the plugin reads, named in the email; absent when it is not set. */
  calendarId?: string | undefined;
}

/** The site as the alert names it: its name, else its host, else "this site". */
function siteLabel(site: AlertInput['ctx']['site']): string {
  if (site?.name) return site.name;
  try {
    if (site?.url) return new URL(site.url).host;
  } catch {
    // Not an address: fall through.
  }
  return 'this site';
}

/**
 * The failure alert: one email per outage, sent when the consecutive-failure count reaches the
 * threshold, that is, is at or above it now and was below it before this failure (a later failure,
 * with the count already at or above it, sends nothing; a success resets the count and so re-arms it). Never rejects, and never changes the count: with no email provider, no address or a send that
 * fails, it logs and returns.
 */
export async function alertOnFailure({ ctx, state, previousCount, threshold, to, toVariable, calendarId }: AlertInput): Promise<void> {
  const count = state.failureCount ?? 0;
  if (count < threshold || previousCount >= threshold) return;
  if (!ctx.email) {
    ctx.log.warn(`Google Calendar has failed ${count} times in a row, but the site has no email provider, so no alert was sent.`);
    return;
  }
  if (!to) {
    ctx.log.warn(`Google Calendar has failed ${count} times in a row, but ${toVariable} is not set, so no alert was sent.`);
    return;
  }
  const label = siteLabel(ctx.site);
  const where = ctx.site?.name && ctx.site.url ? `${ctx.site.name} (${ctx.site.url})` : label;
  const lines = [
    `The Google Calendar plugin on ${where} has failed to pull its calendar ${count} times in a row.`,
    '',
    `Calendar: ${calendarId ?? 'not set'}`,
    `Latest error: ${state.lastError?.message ?? 'unknown'}`,
    `Last successful pull: ${state.lastSuccessAt ?? 'never'}`,
    '',
    'The site keeps showing the last good copy of the events. This is the only alert for this outage: it is sent again only after a pull succeeds and later failures reach the threshold once more.',
  ];
  try {
    const subject = `Google Calendar is failing on ${label}${calendarId ? `: ${calendarId}` : ''} (${count} failed pulls)`;
    const email = ctx.email;
    // A provider that never answers must not hold the run: give up, log it, and move on.
    await withTimeout(
      EMAIL_TIMEOUT_MS,
      () => new TimeoutError(`the email provider did not answer within ${EMAIL_TIMEOUT_MS / 1000} s`, EMAIL_TIMEOUT_MS),
      () => email.send({ to, subject, text: lines.join('\n') }),
    );
  } catch (error) {
    ctx.log.error('Google Calendar could not send its failure alert', error);
  }
}
