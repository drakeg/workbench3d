import { defineConfig } from 'vite';
import pkg from '../package.json' with { type: 'json' };

// One file that runs with plain Node: node dist-cli/workbench3d.mjs
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: 'cli/main.ts',
    outDir: 'dist-cli',
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'workbench3d.mjs', format: 'es' } },
  },
});
