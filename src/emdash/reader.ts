import { readUpcoming, type UpcomingEvents } from '../core/reader';
import { STATE_ID, STORAGE_COLLECTION } from '../core/storage-keys';
import type { CalendarState } from '../core/types';
import { PLUGIN_ID } from '../plugin';

/**
 * The stored upcoming events and the last-success time, for the site's page. The plugin context is not
 * available in an Astro page, so this reaches the plugin's storage in-process through `getDb` from
 * `emdash/runtime`. Both imports are dynamic: nothing loads until a page asks.
 *
 * ```ts
 * import { getUpcomingEvents } from '@losrc/emdash-plugin-google-calendar';
 * const { events, lastSuccessAt } = await getUpcomingEvents();
 * ```
 */
export async function getUpcomingEvents(now: Date = new Date()): Promise<UpcomingEvents> {
  const [{ getDb }, { PluginStorageRepository }] = await Promise.all([import('emdash/runtime'), import('emdash')]);
  const collection = new PluginStorageRepository<CalendarState>(await getDb(), PLUGIN_ID, STORAGE_COLLECTION, []);
  return readUpcoming(await collection.get(STATE_ID), now);
}
