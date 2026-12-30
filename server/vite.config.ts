import { defineConfig } from 'vite';

/** The server with its packages, and the nightly comparison, which the wheel carries beside the Python server. */
export default defineConfig({
  define: { __VERSION__: JSON.stringify(process.env.VIRES_VERSION ?? '0.0.0') },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: true,
    outDir: '../api/server',
    emptyOutDir: true,
    target: 'node24',
    rolldownOptions: {
      input: ['main.ts', 'compare.ts'], // What both need goes beside them, because it looks for files next to itself.
      output: { entryFileNames: '[name].mjs', chunkFileNames: '[name].mjs' },
    },
  },
});
