import { browser } from 'wxt/browser';
import type { Settings } from './messages';

const KEY = 'settings';
/**
 * When the Spotify connection (Client ID or login) last changed on purpose.
 * The extension and the desktop app on the same computer share the connection
 * (see app-link.ts): the newer side wins.
 */
export const SPOTIFY_SYNC_KEY = 'spotifySyncAt';

export function defaultSettings(): Settings {
  return {
    name: `Listener ${Math.floor(100 + Math.random() * 900)}`,
    platform: 'ytmusic',
    spotifyClientId: '',
  };
}

export async function loadSettings(): Promise<Settings> {
  const raw = (await browser.storage.local.get(KEY))[KEY] as Partial<Settings> | undefined;
  if (raw?.name) return { ...defaultSettings(), ...raw };
  const s = defaultSettings();
  await browser.storage.local.set({ [KEY]: s });
  return s;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const old = await loadSettings();
  const s = { ...old, ...patch };
  const items: Record<string, unknown> = { [KEY]: s };
  if (s.spotifyClientId !== old.spotifyClientId) items[SPOTIFY_SYNC_KEY] = Date.now();
  await browser.storage.local.set(items);
  return s;
}

export const SETTINGS_KEY = KEY;
