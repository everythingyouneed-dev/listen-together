/** Desktop: talks to the Electron main process through the preload (apps/desktop/src/preload.ts). */
import type { AppUpdate, Native, PlayerEvent, PlayerKind } from './types';

export interface ElectronBridge {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, cb: (...args: unknown[]) => void): void;
}

declare global {
  interface Window {
    ltElectron?: ElectronBridge;
  }
}

interface Info {
  version: string;
  redirectUri: string;
  os: Native['os'];
}

export async function electronNative(bridge: ElectronBridge): Promise<Native> {
  const info = await bridge.invoke<Info>('info');
  return {
    platform: 'electron',
    os: info.os,
    version: info.version,
    redirectUri: info.redirectUri,
    hasPlayers: true,
    init: () => bridge.invoke('ready'),
    openPlayer: (kind, url) => bridge.invoke('player:open', kind, url),
    sendToPlayer: (kind, msg) => bridge.send('player:send', kind, msg),
    onPlayerEvent: (cb) => bridge.on('player:event', (kind, ev) => cb(kind as PlayerKind, ev as PlayerEvent)),
    setLayout: (kind, rect) => bridge.send('player:layout', kind, rect),
    playerBack: (kind) => bridge.invoke<boolean>('player:back', kind),
    openExternal: (url) => bridge.send('open-external', url),
    openSpotifyApp: (trackId) => bridge.send('spotify:open', trackId),
    authFlow: (url) => bridge.invoke<string | null>('auth', url),
    setJamActive: (active, text) => bridge.send('jam-active', active, text),
    onDeepLink: (cb) => bridge.on('deep-link', (url) => cb(String(url))),
    onBack: () => {},
    minimize: () => bridge.send('minimize'),
    onUpdate: (cb) => bridge.on('update', (u) => cb(u as AppUpdate)),
    installUpdate: () => bridge.send('update:install'),
    onShareRequest: (handler) =>
      bridge.on('share:request', (id, op, body) => {
        void handler(op as 'get' | 'put', body)
          .catch(() => undefined)
          .then((value) => bridge.send('share:reply', id, value));
      }),
  };
}
