import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// The build inlines everything into dist/index.html so the game opens by double-click, without a server.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    // The bundle carries three.js, so it must carry its license notice too.
    rolldownOptions: { output: { comments: { legal: true } } },
  },
});
