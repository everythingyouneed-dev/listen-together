/**
 * Spotify login with OAuth Authorization Code + PKCE, fully client-side
 * (no backend). Runs in the background script, which has the identity API.
 */
import { browser } from 'wxt/browser';
import { toBase64Url } from '@lt/core';
import { loadSettings, SETTINGS_KEY, SPOTIFY_SYNC_KEY } from './settings';

const TOKEN_KEY = 'spotifyToken';
/**
 * The redirect URIs of the Listen Together apps (desktop: a loopback address
 * its login window catches; Android: the app's own link scheme). The
 * dashboard helper adds them next to the extension's own one, so one Spotify
 * app works everywhere.
 */
export const APP_REDIRECT_URIS = ['http://127.0.0.1:43821/spotify', 'listentogether://spotify'];
const SCOPES = ['user-read-private', 'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing'];

interface StoredToken {
  access: string;
  refresh: string;
  expiresAt: number;
  clientId: string;
  account?: SpotifyAccount;
}

export interface SpotifyAccount {
  name: string;
  premium: boolean;
}

export interface SpotifyInfo {
  redirectUri: string;
  connected: boolean;
  account?: SpotifyAccount;
}

/** Accepts a bare Client ID or any text containing one (e.g. the dashboard URL of the app). */
export function parseClientId(input: string): string | null {
  const m = input.trim().match(/(?:^|[^0-9a-f])([0-9a-f]{32})(?![0-9a-f])/i);
  return m ? m[1]!.toLowerCase() : null;
}

/** Background only (content scripts have no identity API). */
export async function spotifyInfo(): Promise<SpotifyInfo> {
  const t = (await browser.storage.local.get(TOKEN_KEY))[TOKEN_KEY] as StoredToken | undefined;
  const connected = await spotifyConnected();
  return { redirectUri: spotifyRedirectUri(), connected, account: connected ? t?.account : undefined };
}

async function fetchAccount(access: string): Promise<SpotifyAccount | undefined> {
  try {
    const res = await fetch('https://api.spotify.com/v1/me', { headers: { Authorization: `Bearer ${access}` } });
    if (!res.ok) return undefined;
    const me = (await res.json()) as { display_name?: string; id?: string; product?: string };
    return { name: me.display_name || me.id || 'Spotify', premium: me.product === 'premium' };
  } catch {
    return undefined;
  }
}

export function spotifyRedirectUri(): string {
  return browser.identity.getRedirectURL('spotify');
}

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

async function tokenRequest(body: Record<string, string>): Promise<StoredToken> {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !j.access_token) throw new Error(j.error_description || j.error || `Spotify token error ${res.status}`);
  return {
    access: j.access_token,
    refresh: j.refresh_token ?? body.refresh_token ?? '',
    expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
    clientId: body.client_id!,
  };
}

export async function spotifyLogin(): Promise<void> {
  const { spotifyClientId } = await loadSettings();
  if (!spotifyClientId) throw new Error('no-client-id');
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(48)));
  const state = toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
  const redirect = spotifyRedirectUri();
  const url = new URL('https://accounts.spotify.com/authorize');
  url.search = new URLSearchParams({
    client_id: spotifyClientId,
    response_type: 'code',
    redirect_uri: redirect,
    code_challenge_method: 'S256',
    code_challenge: toBase64Url(await sha256(verifier)),
    scope: SCOPES.join(' '),
    state,
  }).toString();

  const result = await browser.identity.launchWebAuthFlow({ url: url.toString(), interactive: true });
  if (!result) throw new Error('login-cancelled');
  const params = new URL(result).searchParams;
  if (params.get('state') !== state) throw new Error('state-mismatch');
  const code = params.get('code');
  if (!code) throw new Error(params.get('error') || 'login-failed');

  const token = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    client_id: spotifyClientId,
    code_verifier: verifier,
  });
  token.account = await fetchAccount(token.access);
  await browser.storage.local.set({ [TOKEN_KEY]: token, [SPOTIFY_SYNC_KEY]: Date.now() });
}

/** The user disconnects: shared with the app (see app-link.ts). */
export async function spotifyLogout(): Promise<void> {
  await browser.storage.local.remove(TOKEN_KEY);
  await browser.storage.local.set({ [SPOTIFY_SYNC_KEY]: Date.now() });
}

export async function spotifyConnected(): Promise<boolean> {
  const t = (await browser.storage.local.get(TOKEN_KEY))[TOKEN_KEY] as StoredToken | undefined;
  const { spotifyClientId } = await loadSettings();
  return !!t && t.clientId === spotifyClientId;
}

let refreshing: Promise<StoredToken> | null = null;
/** Runs before a refresh: the app link may have a fresher token (the other side refreshed already). */
let beforeRefresh: (() => Promise<unknown>) | null = null;
export function onBeforeSpotifyRefresh(fn: () => Promise<unknown>) {
  beforeRefresh = fn;
}

const readToken = async () => (await browser.storage.local.get(TOKEN_KEY))[TOKEN_KEY] as StoredToken | undefined;

/** A valid access token, refreshed when needed; null when not logged in. */
export async function spotifyToken(): Promise<string | null> {
  let t = await readToken();
  if (t && Date.now() < t.expiresAt - 60_000) return t.access;
  if (beforeRefresh) {
    await beforeRefresh().catch(() => {});
    t = await readToken();
    if (t && Date.now() < t.expiresAt - 60_000) return t.access;
  }
  if (!t) return null;
  try {
    refreshing ??= tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: t.clientId });
    const fresh = await refreshing;
    fresh.account = t.account;
    // Spotify hands out a new refresh token: the linked side needs it too.
    await browser.storage.local.set({ [TOKEN_KEY]: fresh, [SPOTIFY_SYNC_KEY]: Date.now() });
    return fresh.access;
  } catch {
    // Not a choice of the user: not shared, so a fresher token on the linked side can still come back.
    await browser.storage.local.remove(TOKEN_KEY);
    return null;
  } finally {
    refreshing = null;
  }
}

/** The Spotify connection as the extension and the desktop app share it (see app-link.ts). */
export interface SpotifyShare {
  clientId: string;
  token: StoredToken | null;
  /** When it last changed on purpose (ms); 0 = never set up. */
  at: number;
}

export async function readSpotifyShare(): Promise<SpotifyShare> {
  const got = await browser.storage.local.get([TOKEN_KEY, SPOTIFY_SYNC_KEY]);
  const { spotifyClientId } = await loadSettings();
  const token = (got[TOKEN_KEY] as StoredToken | undefined) ?? null;
  // Set up before sharing existed: older than anything, newer than nothing.
  const at = (got[SPOTIFY_SYNC_KEY] as number | undefined) ?? (spotifyClientId || token ? 1 : 0);
  return { clientId: spotifyClientId, token, at };
}

function validShare(s: unknown): s is SpotifyShare {
  const v = s as SpotifyShare | null;
  // A moment in the future would win from everything that comes after it.
  if (!v || !(v.at <= Date.now() + 5 * 60_000) || typeof v.clientId !== 'string') return false;
  if (v.clientId && !/^[0-9a-f]{32}$/.test(v.clientId)) return false;
  if (v.token === null) return true;
  const t = v.token;
  return !!t && typeof t.access === 'string' && typeof t.refresh === 'string' && typeof t.expiresAt === 'number' && t.clientId === v.clientId;
}

/** Takes over the other side's connection when it is newer. True when something changed. */
export async function applySpotifyShare(incoming: unknown): Promise<boolean> {
  if (!validShare(incoming)) return false;
  const mine = await readSpotifyShare();
  if (incoming.at <= mine.at) return false;
  const settings = await loadSettings();
  const items: Record<string, unknown> = { [SPOTIFY_SYNC_KEY]: incoming.at };
  if (settings.spotifyClientId !== incoming.clientId) items[SETTINGS_KEY] = { ...settings, spotifyClientId: incoming.clientId };
  if (incoming.token) {
    const { access, refresh, expiresAt, clientId, account } = incoming.token;
    const acc = account && typeof account.name === 'string' ? { name: account.name, premium: account.premium === true } : undefined;
    items[TOKEN_KEY] = { access, refresh, expiresAt, clientId, account: acc };
  } else await browser.storage.local.remove(TOKEN_KEY);
  await browser.storage.local.set(items);
  return true;
}

export const SPOTIFY_TOKEN_KEY = TOKEN_KEY;
/** Timestamp of the last "Open Spotify Developer" click: only then may the dashboard helper take over a Client ID by itself. */
export const SPOTIFY_SETUP_KEY = 'spotifySetupStarted';
