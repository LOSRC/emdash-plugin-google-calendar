/**
 * What the plugin takes from the Workers runtime. It imports `cloudflare:workers` when called, never
 * at load: the package root is also imported by Node when `astro.config` loads, where that module does
 * not exist.
 */

/** The Worker's environment: where the calendar settings and the private key live. Never serialised, never in plugin options. */
export async function readWorkerEnv(): Promise<Record<string, unknown>> {
  const { env } = await import('cloudflare:workers');
  return env;
}
