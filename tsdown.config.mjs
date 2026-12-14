// Plain JavaScript on purpose: `prepare` runs this file when the package is installed from git, and
// pnpm does that inside its store, which can sit under a node_modules path. Node refuses to strip
// types from TypeScript there, so a tsdown.config.ts fails with "Stripping types is currently
// unsupported for files under node_modules".
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'core/index': 'src/core/index.ts',
    'core/testing': 'src/core/testing.ts',
    'admin/index': 'src/admin/index.tsx',
  },
  format: 'esm',
  platform: 'neutral',
  dts: true,
  clean: true,
  // Host-owned: the site provides these, and /core never imports them. The admin page imports React
  // and `emdash/plugin-utils`, which the admin bundle already has, so they must not be bundled twice.
  deps: { neverBundle: ['emdash', 'emdash/plugin-utils', 'cloudflare:workers', 'react', 'react/jsx-runtime'] },
  // The admin page is JSX, compiled with the automatic runtime (imports `react/jsx-runtime`).
  inputOptions: { transform: { jsx: { runtime: 'automatic' } } },
});
