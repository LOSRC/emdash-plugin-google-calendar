import { describe, expect, it, vi } from 'vitest';

const purge = vi.fn();
vi.mock('cloudflare:workers', () => ({ env: { GOOGLE_CALENDAR_ID: 'abc' }, cache: { purge: (options: unknown) => purge(options) } }));

describe('readWorkerEnv', () => {
  it('reads the Worker environment', async () => {
    const { readWorkerEnv } = await import('./workers');
    expect(await readWorkerEnv()).toEqual({ GOOGLE_CALENDAR_ID: 'abc' });
  });
});

describe('purgeWorkerCache', () => {
  it('purges the tags it is given on the Worker cache', async () => {
    const { purgeWorkerCache } = await import('./workers');
    purge.mockResolvedValueOnce({ success: true });
    await expect(purgeWorkerCache(['google-calendar-events'])).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledWith({ tags: ['google-calendar-events'] });
  });

  it('rejects with the reason when the cache answers { success: false } instead of throwing', async () => {
    const { purgeWorkerCache } = await import('./workers');
    purge.mockResolvedValueOnce({ success: false, errors: [{ code: 1, message: 'rate limited' }] });
    await expect(purgeWorkerCache(['t'])).rejects.toThrow('rate limited');
  });

  it('accepts a purge that resolves nothing', async () => {
    const { purgeWorkerCache } = await import('./workers');
    purge.mockResolvedValueOnce(undefined);
    await expect(purgeWorkerCache(['t'])).resolves.toBeUndefined();
  });
});
