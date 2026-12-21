/**
 * Android: the LtNative Capacitor plugin (apps/android/android/app/src/main/
 * java/.../LtNativePlugin.java) runs the players in their own WebViews and the
 * foreground service that keeps a jam alive in the background. Logins and web
 * pages open in a Custom Tab (@capacitor/browser).
 */
import { registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import type { Native, PlayerEvent, PlayerKind, Rect } from './types';

interface LtNativePlugin {
  openPlayer(o: { kind: PlayerKind; url?: string; script: string }): Promise<void>;
  send(o: { kind: PlayerKind; message: string }): Promise<void>;
  setLayout(o: { kind: PlayerKind | null; rect: Rect | null }): Promise<void>;
  back(o: { kind: PlayerKind }): Promise<{ handled: boolean }>;
  setJamActive(o: { active: boolean; text: string }): Promise<void>;
  openSpotify(o: { trackId?: string }): Promise<void>;
  openPlayers(): Promise<{ kinds: PlayerKind[] }>;
  addListener(event: 'player', cb: (e: { kind: PlayerKind; type: string; data?: string; url?: string }) => void): Promise<unknown>;
}

const LtNative = registerPlugin<LtNativePlugin>('LtNative');

const REDIRECT = 'listentogether://spotify';

export async function androidNative(): Promise<Native> {
  const info = await App.getInfo();
  let script: Promise<string> | null = null;
  const playerScript = () => (script ??= fetch('./player.js').then((r) => r.text()));

  let pendingAuth: ((url: string | null) => void) | null = null;
  const deepLinkCbs: ((url: string) => void)[] = [];
  const launch = await App.getLaunchUrl();

  void App.addListener('appUrlOpen', ({ url }) => {
    if (url.startsWith(REDIRECT) && pendingAuth) {
      pendingAuth(url);
      pendingAuth = null;
      void Browser.close().catch(() => {});
      return;
    }
    deepLinkCbs.forEach((cb) => cb(url));
  });
  void Browser.addListener('browserFinished', () => {
    // The user closed the Custom Tab. The redirect may still be on its way, so wait a moment.
    setTimeout(() => {
      pendingAuth?.(null);
      pendingAuth = null;
    }, 1500);
  });

  const native: Native = {
    platform: 'android',
    os: 'android',
    version: info.version,
    redirectUri: REDIRECT,
    hasPlayers: true,
    async init() {
      // Players that run already (the page was reloaded): openPlayer on a running player only reports it as open.
      const { kinds } = await LtNative.openPlayers();
      for (const k of kinds) await native.openPlayer(k);
      if (launch?.url && !launch.url.startsWith(REDIRECT)) setTimeout(() => deepLinkCbs.forEach((cb) => cb(launch.url)), 0);
    },
    async openPlayer(kind, url) {
      await LtNative.openPlayer({ kind, url, script: await playerScript() });
    },
    sendToPlayer(kind, msg) {
      void LtNative.send({ kind, message: JSON.stringify(msg) });
    },
    onPlayerEvent(cb) {
      void LtNative.addListener('player', (e) => {
        let ev: PlayerEvent | null = null;
        if (e.type === 'message') {
          try {
            ev = { type: 'message', data: JSON.parse(e.data ?? 'null') };
          } catch {
            return;
          }
        } else if (e.type === 'opened') ev = { type: 'opened' };
        else if (e.type === 'loaded') ev = { type: 'loaded', url: e.url ?? '' };
        if (ev) cb(e.kind, ev);
      });
    },
    setLayout(kind, rect) {
      void LtNative.setLayout({ kind, rect });
    },
    async playerBack(kind) {
      return (await LtNative.back({ kind })).handled;
    },
    openSpotifyApp(trackId) {
      void LtNative.openSpotify({ trackId });
    },
    openExternal(url) {
      void Browser.open({ url });
    },
    authFlow(url) {
      pendingAuth?.(null);
      return new Promise((resolve) => {
        pendingAuth = resolve;
        void Browser.open({ url, presentationStyle: 'popover' });
      });
    },
    setJamActive(active, text) {
      void LtNative.setJamActive({ active, text });
    },
    onDeepLink(cb) {
      deepLinkCbs.push(cb);
    },
    onBack(cb) {
      void App.addListener('backButton', () => cb());
    },
    minimize() {
      void App.minimizeApp();
    },
  };
  return native;
}
