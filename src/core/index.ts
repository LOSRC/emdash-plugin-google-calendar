/**
 * The calendar core, which works without EmDash: the Google client, the pull, the reader and the types.
 * Exported as `@losrc/emdash-plugin-google-calendar/core`.
 */
export { createGoogleCalendarClient, GoogleCalendarError } from './google-client';
export type { GoogleCalendarClientOptions } from './google-client';
export { EVENTS_CACHE_TAG } from './cache-tag';
export { purgeFailure } from './purge';
export type { PurgeTags } from './purge';
export { signServiceAccountJwt } from './jwt';
export { htmlToText } from './html';
export { inTimeZone, normaliseEvent } from './normalise';
export { runPull } from './pull';
export type { PullInput, PullResult, StateStore } from './pull';
export { readUpcoming } from './reader';
export type { UpcomingEvents } from './reader';
export { describeState } from './status';
export type { CalendarStatus } from './status';
export { DEFAULT_SETTING_NAMES } from './settings';
export type { SettingNames } from './settings';
export type { CalendarClient, CalendarState, EventWindow, NormalisedEvent, PullError, RawEvent } from './types';
