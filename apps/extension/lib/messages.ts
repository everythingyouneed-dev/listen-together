import type { Action, EngineView, Platform, PlayerReport, Track } from '@lt/core';

export interface Settings {
  name: string;
  platform: Platform;
  spotifyClientId: string;
  /** How much later the sound comes out here than the player says, in ms (Bluetooth, a TV). */
  soundDelay?: number;
}

/** Settings plus derived info the engine needs (it cannot read storage itself). */
export interface EngineSettings extends Settings {
  spotifyConnected: boolean;
}

/** Report from the music.youtube.com page. */
export interface YtReport extends PlayerReport {
  /** An ad is playing: do not touch the player. */
  ad: boolean;
}

export interface YtCandidate {
  id: string;
  title: string;
  artists: string[];
  album?: string;
  durationMs?: number;
  artwork?: string;
  isrc?: string;
}

/** Messages handled by the jam engine (offscreen document on Chrome/Edge, background on Firefox). */
export type EngineRequest =
  | { to: 'engine'; type: 'getView' }
  /** platform: started from the panel inside that site's tab, so that is where the user listens. */
  | { to: 'engine'; type: 'host'; platform?: Platform }
  /** Swiping: the player without a jam. 'host' turns it into one. */
  | { to: 'engine'; type: 'solo'; platform?: Platform }
  | { to: 'engine'; type: 'join'; secret: string; platform?: Platform }
  /** A link asks to join: from a web page, or opened in the app. Anybody can put such a link anywhere, so first the person says yes. */
  | { to: 'engine'; type: 'ask'; secret: string }
  | { to: 'engine'; type: 'answer'; yes: boolean; platform?: Platform }
  | { to: 'engine'; type: 'leave' }
  | { to: 'engine'; type: 'dispatch'; action: Action }
  | { to: 'engine'; type: 'search'; query: string }
  | { to: 'engine'; type: 'settings'; settings: EngineSettings }
  | { to: 'engine'; type: 'ytReport'; report: YtReport; tabId?: number }
  | { to: 'engine'; type: 'userQueued'; track: Track; next: boolean }
  | { to: 'engine'; type: 'spReport'; report: YtReport; tabId?: number }
  /** The user picked this tab as the jam's player ("Play here"). */
  | { to: 'engine'; type: 'claimTab'; platform: Platform; tabId: number }
  | { to: 'engine'; type: 'ping' };

/** What the engine host returns for getView: the engine's view plus the YT Music tab the jam plays in. */
export type HostView = EngineView & { ytTab: number | null; spTab: number | null; /** What happened to the last link that asked to join. open: waiting for an answer. */ asked: 'open' | 'no' | null };

export type SearchResult = { ok: true; tracks: Track[] } | { ok: false; error: string };

/** Messages handled by the background script. */
export type BgRequest =
  | { to: 'bg'; type: 'ensureEngine' }
  | { to: 'bg'; type: 'myTabId' }
  | { to: 'bg'; type: 'getEngineSettings' }
  /** The engine noticed where the user listens: remember it. */
  | { to: 'bg'; type: 'setPlatform'; platform: Platform }
  /** Asks the person first, see 'ask'. */
  | { to: 'bg'; type: 'join'; secret: string }
  | { to: 'bg'; type: 'engine'; msg: EngineRequest }
  | { to: 'bg'; type: 'toTab'; tabId: number; msg: TabRequest }
  | { to: 'bg'; type: 'spotifyToken' }
  | { to: 'bg'; type: 'spotifyLogin' }
  | { to: 'bg'; type: 'spotifyLogout' }
  | { to: 'bg'; type: 'spotifyInfo' }
  | { to: 'bg'; type: 'appLinkInfo' }
  | { to: 'bg'; type: 'appLinkStart' }
  | { to: 'bg'; type: 'openSpotify'; trackId?: string }
  /** Opens the Spotify dashboard and remembers that the user is setting up an app for us. */
  | { to: 'bg'; type: 'spotifySetupStart' }
  | { to: 'bg'; type: 'openYtMusic'; videoId?: string; /** Without leaving this screen (the app). */ quiet?: boolean };

/** Commands for a player page (yt: music.youtube.com, sp: open.spotify.com). */
export type TabRequest =
  | { to: 'tab'; type: 'yt' | 'sp'; cmd: 'load'; id: string; positionMs: number; playing: boolean }
  | { to: 'tab'; type: 'yt' | 'sp'; cmd: 'play' | 'pause' }
  | { to: 'tab'; type: 'yt' | 'sp'; cmd: 'seek'; positionMs: number }
  /** A little faster or slower, to slide into step. Fails when the player cannot. */
  | { to: 'tab'; type: 'yt'; cmd: 'rate'; rate: number }
  | { to: 'tab'; type: 'yt' | 'sp'; cmd: 'search'; query: string };

/** Broadcast from the engine to open extension pages. */
export type UiMessage = { to: 'ui'; type: 'view'; view: HostView };

/** Omit that distributes over union members. */
export type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type AnyMessage = EngineRequest | BgRequest | TabRequest | UiMessage;
