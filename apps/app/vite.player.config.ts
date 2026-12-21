import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { shared } from './vite.config';

/**
 * dist/player.js: runs in the page world of the embedded player sites
 * (music.youtube.com, open.spotify.com), like the extension's MAIN-world
 * content scripts. One self-contained file the native side injects.
 */
export default defineConfig({
  ...shared,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    lib: {
      entry: fileURLToPath(new URL('./src/player/player.ts', import.meta.url)),
      formats: ['iife'],
      name: 'ltPlayer',
      fileName: () => 'player.js',
    },
  },
});
