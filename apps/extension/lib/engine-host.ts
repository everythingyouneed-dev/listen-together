/**
 * Hosts the JamEngine and the player adapters. Runs in the offscreen
 * document (Chrome/Edge, because MV3 service workers cannot use WebRTC) or in
 * the background page (Firefox). It cannot read storage itself (offscreen
 * documents only get chrome.runtime), so it asks the background for settings.
 *
 * Players: YouTube Music always plays in a music.youtube.com tab. Spotify
 * prefers an open.spotify.com tab (driven in the page: no developer app, no
 * Premium needed) and otherwise uses the Web API on any device (Premium).
 *
 * The user never has to say which service they use: the host follows where
 * they start the jam (the panel in that site's tab), where they start playing
 * music, and which site's tab is open.
 */
import { JamEngine, type EngineView, type Platform, type PlayerAdapter } from '@lt/core';
import { SpotifyAdapter } from './adapters/spotify';
import { SpotifyWebAdapter, YtMusicAdapter } from './adapters/tab';
import type { BgRequest, EngineRequest, EngineSettings, HostView, SearchResult, YtReport } from './messages';
import { send } from './rpc';

/** A question nobody answered is gone after this long. */
const ASK_MS = 5 * 60_000;

export type BgCall = <T = unknown>(msg: BgRequest) => Promise<T | undefined>;

export function createEngineHost(bg: BgCall) {
  let settings: EngineSettings | null = null;
  let adaptersRunning = false;
  let openedTab = false;

  /** A link that asks to join, until the person answers. */
  let ask: { secret: string; at: number } | null = null;
  let refused = false;

  const emit = () => engine && broadcast();
  const spotifyApi: SpotifyAdapter = new SpotifyAdapter(
    bg,
    (r) => adapter() === spotifyApi && engine.handleReport(r),
    emit,
    (track) => adapter() === spotifyApi && engine.userQueued(track),
    () => adapter() === spotifyApi,
  );
  const apiUsable = () => !!settings?.spotifyConnected;
  const spWeb = new SpotifyWebAdapter(bg, emit, () => (apiUsable() ? spotifyApi : null));
  const yt = new YtMusicAdapter(bg, emit);

  function adapter(): PlayerAdapter {
    if (settings?.platform !== 'spotify') return yt;
    if (spWeb.playerTab != null) return spWeb;
    return apiUsable() ? spotifyApi : spWeb;
  }

  const engine: JamEngine = new JamEngine({
    profile: () => ({ name: settings?.name ?? 'Listener', platform: settings?.platform ?? 'ytmusic' }),
    adapter,
    onChange,
    soundDelay: () => settings?.soundDelay ?? 0,
  });

  // Wi-Fi to 4G, or back online: do not wait until every connection timed out.
  const changed = () => engine.networkChanged();
  globalThis.addEventListener?.('online', changed);
  (globalThis.navigator as { connection?: EventTarget } | undefined)?.connection?.addEventListener?.('change', changed);

  const tabPlaying = new Map<string, boolean>();
  const jamActive = () => {
    const ph = engine.view().phase;
    return ph !== 'idle' && ph !== 'ended';
  };

  /** Switches the service the user listens on (and so the player the jam drives). */
  function setPlatform(p: Platform) {
    if (!settings || settings.platform === p) return;
    const old = adapter();
    settings = { ...settings, platform: p };
    if (adaptersRunning) syncApiAdapter();
    if (jamActive()) {
      // Only one service plays the jam: quiet the one we leave.
      if (old.status() === 'ready' && !old.readOnly?.()) void old.pause().catch(() => {});
      engine.profileChanged(true);
    }
    void bg({ to: 'bg', type: 'setPlatform', platform: p });
    emit();
  }

  /** A tab of the other service starts playing, or ours is gone while that one is open: the user listens there now. */
  function detectPlatform(p: Platform, report: YtReport, tabId?: number) {
    if (!settings || tabId == null) return;
    const k = `${p}:${tabId}`;
    const was = tabPlaying.get(k);
    tabPlaying.set(k, report.playing);
    if (p === settings.platform || report.ad) return;
    const started = was === false && report.playing;
    if (!started && adapter().status() !== 'no-player') return;
    (p === 'spotify' ? spWeb : yt).claim(tabId);
    setPlatform(p);
  }

  /** Starting/joining from the popup: if only the other service's tab is open, use that one. */
  function pickPlatform(explicit?: Platform) {
    if (explicit) return setPlatform(explicit);
    if (!settings || adapter().status() !== 'no-player') return;
    const other: Platform = settings.platform === 'spotify' ? 'ytmusic' : 'spotify';
    if ((other === 'spotify' ? spWeb : yt).status() !== 'no-player') setPlatform(other);
  }

  const asked = (): HostView['asked'] => {
    if (ask && Date.now() - ask.at > ASK_MS) ask = null;
    return ask ? 'open' : refused ? 'no' : null;
  };
  const hostView = (): HostView => ({ ...engine.view(), ytTab: yt.playerTab, spTab: spWeb.playerTab, asked: asked() });

  function broadcast() {
    void send({ to: 'ui', type: 'view', view: hostView() });
  }

  function syncApiAdapter() {
    const want = adaptersRunning && settings?.platform === 'spotify' && apiUsable();
    spotifyApi.stop();
    if (want) spotifyApi.start();
  }

  function startAdapters() {
    adaptersRunning = true;
    yt.start();
    spWeb.start();
    syncApiAdapter();
  }

  function stopAdapters() {
    adaptersRunning = false;
    yt.stop();
    spWeb.stop();
    spotifyApi.stop();
  }

  function onChange(view: EngineView) {
    const active = view.phase !== 'idle' && view.phase !== 'ended';
    if (active && !adaptersRunning) startAdapters();
    else if (!active && adaptersRunning) stopAdapters();

    // Joined without a player tab: open one, once.
    if (view.phase === 'connected' && view.player.status === 'no-player' && !openedTab) {
      const track = view.state?.playback.track;
      if (settings?.platform === 'ytmusic') {
        openedTab = true;
        void bg({ to: 'bg', type: 'openYtMusic', videoId: track?.ids.ytmusic });
      } else if (settings?.platform === 'spotify' && adapter() === spWeb) {
        openedTab = true;
        void bg({ to: 'bg', type: 'openSpotify', trackId: track?.ids.spotify });
      }
    }
    broadcast();
  }

  function applySettings(next: EngineSettings) {
    const prev = settings;
    settings = next;
    if (adaptersRunning && (prev?.platform !== next.platform || prev?.spotifyConnected !== next.spotifyConnected)) syncApiAdapter();
    // Also called when the Spotify login changes: re-check Premium.
    else if (adaptersRunning && apiUsable()) void spotifyApi.refreshAccount();
    if (prev && (prev.platform !== next.platform || prev.name !== next.name)) engine.profileChanged(prev.platform !== next.platform);
    emit();
  }

  const ready = bg<EngineSettings>({ to: 'bg', type: 'getEngineSettings' }).then((s) => {
    if (s && !settings) settings = s;
  });

  async function handle(msg: EngineRequest): Promise<unknown> {
    await ready;
    switch (msg.type) {
      case 'ping':
        return 'pong';
      case 'getView':
        return hostView();
      case 'claimTab': {
        const a = msg.platform === 'spotify' ? spWeb : yt;
        const old = a.claim(msg.tabId);
        if (old != null) void bg({ to: 'bg', type: 'toTab', tabId: old, msg: { to: 'tab', type: msg.platform === 'spotify' ? 'sp' : 'yt', cmd: 'pause' } });
        if (settings && settings.platform !== msg.platform) setPlatform(msg.platform);
        else if (adapter() === a) engine.playerChanged();
        return hostView();
      }
      case 'solo':
        openedTab = false;
        pickPlatform(msg.platform);
        engine.listenAlone();
        return hostView();
      case 'host':
        openedTab = false;
        pickPlatform(msg.platform);
        await engine.host();
        return hostView();
      case 'ask': {
        const v = engine.view();
        // Already in this jam.
        if (jamActive() && v.link?.endsWith(`#${msg.secret}`)) return hostView();
        ask = { secret: msg.secret, at: Date.now() };
        refused = false;
        emit();
        return hostView();
      }
      case 'answer': {
        const secret = asked() === 'open' ? ask!.secret : null;
        ask = null;
        refused = !msg.yes;
        if (secret && msg.yes) return handle({ to: 'engine', type: 'join', secret, platform: msg.platform });
        emit();
        return hostView();
      }
      case 'join':
        openedTab = false;
        ask = null;
        refused = false;
        pickPlatform(msg.platform);
        await engine.join(msg.secret);
        return hostView();
      case 'leave':
        engine.leave();
        return hostView();
      case 'dispatch':
        engine.dispatch(msg.action);
        return hostView();
      case 'settings':
        applySettings(msg.settings);
        return hostView();
      case 'search': {
        const a = adapter();
        if (a.status() === 'no-player' && a.platform === 'ytmusic') return { ok: false, error: 'ytmusic-no-tab' } satisfies SearchResult;
        try {
          return { ok: true, tracks: await a.search(msg.query) } satisfies SearchResult;
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) } satisfies SearchResult;
        }
      }
      case 'userQueued':
        engine.userQueued(msg.track, msg.next);
        return hostView();
      case 'ytReport':
        detectPlatform('ytmusic', msg.report, msg.tabId);
        if (yt.accept(msg.report, msg.tabId) && adapter() === yt) engine.handleReport(msg.report);
        return null;
      case 'spReport':
        detectPlatform('spotify', msg.report, msg.tabId);
        if (spWeb.accept(msg.report, msg.tabId) && adapter() === spWeb) engine.handleReport(msg.report);
        return null;
    }
  }

  return { handle, engine };
}
