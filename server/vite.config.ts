import { defineConfig } from 'vite';

/** The server with its packages in one file, which the wheel carries beside the Python server. */
export default defineConfig({
  define: { __VERSION__: JSON.stringify(process.env.VIRES_VERSION ?? '0.0.0') },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'main.ts',
    outDir: '../api/server',
    emptyOutDir: true,
    target: 'node24',
    rolldownOptions: { output: { entryFileNames: 'main.mjs' } },
  },
});
