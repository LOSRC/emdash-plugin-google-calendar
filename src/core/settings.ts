/**
 * The plugin's settings, read from the Worker variables its options name. The options hold only the
 * variable names (they travel in the serialised config, so a secret must never be in them).
 */

/** Which Worker variable holds each setting. Each is optional: the default name applies. */
export interface SettingNames {
  /** The calendar to read. Default `GOOGLE_CALENDAR_ID`. */
  calendarIdEnv?: string;
  /** The service account's email. Default `GOOGLE_SERVICE_ACCOUNT_EMAIL`. */
  serviceAccountEmailEnv?: string;
  /** The service account's private key, a Worker secret (the PKCS8 PEM from the JSON key). Default `GOOGLE_SERVICE_ACCOUNT_KEY`. */
  privateKeyEnv?: string;
  /** How many days ahead to pull. Default `GOOGLE_CALENDAR_DAYS_AHEAD`. */
  daysAheadEnv?: string;
  /** Minutes between pulls. Default `GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES`. */
  pullIntervalEnv?: string;
  /** The IANA time zone events are shown in, for example `Europe/London`. Required. Default `GOOGLE_CALENDAR_TIME_ZONE`. */
  timeZoneEnv?: string;
  /** Failures in a row before the alert email goes. Default `GOOGLE_CALENDAR_FAILURE_THRESHOLD`. */
  failureThresholdEnv?: string;
  /** Where the alert email goes. Optional: with no address set the alert is skipped. Default `GOOGLE_CALENDAR_ALERT_EMAIL`. */
  alertEmailEnv?: string;
}

export const DEFAULT_SETTING_NAMES = {
  calendarIdEnv: 'GOOGLE_CALENDAR_ID',
  serviceAccountEmailEnv: 'GOOGLE_SERVICE_ACCOUNT_EMAIL',
  privateKeyEnv: 'GOOGLE_SERVICE_ACCOUNT_KEY',
  daysAheadEnv: 'GOOGLE_CALENDAR_DAYS_AHEAD',
  pullIntervalEnv: 'GOOGLE_CALENDAR_PULL_INTERVAL_MINUTES',
  timeZoneEnv: 'GOOGLE_CALENDAR_TIME_ZONE',
  failureThresholdEnv: 'GOOGLE_CALENDAR_FAILURE_THRESHOLD',
  alertEmailEnv: 'GOOGLE_CALENDAR_ALERT_EMAIL',
} as const satisfies Required<SettingNames>;

/** Used when the variable is unset or unusable. */
export const DEFAULT_DAYS_AHEAD = 14;
export const MAX_DAYS_AHEAD = 365;
export const DEFAULT_PULL_INTERVAL_MINUTES = 15;
/** An every-N-minutes cron schedule needs N within the hour. */
export const MAX_PULL_INTERVAL_MINUTES = 59;
export const DEFAULT_FAILURE_THRESHOLD = 3;
export const MAX_FAILURE_THRESHOLD = 1000;

export type WorkerEnv = Record<string, unknown>;

function text(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/** A whole number from 1 to `max`, or `fallback` for anything else (unset, text, zero, negative, too big). */
function wholeNumber(value: unknown, fallback: number, max: number): number {
  const raw = text(value);
  if (raw === undefined || !/^\d+$/.test(raw)) return fallback;
  const n = Number(raw);
  return n >= 1 && n <= max ? n : fallback;
}

/** The pull interval in minutes, from the environment. Used alone when the cron task is registered. */
export function pullIntervalMinutes(names: SettingNames, env: WorkerEnv): number {
  return wholeNumber(env[names.pullIntervalEnv ?? DEFAULT_SETTING_NAMES.pullIntervalEnv], DEFAULT_PULL_INTERVAL_MINUTES, MAX_PULL_INTERVAL_MINUTES);
}

export interface Settings {
  timeZone: string;
  daysAhead: number;
  /** Consecutive failed pulls at which the alert email is sent. */
  failureThreshold: number;
  /** Who the alert goes to; absent when not set. */
  alertEmail?: string;
  /** Present when the plugin signs in to Google itself; absent when a client is supplied. */
  credentials?: { calendarId: string; email: string; privateKey: string };
}

export type SettingsResult = { ok: true; settings: Settings } | { ok: false; error: string };

/**
 * Read the settings. `needCredentials` is false when the site supplies its own client (a fake in
 * tests), which needs no calendar or key. Anything missing is reported by variable name.
 */
export function readSettings(names: SettingNames, env: WorkerEnv, needCredentials: boolean): SettingsResult {
  const name = (key: keyof SettingNames) => names[key] ?? DEFAULT_SETTING_NAMES[key];
  const missing: string[] = [];
  const need = (key: keyof SettingNames): string => {
    const value = text(env[name(key)]);
    if (value === undefined) missing.push(name(key));
    return value ?? '';
  };

  const timeZone = need('timeZoneEnv');
  const credentials = needCredentials
    ? { calendarId: need('calendarIdEnv'), email: need('serviceAccountEmailEnv'), privateKey: need('privateKeyEnv') }
    : undefined;
  if (missing.length > 0) return { ok: false, error: `Not set: ${missing.join(', ')}. Add them as Worker variables or secrets.` };

  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
  } catch {
    return { ok: false, error: `${name('timeZoneEnv')} is not a time zone: "${timeZone}". Use an IANA name such as Europe/London.` };
  }

  return {
    ok: true,
    settings: {
      timeZone,
      daysAhead: wholeNumber(env[name('daysAheadEnv')], DEFAULT_DAYS_AHEAD, MAX_DAYS_AHEAD),
      failureThreshold: wholeNumber(env[name('failureThresholdEnv')], DEFAULT_FAILURE_THRESHOLD, MAX_FAILURE_THRESHOLD),
      ...(text(env[name('alertEmailEnv')]) ? { alertEmail: text(env[name('alertEmailEnv')]) } : {}),
      ...(credentials ? { credentials } : {}),
    },
  };
}
