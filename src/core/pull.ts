import { normaliseEvent } from './normalise';
import type { CalendarClient, CalendarState } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Where the latest good copy lives. */
export interface StateStore {
  read(): Promise<CalendarState | null>;
  write(state: CalendarState): Promise<void>;
}

export interface PullInput {
  client: CalendarClient;
  store: StateStore;
  now: Date;
  daysAhead: number;
  timeZone: string;
}

export type PullResult = { ok: true; state: CalendarState } | { ok: false; error: string };

/**
 * One pull: ask Google for the events from now to `daysAhead` days on and, only if Google answers,
 * replace the stored copy and record the success. Never rejects: a failure leaves the stored copy
 * as it was and is reported in the result.
 */
export async function runPull({ client, store, now, daysAhead, timeZone }: PullInput): Promise<PullResult> {
  try {
    const raw = await client.listEvents({
      timeMin: now.toISOString(),
      timeMax: new Date(now.getTime() + daysAhead * DAY_MS).toISOString(),
      timeZone,
    });
    const state: CalendarState = { events: raw.map((event) => normaliseEvent(event, timeZone)), lastSuccessAt: now.toISOString(), timeZone };
    await store.write(state);
    return { ok: true, state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The pull failed.' };
  }
}
