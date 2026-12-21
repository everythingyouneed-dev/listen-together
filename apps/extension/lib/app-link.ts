/**
 * Shares the Spotify connection (Client ID and login) with the Listen
 * Together desktop app on the same computer, in both directions: log in on
 * one side and the other one is logged in too.
 *
 * The app answers on http://127.0.0.1:43821/lt/spotify, only to browser
 * extensions (see apps/desktop/src/main.ts). The extension needs the optional
 * permission for 127.0.0.1, which the user grants once in Settings. The app
 * never calls the extension: the extension pulls and pushes, and the side
 * that changed last (SPOTIFY_SYNC_KEY) wins.
 *
 * Extension only: in the app (no permissions API) all of this stays off.
 */
import { browser } from 'wxt/browser';
import { SPOTIFY_SYNC_KEY } from './settings';
import { applySpotifyShare, onBeforeSpotifyRefresh, readSpotifyShare, type SpotifyShare } from './spotify-auth';

export const APP_LINK_ORIGIN = 'http://127.0.0.1/*';
const ENDPOINT = 'http://127.0.0.1:43821/lt/spotify';
/** The app only answers requests with this header: web pages cannot send it without the app's consent (CORS). */
const HEADERS = { 'X-Listen-Together': '1' };

export interface AppLinkInfo {
  /** False in the app itself. */
  supported: boolean;
  permitted: boolean;
  /** The app answered just now. */
  reachable: boolean;
}

const supported = () => typeof browser.permissions?.contains === 'function';

async function permitted(): Promise<boolean> {
  if (!supported()) return false;
  try {
    return await browser.permissions.contains({ origins: [APP_LINK_ORIGIN] });
  } catch {
    return false;
  }
}

/** The app's side, or undefined when no app answers. */
async function fetchShare(): Promise<SpotifyShare | undefined> {
  try {
    const res = await fetch(ENDPOINT, { headers: HEADERS, signal: AbortSignal.timeout(1500) });
    if (!res.ok) return undefined;
    return (await res.json()) as SpotifyShare;
  } catch {
    return undefined;
  }
}

async function pushShare(share: SpotifyShare): Promise<void> {
  try {
    await fetch(ENDPOINT, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify(share),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // The app went away: the next round tries again.
  }
}

let running: Promise<boolean> | null = null;

/** One round of syncing. True when the app answered. */
export function syncWithApp(): Promise<boolean> {
  running ??= (async () => {
    if (!(await permitted())) return false;
    const theirs = await fetchShare();
    if (!theirs) return false;
    if (await applySpotifyShare(theirs)) return true;
    const mine = await readSpotifyShare();
    if (mine.at > (theirs.at ?? 0)) await pushShare(mine);
    return true;
  })().finally(() => (running = null));
  return running;
}

export async function appLinkInfo(): Promise<AppLinkInfo> {
  if (!supported()) return { supported: false, permitted: false, reachable: false };
  const p = await permitted();
  return { supported: true, permitted: p, reachable: p && (await syncWithApp()) };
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
  browser.permissions.onAdded?.addListener(() => void syncWithApp());
  // The app may change it too (log in there): look now and then while the background runs.
  setInterval(() => void syncWithApp(), 60_000);
}
