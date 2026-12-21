/**
 * Preload of the YouTube Music view. Plays the part of the extension's
 * content script: runs player.js in the page world (at document start) and
 * relays the bridge's window messages to and from the main process.
 */
import { ipcRenderer, webFrame } from 'electron';

const script = ipcRenderer.sendSync('player:script') as string;
if (script && location.host === 'music.youtube.com') {
  void webFrame.executeJavaScript(script).catch((e: unknown) => console.error('[listen-together]', e));

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.source !== 'lt-bridge') return;
    ipcRenderer.send('player:msg', ev.data);
  });
  ipcRenderer.on('to-page', (_e, msg: unknown) => window.postMessage(msg, location.origin));
}
