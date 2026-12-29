/**
 * Shares the Spotify connection (Client ID and login) with the Listen
 * Together desktop app on the same computer, in both directions: log in on
 * one side and the other one is logged in too.
 *
 * The app answers on http://127.0.0.1:43821, only to an extension the person
 * linked (see apps/desktop/src/link-server.ts). Linking: Settings asks for the
 * optional permission for 127.0.0.1, we make a key and show a code, and the app
 * asks the person if it is the same one. The app never calls the extension: the
 * extension pulls and pushes, and the side that changed last (SPOTIFY_SYNC_KEY)
 * wins.
 *
 * Extension only: in the app (no permissions API) all of this stays off.
 */
import { browser } from 'wxt/browser';
import { toBase64Url } from '@lt/core';
import { SPOTIFY_SYNC_KEY } from './settings';
import { applySpotifyShare, onBeforeSpotifyRefresh, readSpotifyShare, type SpotifyShare } from './spotify-auth';

export const APP_LINK_ORIGIN = 'http://127.0.0.1/*';
const APP = 'http://127.0.0.1:43821/lt/';
/** Our key for the app. Only this browser and the app know it. */
const KEY = 'appLinkKey';

/**
 * unlinked: not linked yet, or the app does not know us (anymore). asking: the app shows its question. linked: shared just now.
 * offline: linked before, and the app is not running.
 */
export type AppLinkState = 'unlinked' | 'asking' | 'linked' | 'offline';
export interface AppLinkInfo {
  /** False in the app itself. */
  supported: boolean;
  state: AppLinkState;
}
/** ok: the app asks now. old: the app has to be updated first. busy: the app just heard a no, or is asking something. */
export type AppLinkStart = { ok: true; code: string } | { ok: false; why: 'offline' | 'old' | 'busy' };

const supported = () => typeof browser.permissions?.contains === 'function';

async function permitted(): Promise<boolean> {
  if (!supported()) return false;
  try {
    return await browser.permissions.contains({ origins: [APP_LINK_ORIGIN] });
  } catch {
    return false;
  }
}

const readKey = async () => (await browser.storage.local.get(KEY))[KEY] as string | undefined;

/** null: no app answers. The header: web pages cannot send it without the app's consent (CORS). */
async function call(path: 'pair' | 'spotify', key: string, body?: unknown): Promise<Response | null> {
  try {
    return await fetch(APP + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Listen-Together': key, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    return null;
  }
}

/** Asks the app to link. The person answers there; syncWithApp() tells how it went. */
export async function linkWithApp(): Promise<AppLinkStart> {
  const key = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const code = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 9000));
  const res = await call('pair', key, { key, code });
  if (!res) return { ok: false, why: 'offline' };
  if (res.status !== 202) return { ok: false, why: res.status === 404 ? 'old' : 'busy' };
  await browser.storage.local.set({ [KEY]: key });
  return { ok: true, code };
}

let running: Promise<AppLinkState> | null = null;

/** One round of syncing. */
export function syncWithApp(): Promise<AppLinkState> {
  running ??= (async (): Promise<AppLinkState> => {
    const key = await readKey();
    if (!key || !(await permitted())) return 'unlinked';
    const res = await call('spotify', key);
    if (res?.status === 409) return 'asking';
    if (res?.status === 401) {
      // Refused, or unlinked in the app. Not when there is a newer key in the meantime.
      if ((await readKey()) === key) await browser.storage.local.remove(KEY);
      return 'unlinked';
    }
    if (!res?.ok) return 'offline';
    const theirs = (await res.json().catch(() => null)) as SpotifyShare | null;
    if (!theirs) return 'offline';
    if (await applySpotifyShare(theirs)) return 'linked';
    const mine = await readSpotifyShare();
    if (mine.at > (theirs.at ?? 0)) await call('spotify', key, mine);
    return 'linked';
  })().finally(() => (running = null));
  return running;
}

export async function appLinkInfo(): Promise<AppLinkInfo> {
  return supported() ? { supported: true, state: await syncWithApp() } : { supported: false, state: 'unlinked' };
}

/** Background only. */
export function startAppLink(): void {
  if (!supported()) return;
  // Before refreshing a token, take the app's when it is newer (it may have refreshed already).
  onBeforeSpotifyRefresh(syncWithApp);
  void syncWithApp();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SPOTIFY_SYNC_KEY in changes) void syncWithApp();
  });
  // The app may change it too (log in there): look now and then while the background runs.
  setInterval(() => void syncWithApp(), 60_000);
}
