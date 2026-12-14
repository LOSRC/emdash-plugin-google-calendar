/**
 * A deadline for one async step. EmDash abandons a hook handler that runs past its timeout, so every
 * wait on the outside world (Google, the cache purge, the email provider) must end well inside it and
 * become a counted failure instead of a silent stall.
 */

/** Rejected by {@link withTimeout} when the time runs out. */
export class TimeoutError extends Error {
  constructor(
    message: string,
    readonly timeoutMs: number,
  ) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/**
 * Run `run` with an abort signal and give it `ms` milliseconds. When the time runs out the signal is
 * aborted and the result rejects with `onTimeout()`, even if `run` ignores the signal and never settles
 * (a hung connection, a provider that never answers). Uses `setTimeout`, so tests can fake the clock.
 */
export async function withTimeout<T>(ms: number, onTimeout: () => Error, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = onTimeout();
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
