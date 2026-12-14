import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { googleCalendarPlugin, PLUGIN_VERSION } from './index';

describe('googleCalendarPlugin', () => {
  it('describes a native plugin with its admin page, whose options name Worker variables and hold no secret', () => {
    const options = { calendarIdEnv: 'CAL_ID', privateKeyEnv: 'CAL_KEY' };
    expect(googleCalendarPlugin(options)).toEqual({
      id: 'google-calendar',
      version: PLUGIN_VERSION,
      format: 'native',
      entrypoint: '@losrc/emdash-plugin-google-calendar',
      adminEntry: '@losrc/emdash-plugin-google-calendar/admin',
      adminPages: [{ path: '/calendar', label: 'Google Calendar', icon: 'calendar' }],
      options,
    });
  });

  it('takes no options at all', () => {
    expect(googleCalendarPlugin().options).toEqual({});
  });

  it('ships the admin page built into dist, with its types, and no source', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.exports['./admin']).toEqual({ types: './dist/admin/index.d.ts', default: './dist/admin/index.js' });
    expect(pkg.files).not.toContain('src/admin');
    expect(pkg.peerDependencies.react).toBeDefined();
  });
});
