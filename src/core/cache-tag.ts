/**
 * The cache tag the plugin purges. It is in the plugin's own namespace so it cannot collide with a
 * site's `events` collection. The page that shows the events carries it in its `Cache-Tag` header (or
 * `Astro.cache.set({ tags: [EVENTS_CACHE_TAG] })`); the plugin purges it, so the site and the plugin
 * agree on one string.
 */
export const EVENTS_CACHE_TAG = 'google-calendar-events';
