/**
 * Names the plugin, the descriptor and the admin page must agree on. Plain data with no imports, so
 * the admin bundle can use it without pulling in the plugin's server code.
 */

/** The plugin's id: an unscoped kebab-case name, also the URL segment under `/_emdash/api/plugins/`. */
export const PLUGIN_ID = 'google-calendar';

/** The admin module's specifier: the descriptor's `adminEntry` and the definition's `admin.entry` must be this same string. */
export const ADMIN_ENTRY = '@losrc/emdash-plugin-google-calendar/admin';

/** The admin pages, for the descriptor's `adminPages`, the definition's `admin.pages` and the admin module's `pages` (keyed by `path`). */
export const ADMIN_PAGES = [{ path: '/calendar', label: 'Google Calendar', icon: 'calendar' }] as const;
