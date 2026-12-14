import { describe, expect, it } from 'vitest';
import { googleCalendarPlugin, PLUGIN_VERSION } from './index';

describe('googleCalendarPlugin', () => {
  it('describes a native plugin whose options name Worker variables and hold no secret', () => {
    const options = { calendarIdEnv: 'CAL_ID', privateKeyEnv: 'CAL_KEY' };
    expect(googleCalendarPlugin(options)).toEqual({
      id: 'google-calendar',
      version: PLUGIN_VERSION,
      format: 'native',
      entrypoint: '@losrc/emdash-plugin-google-calendar',
      options,
    });
  });

  it('takes no options at all', () => {
    expect(googleCalendarPlugin().options).toEqual({});
  });
});
