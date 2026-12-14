/**
 * What the plugin takes from the Workers runtime. It imports `cloudflare:workers` when called, never
 * at load: the package root is also imported by Node when `astro.config` loads, where that module does
 * not exist.
 */
import { purgeFailure, type PurgeTags } from '../core/purge';

/** The Worker's environment: where the calendar settings and the private key live. Never serialised, never in plugin options. */
export async function readWorkerEnv(): Promise<Record<string, unknown>> {
  const { env } = await import('cloudflare:workers');
  return env;
}

/**
 * Purge cache tags on the Worker's cache. `cache.purge` resolves `{ success: false, errors }` instead
 * of throwing when the purge is refused, so `success: false` rejects too: the caller treats either as
 * a failed purge. Rejects under `wrangler dev --local`, which has no Workers cache.
 */
export const purgeWorkerCache: PurgeTags = async (tags) => {
  const { cache } = await import('cloudflare:workers');
  const failure = purgeFailure(await cache.purge({ tags }));
  if (failure) throw new Error(failure);
};
