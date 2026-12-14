/**
 * The Google Calendar admin page. EmDash mounts it at `/_emdash/admin/plugins/google-calendar/calendar`.
 *
 * It shows when the calendar was last pulled, how many events are stored and the latest failure, and
 * has a "Pull now" button. Plain HTML and a scoped stylesheet, so it needs only React, which the host
 * provides, and no component library to keep in step with the admin's own. It talks to the plugin's
 * `status` and `pull-now` routes with `apiFetch`, which sends the header EmDash requires. It is built
 * to `dist/admin` with the rest of the package; React and `emdash/plugin-utils` stay the host's.
 */
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from 'emdash/plugin-utils';
import { ADMIN_PAGES, PLUGIN_ID } from '../constants';
import type { CalendarStatus } from '../core/status';
import { eventCountText, lastErrorText, lastPullText, pullDoneText, readFailure } from './status';

const BASE = `/_emdash/api/plugins/${PLUGIN_ID}`;

/** A failed route call: the message to show. */
class ApiError extends Error {}

/** Calls a plugin route and unwraps EmDash's `{ success, data }` envelope. Throws {@link ApiError} for any non-2xx answer. */
async function post<T>(route: string, fallback: string): Promise<T> {
  const response = await apiFetch(`${BASE}/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!response.ok) throw new ApiError(readFailure(response.status, await response.json().catch(() => null), fallback).message);
  return ((await response.json()) as { data: T }).data;
}

const css = `
.gcal-page { max-width: 40rem; display: grid; gap: 1.5rem; font: inherit; }
.gcal-page dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.5rem 1.5rem; margin: 0; }
.gcal-page dt { font-weight: 600; }
.gcal-page dd { margin: 0; }
.gcal-page .notice { padding: 0.75rem 1rem; border-radius: 0.5rem; border: 1px solid color-mix(in srgb, currentColor 25%, transparent); }
.gcal-page .notice p { margin: 0; }
.gcal-page .notice p + p { margin-top: 0.5rem; }
.gcal-page .notice.bad { border-color: #b42318; }
.gcal-page .notice.warn { border-color: #b54708; }
.gcal-page button { font: inherit; padding: 0.5rem 1rem; border-radius: 0.375rem; border: 1px solid #1d4ed8; background: #1d4ed8; color: #fff; cursor: pointer; justify-self: start; }
.gcal-page button:disabled { opacity: 0.6; cursor: default; }
.gcal-page .hint { font-size: 0.8125rem; opacity: 0.75; margin: 0; }
`;

export function GoogleCalendarPage() {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad' | 'warn'; message: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await post<CalendarStatus>('status', 'Could not load the calendar status'));
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load the calendar status');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const pullNow = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await post<{ eventCount: number; lastSuccessAt: string }>('pull-now', 'The pull failed');
      setNotice({ kind: 'ok', message: pullDoneText(result.eventCount) });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The pull failed';
      // A pull already running is not a fault: say so without alarm.
      setNotice({ kind: message.startsWith('A pull is already running') ? 'warn' : 'bad', message });
    } finally {
      // Whatever happened, show what is stored now (a failed pull records its reason).
      await load();
      setBusy(false);
    }
  };

  if (loadError && !status) return <p role="alert">{loadError}</p>;
  if (!status) return <p>Loading the calendar status...</p>;

  const now = new Date();
  const failure = lastErrorText(status, now);

  return (
    <div className="gcal-page">
      <style>{css}</style>
      <header>
        <h1>Google Calendar</h1>
        <p className="hint">The site's events are copied from your Google Calendar about every 15 minutes. Use the button to copy them now.</p>
      </header>

      <dl>
        <dt>Last updated</dt>
        <dd>{lastPullText(status.lastSuccessAt, now)}</dd>
        <dt>Events on the site</dt>
        <dd>{eventCountText(status.eventCount)}</dd>
      </dl>

      {failure ? (
        <div className="notice bad" role="alert">
          {failure.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}

      {notice ? (
        <div className={`notice ${notice.kind === 'ok' ? '' : notice.kind}`} role={notice.kind === 'bad' ? 'alert' : 'status'}>
          <p>{notice.message}</p>
        </div>
      ) : null}

      <button type="button" disabled={busy} onClick={pullNow}>
        {busy ? 'Pulling...' : 'Pull now'}
      </button>
    </div>
  );
}

/** Keyed by the page paths the plugin declares. */
export const pages = { [ADMIN_PAGES[0].path]: GoogleCalendarPage };
