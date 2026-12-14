import { signServiceAccountJwt, tokenRequestBody, TOKEN_URL } from './jwt';
import { collectPages } from './paging';
import type { CalendarClient, EventWindow, RawEvent } from './types';

const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars';
/** Events asked for in each page: Google's default, stated so the requests do not depend on it. */
const PAGE_SIZE = 250;

/** Google answered with an error, or something that was not the JSON it should have been. */
export class GoogleCalendarError extends Error {
  constructor(
    message: string,
    /** The HTTP status. */
    readonly status: number,
    /** Google's reason (`notFound`, `rateLimitExceeded`...) or the token endpoint's error code; empty when unknown. */
    readonly reason: string,
  ) {
    super(message);
    this.name = 'GoogleCalendarError';
  }
}

export interface GoogleCalendarClientOptions {
  calendarId: string;
  /** The service account's email. */
  email: string;
  /** The service account's private key, a PKCS8 PEM. */
  privateKey: string;
  /** In the plugin this is `ctx.http.fetch`, which only reaches the hosts the plugin declared. */
  fetch: typeof fetch;
  now?: () => Date;
}

/** What went wrong, from Google's error body: `{ error: { errors: [{ reason }] } }`, or the token endpoint's `{ error: 'invalid_grant' }`. */
function describeFailure(body: unknown): { reason: string; message: string } {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === 'string') {
    const description = (body as { error_description?: unknown }).error_description;
    return { reason: error, message: typeof description === 'string' ? description : error };
  }
  if (typeof error === 'object' && error !== null) {
    const { errors, message } = error as { errors?: { reason?: unknown }[]; message?: unknown };
    const reason = typeof errors?.[0]?.reason === 'string' ? errors[0].reason : '';
    return { reason, message: typeof message === 'string' ? message : reason };
  }
  return { reason: '', message: '' };
}

async function readJson(response: Response, what: string): Promise<unknown> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    if (response.ok) throw new GoogleCalendarError(`${what} answered something that was not JSON.`, response.status, '');
  }
  if (!response.ok) {
    const { reason, message } = describeFailure(body);
    throw new GoogleCalendarError(
      `${what} answered ${response.status}${reason ? ` (${reason})` : ''}${message && message !== reason ? `: ${message}` : ''}.`,
      response.status,
      reason,
    );
  }
  return body;
}

/** The real client: signs in as the service account, then calls events.list. A token is minted for each call. */
export function createGoogleCalendarClient(options: GoogleCalendarClientOptions): CalendarClient {
  const now = options.now ?? (() => new Date());

  async function accessToken(): Promise<string> {
    const jwt = await signServiceAccountJwt({ email: options.email, privateKey: options.privateKey, now: now() });
    const response = await options.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenRequestBody(jwt),
    });
    const body = (await readJson(response, 'Google sign-in')) as { access_token?: unknown };
    if (typeof body?.access_token !== 'string') throw new GoogleCalendarError('Google sign-in did not return an access token.', response.status, '');
    return body.access_token;
  }

  return {
    async listEvents(window: EventWindow): Promise<RawEvent[]> {
      const token = await accessToken();
      const base = new URLSearchParams({
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: String(PAGE_SIZE),
        timeMin: window.timeMin,
        timeMax: window.timeMax,
        timeZone: window.timeZone,
      });
      // Every page repeats the same parameters; only pageToken changes.
      return collectPages<RawEvent>(
        async (pageToken) => {
          const query = new URLSearchParams(base);
          if (pageToken) query.set('pageToken', pageToken);
          const response = await options.fetch(`${EVENTS_URL}/${encodeURIComponent(options.calendarId)}/events?${query}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const body = await readJson(response, 'Google Calendar');
          // A 200 that is not an events list must not pass for an empty calendar and wipe the stored copy.
          if (typeof body !== 'object' || body === null || Array.isArray(body)) {
            throw new GoogleCalendarError('Google Calendar answered something that was not an events list.', response.status, '');
          }
          const { items, nextPageToken } = body as { items?: unknown; nextPageToken?: unknown };
          if (items !== undefined && !Array.isArray(items)) {
            throw new GoogleCalendarError('Google Calendar answered something that was not an events list.', response.status, '');
          }
          return {
            items: (items ?? []) as RawEvent[],
            nextPageToken: typeof nextPageToken === 'string' && nextPageToken !== '' ? nextPageToken : undefined,
          };
        },
        (message) => new GoogleCalendarError(message, 200, ''),
      );
    },
  };
}
