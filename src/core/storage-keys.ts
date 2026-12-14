/**
 * Where the plugin keeps its documents. One module, so the plugin (through the plugin context) and the
 * site's reader (through the storage repository) cannot drift apart.
 */

/** The storage collection the plugin declares. */
export const STORAGE_COLLECTION = 'calendar';
/** The document in it that holds the state: the events, the last-success time and the failure count. */
export const STATE_ID = 'state';
/** The cache refresh's own document: the purge-pending marker and the last midnight purged. */
export const PURGE_ID = 'purge';
