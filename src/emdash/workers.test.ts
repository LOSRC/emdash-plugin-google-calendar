import { describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ env: { GOOGLE_CALENDAR_ID: 'abc' } }));

describe('readWorkerEnv', () => {
  it('reads the Worker environment', async () => {
    const { readWorkerEnv } = await import('./workers');
    expect(await readWorkerEnv()).toEqual({ GOOGLE_CALENDAR_ID: 'abc' });
  });
});
