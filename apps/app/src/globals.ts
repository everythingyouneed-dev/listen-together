/**
 * The extension's background script (entrypoints/background.ts) calls WXT's
 * global `defineBackground`. Give it one that hands back the main function,
 * so main.ts can run it. Must be imported before that script.
 */
type Main = () => void;
(globalThis as unknown as { defineBackground: (arg: Main | { main: Main }) => { main: Main } }).defineBackground = (arg) =>
  typeof arg === 'function' ? { main: arg } : arg;
