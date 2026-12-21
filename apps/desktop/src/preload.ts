/** Preload of the app window: the narrow bridge to the main process that apps/app/src/native/electron.ts uses. */
import { contextBridge, ipcRenderer } from 'electron';

const INVOKE = new Set(['info', 'ready', 'player:open', 'player:back', 'auth']);
const SEND = new Set(['player:send', 'player:layout', 'open-external', 'spotify:open', 'jam-active', 'minimize', 'share:reply', 'update:install']);
const ON = new Set(['player:event', 'deep-link', 'share:request', 'update']);

contextBridge.exposeInMainWorld('ltElectron', {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!INVOKE.has(channel)) throw new Error(`channel ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
  send: (channel: string, ...args: unknown[]) => {
    if (!SEND.has(channel)) throw new Error(`channel ${channel}`);
    ipcRenderer.send(channel, ...args);
  },
  on: (channel: string, cb: (...args: unknown[]) => void) => {
    if (!ON.has(channel)) throw new Error(`channel ${channel}`);
    ipcRenderer.on(channel, (_e, ...args) => cb(...args));
  },
});
