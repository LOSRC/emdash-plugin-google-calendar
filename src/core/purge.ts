/**
 * Invalidates cache tags. Resolves once the purge is requested; rejects when it failed. It may resolve
 * a `cache.purge()` result (`{ success, errors }`), so `(tags) => cache.purge({ tags })` fits as it is:
 * `success: false` counts as a failure (see {@link purgeFailure}).
 */
export type PurgeTags = (tags: string[]) => Promise<unknown>;

/**
 * Why a purge failed, from what it resolved: `cache.purge()` answers `{ success: false, errors }`
 * instead of throwing when the purge is refused. `null` for anything else, including no result at all.
 */
export function purgeFailure(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || (result as { success?: unknown }).success !== false) return null;
  const errors = (result as { errors?: unknown }).errors;
  const reasons = Array.isArray(errors)
    ? errors.flatMap((error) => (typeof (error as { message?: unknown })?.message === 'string' ? [(error as { message: string }).message] : []))
    : [];
  return reasons.length > 0 ? reasons.join('; ') : 'the cache reported that the purge failed';
}
