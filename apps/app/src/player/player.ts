/**
 * Runs in the page world of the embedded YouTube Music player, at document
 * start (the native side injects dist/player.js). It does what the
 * extension's MAIN-world content script does: run the page bridge.
 *
 * Messages: the bridge talks with window.postMessage. On desktop the Electron
 * preload relays those; on Android the page has `LTNative` (a WebMessage
 * listener that only these sites get) and this script relays to it.
 */
import { runYtMusicBridge } from '@/lib/ytmusic-page';

declare global {
  interface Window {
    __ltPlayer?: boolean;
    LTNative?: { postMessage(data: string): void };
  }
}

/**
 * The player keeps playing while it is hidden or the app is in the
 * background, so the page must not notice it is hidden: sites pause or slow
 * down for hidden pages.
 */
function alwaysVisible() {
  const doc = Document.prototype;
  Object.defineProperty(doc, 'hidden', { configurable: true, get: () => false });
  Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(doc, 'webkitHidden', { configurable: true, get: () => false });
  for (const type of ['visibilitychange', 'webkitvisibilitychange']) {
    window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
    document.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
  }
}

function relayToAndroid() {
  const port = window.LTNative;
  if (!port) return;
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.source !== 'lt-bridge') return;
    try {
      port.postMessage(JSON.stringify(ev.data));
    } catch {
      // not serializable: drop
    }
  });
}

function main() {
  if (window.__ltPlayer || window.top !== window) return;
  if (location.host !== 'music.youtube.com') return;
  window.__ltPlayer = true;
  alwaysVisible();
  relayToAndroid();
  // The bridge needs the page's player element: wait for the DOM.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', runYtMusicBridge, { once: true });
  else runYtMusicBridge();
}

main();
