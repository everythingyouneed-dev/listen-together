/**
 * Android: the LtNative Capacitor plugin (apps/android/android/app/src/main/
 * java/.../LtNativePlugin.java) runs the players in their own WebViews and the
 * foreground service that keeps a jam alive in the background. Logins and web
 * pages open in a Custom Tab (@capacitor/browser).
 *
 * Updates: the app looks at the latest GitHub Release now and then. When it
 * has a newer APK, the app offers it; on request LtNative downloads it and
 * hands it to Android's installer, which only accepts it when it is signed
 * with the same key as the installed app.
 */
import { registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import type { AppUpdate, Native, PlayerEvent, PlayerKind, Rect } from './types';

interface LtNativePlugin {
  openPlayer(o: { kind: PlayerKind; url?: string; script: string }): Promise<void>;
  send(o: { kind: PlayerKind; message: string }): Promise<void>;
  setLayout(o: { kind: PlayerKind | null; rect: Rect | null }): Promise<void>;
  back(o: { kind: PlayerKind }): Promise<{ handled: boolean }>;
  setJamActive(o: { active: boolean; text: string }): Promise<void>;
  openSpotify(o: { trackId?: string }): Promise<void>;
  openPlayers(): Promise<{ kinds: PlayerKind[] }>;
  addListener(event: 'player', cb: (e: { kind: PlayerKind; type: string; data?: string; url?: string }) => void): Promise<unknown>;
  addListener(event: 'updateProgress', cb: (e: { progress: number }) => void): Promise<unknown>;
  /** Downloads the APK and opens Android's installer. 'permission': the user must allow installing apps from this app first. */
  installUpdate(o: { url: string }): Promise<{ status: 'installing' | 'permission' }>;
}

const LtNative = registerPlugin<LtNativePlugin>('LtNative');

const REDIRECT = 'listentogether://spotify';
const LATEST_RELEASE = 'https://api.github.com/repos/klaasvm/listen-together/releases/latest';
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;

/** a > b for versions like 1.2.3. */
function newer(a: string, b: string): boolean {
  const pa = a.split('-')[0]!.split('.').map(Number);
  const pb = b.split('-')[0]!.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

/** Offers the APK of a newer GitHub Release. */
function androidUpdates(current: string) {
  let update: AppUpdate | null = null;
  let apkUrl = '';
  const cbs: ((u: AppUpdate) => void)[] = [];
  const emit = (u: AppUpdate) => {
    update = u;
    cbs.forEach((cb) => cb(u));
  };

  async function check() {
    if (update && update.state !== 'available') return; // busy with one already
    try {
      const res = await fetch(LATEST_RELEASE, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) return;
      const rel = (await res.json()) as { tag_name?: string; assets?: { name: string; browser_download_url: string }[] };
      const version = String(rel.tag_name ?? '').replace(/^v/, '');
      const apk = rel.assets?.find((a) => a.name.endsWith('-android.apk'));
      if (!apk || !newer(version, current)) return;
      apkUrl = apk.browser_download_url;
      if (update?.version !== version) emit({ version, state: 'available' });
    } catch {
      // Offline: next time.
    }
  }
  setTimeout(() => void check(), 15_000);
  setInterval(() => void check(), UPDATE_EVERY_MS);
  void App.addListener('resume', () => void check());
  void LtNative.addListener('updateProgress', ({ progress }) => {
    if (update) emit({ version: update.version, state: 'downloading', progress });
  });

  return {
    onUpdate(cb: (u: AppUpdate) => void) {
      cbs.push(cb);
      if (update) cb(update);
    },
    async install() {
      if (!update || !apkUrl || update.state === 'downloading') return;
      const { version } = update;
      emit({ version, state: 'downloading' });
      try {
        const { status } = await LtNative.installUpdate({ url: apkUrl });
        // Installing: Android shows its dialog. Should the user cancel it, the offer stays.
        emit({ version, state: status === 'permission' ? 'permission' : 'available' });
      } catch {
        emit({ version, state: 'failed' });
      }
    },
  };
}

export async function androidNative(): Promise<Native> {
  const info = await App.getInfo();
  let script: Promise<string> | null = null;
  const playerScript = () => (script ??= fetch('./player.js').then((r) => r.text()));

  let pendingAuth: ((url: string | null) => void) | null = null;
  const deepLinkCbs: ((url: string) => void)[] = [];
  const launch = await App.getLaunchUrl();
  const updates = androidUpdates(info.version);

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
    onUpdate: (cb) => updates.onUpdate(cb),
    installUpdate: () => void updates.install(),
  };
  return native;
}
