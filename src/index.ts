/**
 * Package root: the EmDash plugin. A site lists `googleCalendarPlugin()` in `emdash({ plugins: [...] })`;
 * EmDash then loads `createPlugin` from this module. The plugin pulls a Google Calendar through a
 * service account and keeps the coming events in plugin storage; the site reads them with
 * `getUpcomingEvents()`. The core, which works without EmDash, is `@losrc/emdash-plugin-google-calendar/core`.
 *
 * This module is imported by Node when `astro.config` loads, so nothing here imports
 * `cloudflare:workers` at load.
 */
import { definePlugin, type PluginDescriptor } from 'emdash';
import {
  buildPluginDefinition,
  PLUGIN_ID,
  PLUGIN_VERSION,
  type GoogleCalendarPluginHooks,
  type GoogleCalendarPluginOptions,
} from './plugin';

export { PLUGIN_ID, PLUGIN_VERSION };
export type { GoogleCalendarPluginHooks, GoogleCalendarPluginOptions };
export { getUpcomingEvents } from './emdash/reader';
export { EVENTS_CACHE_TAG } from './core/cache-tag';
export { readUpcoming } from './core/reader';
export type { UpcomingEvents } from './core/reader';
export type { CalendarClient, CalendarState, EventWindow, NormalisedEvent, PullError, RawEvent } from './core/types';

/** The plugin descriptor for `emdash({ plugins: [googleCalendarPlugin({ ... })] })`. */
export function googleCalendarPlugin(
  options: GoogleCalendarPluginOptions = {},
): PluginDescriptor<GoogleCalendarPluginOptions> {
  return {
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    format: 'native',
    entrypoint: '@losrc/emdash-plugin-google-calendar',
    options,
  };
}

/**
 * What EmDash calls with the descriptor's options. A site that must replace the environment reader,
 * the clock or Google itself passes `hooks` from a small local module of its own.
 */
export function createPlugin(options: GoogleCalendarPluginOptions = {}, hooks: GoogleCalendarPluginHooks = {}) {
  return definePlugin(buildPluginDefinition(options, hooks));
}

export default createPlugin;
