/**
 * The extension's background script (entrypoints/background.ts) calls WXT's
 * global `defineBackground`. Give it one that hands back the main function,
 * so main.ts can run it. Must be imported before that script.
 */
type Main = () => void;
(globalThis as unknown as { defineBackground: (arg: Main | { main: Main }) => { main: Main } }).defineBackground = (arg) =>
  typeof arg === 'function' ? { main: arg } : arg;

/**
 * The app is in English only. The extension's texts (lib/i18n.ts), which the
 * app shares, follow the browser's language, so here that is English too.
 */
Object.defineProperty(navigator, 'language', { value: 'en-GB', configurable: true });
Object.defineProperty(navigator, 'languages', { value: ['en-GB', 'en'], configurable: true });
