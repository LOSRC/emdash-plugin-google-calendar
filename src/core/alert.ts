import type { PluginContextLike } from './context';
import type { CalendarState } from './types';

export interface AlertInput {
  ctx: Pick<PluginContextLike, 'email' | 'log'>;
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
}

/**
 * The failure alert: one email per outage, sent when the consecutive-failure count reaches the
 * threshold, that is, is at or above it now and was below it before this failure (a later failure,
 * with the count already at or above it, sends nothing; a success resets the count and so re-arms it). Never rejects, and never changes the count: with no email provider, no address or a send that
 * fails, it logs and returns.
 */
export async function alertOnFailure({ ctx, state, previousCount, threshold, to, toVariable }: AlertInput): Promise<void> {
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
  const lines = [
    `The Google Calendar plugin has failed to pull the calendar ${count} times in a row.`,
    '',
    `Latest error: ${state.lastError?.message ?? 'unknown'}`,
    `Last successful pull: ${state.lastSuccessAt ?? 'never'}`,
    '',
    'The site keeps showing the last good copy of the events. This is the only alert for this outage: it is sent again only after a pull succeeds and later failures reach the threshold once more.',
  ];
  try {
    await ctx.email.send({ to, subject: `Google Calendar is failing (${count} failed pulls)`, text: lines.join('\n') });
  } catch (error) {
    ctx.log.error('Google Calendar could not send its failure alert', error);
  }
}
