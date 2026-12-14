import type { RunLockKv } from './run-lock';

/** The part of the plugin context the pull uses. The host's `PluginContext` satisfies it, and so does the in-memory one in `core/testing`. */
export interface PluginContextLike {
  /** The declared collections by name; the plugin declares one, `calendar`. */
  storage: Record<string, { get(id: string): Promise<unknown>; put(id: string, data: unknown): Promise<void> }>;
  kv: RunLockKv;
  /** Only with the `network:request` capability. */
  http?: { fetch(url: string, init?: RequestInit): Promise<Response> };
  /** Optional in the host's type: present when the host can reschedule. */
  cron?: {
    schedule(name: string, options: { schedule: string }): Promise<void>;
    /** The host's `CronAccess.list`; a host (or test context) without it gets the task scheduled every time. */
    list?(): Promise<{ name: string; schedule: string }[]>;
  };
  /** Only with the `email:send` capability and an email provider configured on the site. */
  email?: { send(message: { to: string; subject: string; text: string }): Promise<void> };
  /** The host's site information (`ctx.site`, always present in EmDash 1.7.1). Named in the failure alert. */
  site?: { name: string; url: string };
  log: {
    info(message: string, data?: unknown): void;
    warn(message: string, data?: unknown): void;
    error(message: string, data?: unknown): void;
  };
}
