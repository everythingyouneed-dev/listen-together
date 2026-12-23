import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const ext = fileURLToPath(new URL('../extension', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/**
 * The app reuses the extension's code as is (UI, engine host, background
 * logic, page bridges). Two things make that work:
 * - `@` points at the extension, like WXT does there;
 * - `wxt/browser` is replaced by src/shim/browser.ts, which gives the
 *   extension code the few browser.* APIs it uses, backed by the app;
 * - `@/lib/i18n` is wrapped by src/i18n-ext.ts (app wording).
 * The background script takes its Firefox path (engine in the same context,
 * no offscreen document), hence FIREFOX = true.
 */
export const shared = {
  resolve: {
    alias: [
      { find: /^wxt\/browser$/, replacement: fileURLToPath(new URL('./src/shim/browser.ts', import.meta.url)) },
      // App wording where the extension talks about tabs and the Spotify web player.
      { find: /^@\/lib\/i18n$/, replacement: fileURLToPath(new URL('./src/i18n-ext.ts', import.meta.url)) },
      // EYN Pass only exists for the Android app.
      { find: /^@\/lib\/ui\/PassCard\.svelte$/, replacement: fileURLToPath(new URL('./src/PassCard.svelte', import.meta.url)) },
      { find: /^@\//, replacement: `${ext}/` },
    ],
  },
  define: {
    'import.meta.env.FIREFOX': 'true',
    'import.meta.env.CHROME': 'false',
    __APP_VERSION__: JSON.stringify(version),
  },
};

export default defineConfig({
  ...shared,
  plugins: [svelte()],
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: { port: 5199, strictPort: true },
});
