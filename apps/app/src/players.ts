/**
 * The players, seen by the extension code as browser tabs: tab 1 is YouTube
 * Music (embedded in the app), tab 2 is the user's own Spotify app when the
 * platform controls it directly (Linux). This module does what the
 * extension's content scripts do (ytmusic.content.ts, spotify.content.ts, and
 * connectBridge in lib/page-ui.ts): relay between the jam engine and the
 * bridge of each player.
 *
 * "Open Spotify" (open.spotify.com in the extension) starts the Spotify app.
 * Without direct control the engine uses the Spotify Web API (the extension's
 * SpotifyAdapter), which controls that app through Spotify.
 */
import type { EngineView, Track } from '@lt/core';
import type { TabRequest, YtCandidate, YtReport } from '@/lib/messages';
import { toEngine } from '@/lib/rpc';
import { errorText, t } from '@/lib/i18n';
import { at } from './i18n';
import { native, type PlayerKind } from './native';
import type { MediaButton } from './native/types';
import { Phone } from './phone';
import { dispatch } from './shim/browser';

export const TAB_ID: Record<PlayerKind, number> = { yt: 1, sp: 2 };
export const HOME: Record<PlayerKind, string> = { yt: 'https://music.youtube.com/', sp: 'https://open.spotify.com/' };
const kindOfTab = (id: number): PlayerKind | null => (id === 1 ? 'yt' : id === 2 ? 'sp' : null);
export function kindOfUrl(url: string): PlayerKind | null {
  try {
    const host = new URL(url).host;
    return host === 'music.youtube.com' ? 'yt' : host === 'open.spotify.com' ? 'sp' : null;
  } catch {
    return null;
  }
}

/** What the app shell listens to. */
export const playerEvents = {
  /** The set of open players changed. */
  onOpen: new Set<(open: ReadonlySet<PlayerKind>) => void>(),
  /** Something asked to show a player (e.g. "Open YouTube Music" in the jam). */
  onShow: new Set<(kind: PlayerKind) => void>(),
  onToast: new Set<(text: string) => void>(),
  /** A jam started or ended. */
  onJam: new Set<(active: boolean) => void>(),
  /** What YouTube Music plays, also without a jam. */
  onReport: new Set<(report: YtReport) => void>(),
  /** The jam plays in the YouTube Music app of the phone, or not anymore. */
  onPhone: new Set<(app: string) => void>(),
};

const open = new Set<PlayerKind>();
export const openPlayers = (): ReadonlySet<PlayerKind> => open;

function markOpen(kind: PlayerKind) {
  if (open.has(kind)) return;
  open.add(kind);
  playerEvents.onOpen.forEach((cb) => cb(open));
}

function markClosed(kind: PlayerKind) {
  if (!open.delete(kind)) return;
  playerEvents.onOpen.forEach((cb) => cb(open));
}

/** Track id of an open.spotify.com/track/… link. */
function spotifyTrackId(url?: string): string | undefined {
  return url?.match(/open\.spotify\.com\/track\/([A-Za-z0-9]{22})/)?.[1];
}

let nextId = 1;
const waiting = new Map<number, (v: { result: unknown; error?: string }) => void>();

interface BridgeMessage {
  source?: string;
  type?: string;
  id?: number;
  result?: unknown;
  error?: string;
  [k: string]: unknown;
}

/** Request/reply to the page bridge, like connectBridge().call in the extension. */
function call(kind: PlayerKind, cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<unknown> {
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ error: `${kind}-timeout` });
    }, timeoutMs);
    waiting.set(id, ({ result, error }) => {
      clearTimeout(timer);
      resolve(error ? { error } : result);
    });
    native().sendToPlayer(kind, { source: 'lt-content', id, cmd, ...args });
  });
}

function tell(kind: PlayerKind, cmd: string, args: Record<string, unknown> = {}) {
  native().sendToPlayer(kind, { source: 'lt-content', id: 0, cmd, ...args });
}

// ---- the YouTube Music app of the phone (see phone.ts)
const APP_KEY = 'lt-music-app';
let phoneApp = '';
/** The package name of the app that plays, or ''. */
export const usedApp = (): string => phoneApp;
/** Swiping starts another song every few seconds. That is what our own player is for. */
const onPhone = () => !!phoneApp && !lastView?.solo;
const phone = new Phone({
  start: (way, song) => {
    if (way === 'ask') playerEvents.onToast.forEach((cb) => cb(at('phAsk')));
    return native().music?.start(way, song) ?? Promise.resolve(false);
  },
  press: (cmd, positionMs) => native().music?.press(cmd, positionMs),
  search: async (query) => {
    const r = await call('yt', 'search', { query });
    if (!Array.isArray(r)) throw new Error('ytmusic-not-ready');
    return r as YtCandidate[];
  },
  trackOf: (id) => [lastView?.state?.playback.track, ...(lastView?.state?.queue ?? []).map((q) => q.track)].find((x) => x?.ids.ytmusic === id) ?? undefined,
  report: (report) => void (onPhone() && dispatch({ to: 'engine', type: 'ytReport', report }, { tab: { id: TAB_ID.yt } })),
});
export const phoneState = () => phone.state;
let ticking: ReturnType<typeof setInterval> | undefined;
/** The jam plays in this app from now on. '': in our own player again. */
export async function usePhoneApp(app: string) {
  const m = native().music;
  if (!m) return;
  phoneApp = app;
  if (app) localStorage.setItem(APP_KEY, app); else localStorage.removeItem(APP_KEY);
  phone.reset();
  clearInterval(ticking);
  await m.use(app || null);
  if (app) {
    // Songs are looked up in the page, so it has to be there. It stays silent.
    await showPlayer('yt', undefined, false);
    tell('yt', 'pause');
    ticking = setInterval(() => phone.tell(), 1000);
  }
  playerEvents.onPhone.forEach((cb) => cb(app));
}

/** A button of the system while there is no jam: straight to YouTube Music. */
export function press(b: MediaButton) {
  if (onPhone()) native().music?.press(b.action, b.positionMs);
  else if (open.has('yt')) tell('yt', b.action, { positionMs: b.positionMs ?? 0 });
}

/** The YT Music bridge routes its own queue/next buttons to the jam while one runs. */
let jamState = { inJam: false, queueLength: 0 };
let lastView: EngineView | null = null;

function onBridge(kind: PlayerKind, d: BridgeMessage) {
  if (d?.source !== 'lt-bridge') return;
  if (d.type === 'reply' && d.id != null) {
    waiting.get(d.id)?.({ result: d.result, error: d.error });
    waiting.delete(d.id);
  } else if (d.type === 'report' && d.report) {
    if (kind === 'yt' && onPhone()) {
      // Two players at once: the page is only here to look songs up.
      if ((d.report as YtReport).playing) tell('yt', 'pause');
      return;
    }
    if (kind === 'yt') playerEvents.onReport.forEach((cb) => cb(d.report as YtReport));
    void dispatch({ to: 'engine', type: kind === 'yt' ? 'ytReport' : 'spReport', report: d.report as YtReport }, { tab: { id: TAB_ID[kind] } });
  } else if (d.type === 'ready' && kind === 'yt') {
    tell('yt', 'jamState', jamState);
  } else if (d.type === 'native' && kind === 'yt') {
    void onNative(d);
  }
}

/** YT Music's own "add to queue" / next / previous while in a jam (see ytmusic.content.ts). */
async function onNative(d: BridgeMessage) {
  const c = d.candidate as YtCandidate | undefined;
  if (d.action === 'queueAdd' && c) {
    const track: Track = {
      key: `ytmusic:${c.id}`,
      title: c.title,
      artists: c.artists,
      album: c.album,
      durationMs: c.durationMs ?? 0,
      artwork: c.artwork,
      ids: { ytmusic: c.id },
    };
    const before = lastView?.error;
    const v = await toEngine<EngineView>({ type: 'userQueued', track, next: !!d.next });
    const text = v?.error && v.error !== before ? errorText(v.error) : `${t('addedToJam')}: ${c.title}`;
    playerEvents.onToast.forEach((cb) => cb(text));
  } else if (d.action === 'next' || d.action === 'prev') {
    await toEngine({ type: 'dispatch', action: { type: d.action } });
  }
}

/** Starts relaying. Call after loadNative(). */
export function startPlayers() {
  native().music?.onState((s) => phone.hear(s));
  native().onPlayerEvent((kind, ev) => {
    if (ev.type === 'opened') markOpen(kind);
    else if (ev.type === 'closed') markClosed(kind);
    else if (ev.type === 'loaded') {
      markOpen(kind);
      if (kind === 'yt') tell('yt', 'jamState', jamState);
    } else if (ev.type === 'message') onBridge(kind, ev.data as BridgeMessage);
  });

}

/** Called with each engine view (see main.ts). */
export function onEngineView(view: EngineView) {
  lastView = view;
  const inJam = view.phase !== 'idle' && view.phase !== 'ended';
  const next = { inJam, queueLength: view.state?.queue.length ?? 0 };
  if (next.inJam !== jamState.inJam || next.queueLength !== jamState.queueLength) {
    jamState = next;
    if (open.has('yt')) tell('yt', 'jamState', jamState);
  }
}

const OPEN_KEY = 'lt-open-players';
const remembered = (): PlayerKind[] => {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as PlayerKind[];
  } catch {
    return [];
  }
};
function remember(kind: PlayerKind) {
  localStorage.setItem(OPEN_KEY, JSON.stringify([...new Set([...remembered(), kind])]));
}

/**
 * At startup: reopen one player the user had, the one of the service they
 * listened on last. Not both: the engine follows whichever site reports
 * music first, and a site that is still loading would lose that race.
 */
export async function restorePlayers(platform: 'ytmusic' | 'spotify' | undefined) {
  const app = localStorage.getItem(APP_KEY);
  if (app && native().music && platform !== 'spotify') return usePhoneApp(app);
  // Spotify plays in its own app: only YouTube Music has a player to reopen,
  // and not when the user listens on Spotify (see above).
  if (open.has('yt') || platform === 'spotify' || !remembered().includes('yt')) return;
  await native().openPlayer('yt');
}

/** Shows a player: YouTube Music in the app, or starts the Spotify app. */
export async function showPlayer(kind: PlayerKind, url?: string, front = true) {
  if (kind === 'sp') {
    native().openSpotifyApp(spotifyTrackId(url));
  } else {
    remember(kind);
    const app = localStorage.getItem(APP_KEY);
    if (front && app && !phoneApp && native().music) await usePhoneApp(app);
    if (!open.has(kind) || url) await native().openPlayer(kind, url);
    markOpen(kind);
  }
  if (front) playerEvents.onShow.forEach((cb) => cb(kind));
}

/** browser.tabs for the extension code. */
export const tabs = {
  async query(q: { url?: string | string[] }): Promise<{ id: number; url: string }[]> {
    const urls = q.url == null ? [] : Array.isArray(q.url) ? q.url : [q.url];
    const kinds = urls.length ? urls.map((u) => kindOfUrl(u.replace('*', ''))) : (['yt', 'sp'] as PlayerKind[]);
    return kinds.filter((k): k is PlayerKind => !!k && open.has(k)).map((k) => ({ id: TAB_ID[k], url: HOME[k] }));
  },
  async create(o: { url?: string; active?: boolean }): Promise<{ id: number }> {
    const kind = o.url ? kindOfUrl(o.url) : null;
    if (!kind) {
      if (o.url) native().openExternal(o.url);
      return { id: -1 };
    }
    await showPlayer(kind, o.url, o.active !== false);
    return { id: TAB_ID[kind] };
  },
  async sendMessage(tabId: number, msg: TabRequest): Promise<unknown> {
    const kind = kindOfTab(tabId);
    if (!kind || !open.has(kind)) throw new Error(`${kind ?? 'tab'}-no-tab`);
    const { cmd, to: _to, type: _type, ...rest } = msg as TabRequest & Record<string, unknown>;
    // `id` is the bridge's request id, so the track id travels as `id_`.
    const { id: trackId, ...args } = rest as Record<string, unknown>;
    if (trackId !== undefined) args.id_ = trackId;
    if (kind === 'yt' && onPhone() && cmd !== 'search') {
      const ms = Number(args.positionMs) || 0;
      try {
        // Another app plays at one speed.
        if (cmd === 'rate') return { error: 'ytmusic-no-rate' };
        if (cmd === 'load') await phone.load(String(trackId), ms, !!args.playing);
        else if (cmd === 'play') phone.play();
        else if (cmd === 'pause') phone.pause();
        else if (cmd === 'seek') phone.seek(ms);
        return true;
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    }
    return call(kind, cmd, args);
  },
};
