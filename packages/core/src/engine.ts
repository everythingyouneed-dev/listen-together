/**
 * JamEngine: runs one jam (as host or guest) and keeps the local player in
 * sync with the jam state. Platform-agnostic: talks to the music service
 * through a PlayerAdapter.
 *
 * Model: the host owns the JamState. Every client's player *follows* the
 * state. When the local user does something on their own player (pause,
 * seek, pick another song) and it was not caused by us, that becomes an
 * action, if the user is allowed to do it. Otherwise the player snaps back.
 */
import { cleanAction, cleanState, isPlatform } from './clean';
import { ClockSync, SteadyClock } from './clock';
import { deriveRoomKeys, type HostKey, isValidSecret, linkFor, newHostKey, randomId } from './link';
import { type Link, Room } from './peer';
import { addMember, advance, applyAction, can, createJam, memberOf, PERMISSION_PRESETS, positionAt, removeMember, resolverOf } from './state';
import type { Action, JamState, Platform, Role, Track, WireMessage } from './types';
import { PROTOCOL_VERSION } from './types';

export interface PlayerReport {
  /** Id of what is loaded in the player, on the adapter's platform. */
  trackId: string | null;
  /** Metadata of what is loaded (used when the user picks a song themselves). */
  track?: Track;
  positionMs: number;
  playing: boolean;
  /** Local time of the measurement. */
  at: number;
}

/** busy: e.g. an ad is playing, leave the player alone. */
export type PlayerStatus = 'ready' | 'busy' | 'no-player' | 'needs-login' | 'error';

export interface PlayerAdapter {
  readonly platform: Platform;
  status(): PlayerStatus;
  load(id: string, positionMs: number, playing: boolean): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  /** Find this track on the adapter's platform. */
  resolve(track: Track): Promise<string | null>;
  search(query: string): Promise<Track[]>;
  /**
   * True when the player can only be watched, not controlled (e.g. Spotify
   * without Premium). The engine then never sends it commands.
   */
  readOnly?(): boolean;
  /** Plays a little faster or slower (1 is normal), to slide into step without a gap. Fails when the player cannot. */
  setRate?(rate: number): Promise<void>;
}

export type Phase = 'idle' | 'starting' | 'connecting' | 'connected' | 'reconnecting' | 'ended';
export type EndReason = 'left' | 'ended' | 'kicked' | 'error';

export interface EngineView {
  phase: Phase;
  role: 'host' | 'guest' | null;
  myId: string;
  link: string | null;
  /** Somebody was removed, so the jam has another link than before. */
  newLink: boolean;
  /** Listening alone (swiping): no jam, no network, until the user asks friends along. */
  solo: boolean;
  state: JamState | null;
  relays: number;
  /** hostNow = this.now() + clockOffset */
  clockOffset: number;
  rtt: number;
  endReason?: EndReason;
  error?: string;
  player: { platform: Platform; status: PlayerStatus; notFound: boolean; readOnly: boolean };
  /** Recent connection diagnostics, newest last. */
  log: string[];
}

export interface EngineOptions {
  profile: () => { name: string; platform: Platform };
  adapter: () => PlayerAdapter | null;
  onChange: (view: EngineView) => void;
  relays?: string[];
  iceServers?: RTCIceServer[];
  /** How much later the sound of this device is than its player says, in ms: Bluetooth, a TV. */
  soundDelay?: () => number;
}

/** Commands we send to the player are ignored as "user actions" for this long. */
const GRACE_MS = 3500;
const SEEK_TOLERANCE_MS = 1500;
/** Right after a command the player is still busy with it: what it says then is no measure. */
const SETTLE_MS = 700;
/** The host's jam follows the host's player this precisely: that is what everybody hears. */
const ANCHOR_MS = 25;
/** Further off than this a jump is better than sliding, or the only way when the player has no speed. */
const JUMP_MS = 350;
const JUMP_NO_RATE_MS = 130;
/** At most this much faster or slower. Nobody hears it, the pitch stays the same. */
const RATE_MAX = 0.05;
const RATE_OK_MS = 18;
/** A player that has no speed is asked again after this long. */
const RATE_RETRY_MS = 60_000;
/** Jumps are heard. After a few they only come when it is really off. */
const JUMPS_FREE = 3;
const JUMP_AGAIN_MS = 20_000;
/** Nothing from the other side for this long: that connection is dead, whatever it says. */
const SILENT_MS = 9500;
const SILENT_RELAYED_MS = 25_000;
const SILENT_GUEST_MS = 40_000;
const USER_SEEK_THRESHOLD_MS = 4000;
const NEAR_END_MS = 6000;
/** A player that has something else this close to the end just reached it. */
const ENDED_MS = 2500;
const AUTOPLAY_WAIT_MS = 5000;
/** How long a song the user picked may take to report its metadata before we snap back. */
const SWITCH_WAIT_MS = 6000;
/** After taking over another player, how long what it plays is not taken as the user's choice. */
const FOLLOW_MS = 8000;
const RECONNECT_GIVE_UP_MS = 120_000;
/** After a kick the old meeting place stays for who is still in the jam, until nobody of them needed it for this long. */
const OLD_ROOM_MS = RECONNECT_GIVE_UP_MS + 15_000;
/** A song the platform's designated resolver hasn't matched after this long: others step in. */
const RESOLVE_FALLBACK_MS = 5000;
/** After a successful lookup, wait this long for the jam state to carry it before trying again. */
const RESOLVE_SETTLE_MS = 10_000;
/** A read-only host's player is the jam: follow it when it drifts this far. */
const READONLY_SEEK_TOLERANCE_MS = 2500;
/** What a read-only host cannot do: these would need to control their player. */
const PLAYER_ACTIONS = new Set<Action['type']>(['play', 'pause', 'seek', 'next', 'prev', 'playNow', 'queueAdd', 'queueRemove', 'queueMove', 'setPermissions']);

/**
 * The host's player describes the jam's song differently: returns the
 * corrected song, or null when nothing needs fixing. A song that came from
 * this player (same key) takes its title and artists; any song gets a
 * missing or clearly wrong length.
 */
export function repairTrack(jam: Track, player: Track): Track | null {
  const own = jam.key === player.key;
  const norm = (s: string) => s.trim().toLowerCase();
  const titleOff = own && !!player.title && norm(jam.title) !== norm(player.title);
  const lengthOff = player.durationMs > 0 && (own ? Math.abs(jam.durationMs - player.durationMs) > 2000 : !jam.durationMs);
  if (!titleOff && !lengthOff) return null;
  const t = structuredClone(jam);
  if (titleOff) {
    t.title = player.title;
    t.artists = player.artists.length ? [...player.artists] : t.artists;
    t.album = player.album ?? t.album;
    t.artwork = player.artwork ?? t.artwork;
    t.isrc = player.isrc;
    // Matches on other services were made for the wrong song: look them up again.
    t.ids = { ...player.ids };
    delete t.notFound;
  }
  if (lengthOff) t.durationMs = player.durationMs;
  return t;
}

export class JamEngine {
  private phase: Phase = 'idle';
  private role: 'host' | 'guest' | null = null;
  private myId = randomId();
  private secret: string | null = null;
  private solo = false;
  private state: JamState | null = null;
  private room: Room | null = null;
  /** Host: the rooms of earlier links. See kicked(). */
  private oldRooms: { room: Room; usedAt: number }[] = [];
  /** Host: in which room each guest is. */
  private roomOf = new Map<string, Room>();
  private hostKey: HostKey | null = null;
  /** Guest: the link after somebody was removed. Empty: only the host knows it. */
  private newSecret: string | null = null;
  private relinked = false;
  private peers = new Map<string, Link>();
  private hostLink: Link | null = null;
  /** When we last heard something, by member. */
  private heard = new Map<string, number>();
  private steady = new SteadyClock();
  /** Runs on when the clock of the device is corrected. */
  private now(): number {
    return this.steady.now();
  }
  private lastTick = 0;
  // Staying in step: how far off the last reports were.
  private off: { at: number; ms: number }[] = [];
  private offFor = '';
  /** The last song we told our player to play. */
  private asked: string | null = null;
  private rate = 1;
  private noRateUntil = 0;
  private jumps = 0;
  /** How long this player needs to load or to jump, learned from how far off it was after the last ones. */
  private lead = { load: 0, seek: 0 };
  private landed: 'load' | 'seek' | null = null;
  /** The song we asked for, and what played until then: that is not something the user picked. */
  private loading: { key: string; was: Set<string | null>; at: number } | null = null;
  private clock = new ClockSync();
  private report: PlayerReport | null = null;
  private lastCmdAt = 0;
  /** The user picked this song in their player; we wait for its metadata before telling the jam. */
  private switching: { id: string; at: number } | null = null;
  /** We just took over another player: until then it follows the jam, whatever it was playing is not a pick. */
  private followUntil = 0;
  /** The song we last asked the host to play (guest), so we ask once. */
  private proposed: { id: string; at: number } | null = null;
  /** Lookups in flight (track key|platform). One at a time. */
  private resolving = new Set<string>();
  /** Per track key|platform: when we may try again after failures. */
  private resolveRetry = new Map<string, { at: number; fails: number }>();
  /** Per track key|platform: when we sent our match (the state may not carry it yet). */
  private resolvedAt = new Map<string, number>();
  /**
   * Per track key|platform: what we found ourselves (null: nothing). In a jam where we may not pick songs the host does not
   * take our word for it, and then it is only for our own player.
   */
  private found = new Map<string, string | null>();
  /** Per track key: since when we see it unmatched for our platform. */
  private unresolvedSince = new Map<string, number>();
  private endedAt = 0;
  private departedRoles = new Map<string, Exclude<Role, 'host'>>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private endReason?: EndReason;
  private error?: string;
  private pingId = 0;
  private notFound = false;
  private logLines: string[] = [];

  constructor(private opts: EngineOptions) {}

  // ---------------------------------------------------------------- public

  view(): EngineView {
    const a = this.opts.adapter();
    const platform = a?.platform ?? this.opts.profile().platform;
    return {
      phase: this.phase,
      role: this.role,
      myId: this.myId,
      link: this.invite() ? linkFor(this.invite()!) : null,
      newLink: this.relinked,
      solo: this.solo,
      state: this.state,
      relays: this.room?.relays ?? 0,
      clockOffset: (this.role === 'host' ? 0 : this.clock.offset) + this.steady.ahead,
      rtt: this.clock.rtt,
      endReason: this.endReason,
      error: this.error,
      player: { platform, status: a?.status() ?? 'no-player', notFound: this.notFound, readOnly: !!a?.readOnly?.() },
      log: [...this.logLines],
    };
  }

  /** The secret to invite others with. */
  private invite(): string | null {
    return this.newSecret ?? this.secret;
  }

  /** The song of the jam on this platform. */
  private idOn(t: Track | null | undefined, platform: Platform): string | null {
    return t ? (t.ids[platform] ?? this.found.get(`${t.key}|${platform}`) ?? null) : null;
  }

  /** The same player and queue without a jam: nobody can join and nothing goes over the network. */
  listenAlone(): void {
    this.reset();
    this.role = 'host';
    this.solo = true;
    this.secret = null;
    this.state = createJam({ id: this.myId, ...this.opts.profile() }, this.now());
    this.phase = 'connected';
    this.startTimers();
    this.emit();
  }

  /** Starts a jam. Listening alone turns into one, with the same song and queue. */
  async host(): Promise<string> {
    if (this.solo) {
      this.hostKey = await newHostKey();
      this.solo = false;
      this.secret = this.hostKey.secret;
      await this.openRoom();
      this.emit();
      return this.secret;
    }
    this.reset();
    this.role = 'host';
    this.phase = 'starting';
    const key = await newHostKey();
    // Stopped again in the meantime.
    if (this.role !== 'host' || this.phase !== 'starting') return key.secret;
    this.hostKey = key;
    this.secret = key.secret;
    const profile = this.opts.profile();
    this.state = createJam({ id: this.myId, ...profile }, this.now());
    await this.openRoom();
    this.phase = 'connected';
    this.startTimers();
    this.emit();
    return this.secret;
  }

  async join(secret: string): Promise<void> {
    if ((this.secret === secret || this.newSecret === secret) && this.phase !== 'idle' && this.phase !== 'ended') return;
    this.reset();
    this.role = 'guest';
    this.phase = 'connecting';
    this.secret = secret;
    this.emit();
    await this.openRoom();
    this.startTimers();
  }

  leave(): void {
    if (this.role === 'host') this.broadcast({ t: 'bye', reason: 'ended' });
    else this.hostLink?.send({ t: 'bye', reason: 'left' });
    // Give the data channels a moment to deliver the bye before closing.
    this.finish('left', 300);
  }

  dispatch(action: Action): void {
    if (!this.state) return;
    if (this.role === 'host' && this.state.hostReadOnly && PLAYER_ACTIONS.has(action.type)) {
      this.error = 'host-readonly';
      this.emit();
      return;
    }
    if (this.role === 'host') this.applyAsHost(this.myId, action);
    else this.hostLink?.send({ t: 'action', action });
  }

  /** The profile (name/platform) changed: tell the host. playerSwitched: we now drive another player. */
  profileChanged(playerSwitched = false): void {
    if (playerSwitched) this.followUntil = this.now() + FOLLOW_MS;
    const p = this.opts.profile();
    if (this.role === 'guest') this.hostLink?.send({ t: 'profile', ...p });
    else if (this.role === 'host' && this.state) {
      this.setState(addMember(this.state, { id: this.myId, ...p }, this.now()));
    }
    this.report = null;
    this.notFound = false;
    if (playerSwitched) this.otherPlayer();
    void this.syncPlayer();
  }

  /** What we learned about one player says nothing about the next. */
  private otherPlayer() {
    this.off = [];
    this.rate = 1;
    this.noRateUntil = 0;
    this.jumps = 0;
    this.lead = { load: 0, seek: 0 };
    this.landed = null;
  }

  /**
   * The user queued a song in their own player (YT Music menu, Spotify app):
   * put it in the jam queue instead.
   */
  userQueued(track: Track, next = false): void {
    if (!this.state || this.phase !== 'connected') return;
    const platform = this.opts.adapter()?.platform;
    const id = platform ? track.ids[platform] : undefined;
    const dup = this.state.queue.some((q) => q.track.key === track.key || (!!id && q.track.ids[platform!] === id));
    if (!dup) this.dispatch({ type: 'queueAdd', track, next });
  }

  /**
   * The platform layer switched to another player instance (another tab, on
   * purpose): forget the old one's reports and bring the new one in step with
   * the jam right away.
   */
  playerChanged(): void {
    this.report = null;
    this.lastCmdAt = 0;
    this.followUntil = this.now() + FOLLOW_MS;
    this.switching = null;
    this.otherPlayer();
    void this.syncPlayer();
  }

  /** Another network, or one again after none. Do not wait until everything timed out. */
  networkChanged(): void {
    if (this.solo || !this.room || this.phase === 'ended') return;
    this.log('the network changed');
    this.refreshRooms();
    if (this.role === 'guest' && this.hostLink) this.hostLink.close();
  }

  private soundDelay(): number {
    const ms = this.opts.soundDelay?.() ?? 0;
    return Number.isFinite(ms) ? Math.max(-2000, Math.min(2000, ms)) : 0;
  }

  /** Called by the platform layer with fresh player state. */
  handleReport(raw: PlayerReport): void {
    // From here on: what you hear, on our own clock.
    const r = { ...raw, positionMs: raw.trackId ? raw.positionMs - (raw.playing ? this.soundDelay() : 0) : raw.positionMs, at: this.now() - Math.max(0, Math.min(5000, Date.now() - raw.at)) };
    this.measure(r);
    const prev = this.report;
    this.report = r;
    if (!this.state || this.phase !== 'connected') return;
    const a = this.opts.adapter();
    if (!a) return;
    if (a.readOnly?.()) {
      if (this.role === 'host') this.mirrorHostPlayer(r, a.platform);
      return;
    }
    if (this.now() - this.lastCmdAt < GRACE_MS) return;
    const p = this.state.playback;
    const myTrackId = this.idOn(p.track, a.platform);
    const hostNow = this.hostNow();
    const expected = positionAt(p, hostNow);
    // A length of 0 means unknown: then we can't tell where the end is.
    const nearEnd = !!p.track && p.track.durationMs > 0 && p.track.durationMs - expected < NEAR_END_MS;

    if (this.loading && (r.trackId === myTrackId || this.now() - this.loading.at > 15_000)) this.loading = null;
    if (r.trackId && r.trackId !== myTrackId) {
      if (this.loading && this.loading.was.has(r.trackId) && this.loading.key === p.track?.key) return;
      // A player we just took over: bring it to the jam's song (syncPlayer), don't adopt its own.
      if (p.track && this.now() < this.followUntil) return;
      // The jam's song has no match here yet: only a *change* of song in the player is a pick.
      if (p.track && !myTrackId && (!prev || prev.trackId === r.trackId)) return;
      // The player moved on to the jam's next song (native "next" button, or its
      // own queue): that is a skip for everyone.
      const head = this.state.queue[0]?.track;
      if (head && this.idOn(head, a.platform) === r.trackId) {
        this.switching = null;
        if (this.role === 'host' || (!nearEnd && this.can('skip'))) this.dispatch({ type: 'next' });
        return;
      }
      if (!r.track) {
        // The user picked a song but the player doesn't know its title/length
        // yet: wait for a complete report instead of snapping back.
        if (this.role === 'host' || (!nearEnd && this.can('skip'))) {
          if (this.switching?.id !== r.trackId) this.switching = { id: r.trackId, at: this.now() };
        }
        return;
      }
      this.switching = null;
      // A guest's request takes a round trip: don't send it again with every report.
      if (this.proposed?.id === r.trackId && this.now() - this.proposed.at < GRACE_MS) return;
      if (this.role === 'host') {
        // Host's own player moved on. At the natural end with a queue we play
        // the queue instead of the player's autoplay.
        if (nearEnd && this.state.queue.length) {
          // It ended, a moment before we thought.
          if (p.track!.durationMs - expected < ENDED_MS) this.setState(advance(this.state, this.now()));
          return;
        }
        this.dispatch({ type: 'playNow', track: r.track, positionMs: r.positionMs, playing: r.playing });
      } else if (!nearEnd && this.can('skip')) {
        this.proposed = { id: r.trackId, at: this.now() };
        this.dispatch({ type: 'playNow', track: r.track, positionMs: r.positionMs, playing: r.playing });
      }
      return;
    }
    if (!prev || r.trackId !== myTrackId || !p.track) return;

    // The jam got this song with wrong details (a report sent mid song change
    // carried the previous song's title, or no length): the host corrects them
    // from its own player.
    if (this.role === 'host' && r.track) {
      const fixed = repairTrack(p.track, r.track);
      if (fixed) {
        const s = structuredClone(this.state);
        s.playback.track = fixed;
        s.version++;
        this.setState(s);
        return;
      }
    }

    // The player was in step with the jam and now flipped play/pause on its own: the user did that.
    if (r.playing !== p.playing && prev.playing === p.playing && !nearEnd) {
      if (this.can('playPause')) this.dispatch({ type: r.playing ? 'play' : 'pause' });
      return;
    }
    // A jump between two reports (not slow drift or a stuck player) far from the jam position: a user seek.
    const predicted = prev.positionMs + (prev.playing ? r.at - prev.at : 0);
    const jumped = Math.abs(r.positionMs - predicted) > USER_SEEK_THRESHOLD_MS;
    if (jumped && Math.abs(r.positionMs - expected) > USER_SEEK_THRESHOLD_MS && !nearEnd && this.can('seek')) {
      this.dispatch({ type: 'seek', positionMs: r.positionMs });
    }
  }

  // ------------------------------------------------------------- internals

  /** Read-only host: their player *is* the jam. Copy whatever it does. */
  private mirrorHostPlayer(r: PlayerReport, platform: Platform) {
    this.setHostReadOnly(true);
    if (!r.trackId || !r.track || !this.state) return; // nothing playing, or an ad
    const p = this.state.playback;
    const apply = (action: Action) => this.applyAsHost(this.myId, action);
    if (r.trackId !== p.track?.ids[platform]) {
      apply({ type: 'playNow', track: r.track, positionMs: r.positionMs, playing: r.playing });
      return;
    }
    if (r.playing !== p.playing) {
      apply({ type: r.playing ? 'play' : 'pause' });
      return;
    }
    const actual = r.positionMs + (r.playing ? this.now() - r.at : 0);
    if (Math.abs(actual - positionAt(p, this.hostNow())) > READONLY_SEEK_TOLERANCE_MS) apply({ type: 'seek', positionMs: actual });
  }

  private savedPermissions: JamState['permissions'] | null = null;

  /** Locks the jam to "listen only" while the host's player can't be controlled, and back. */
  private setHostReadOnly(on: boolean) {
    const s = this.state;
    if (this.role !== 'host' || !s || !!s.hostReadOnly === on) return;
    if (on) {
      this.savedPermissions = s.permissions;
      if (this.error === 'spotify-premium-required') this.error = undefined;
      this.log('host player is read-only: guests listen along');
      this.setState({ ...s, hostReadOnly: true, permissions: { ...PERMISSION_PRESETS.listen }, version: s.version + 1 });
    } else {
      const permissions = this.savedPermissions ?? { ...PERMISSION_PRESETS.together };
      this.savedPermissions = null;
      this.setState({ ...s, hostReadOnly: false, permissions, version: s.version + 1 });
    }
  }

  private can(key: Parameters<typeof can>[2]): boolean {
    return !!this.state && can(this.state, this.myId, key);
  }

  private hostNow(): number {
    return this.role === 'host' ? this.now() : this.clock.hostNow(this.now());
  }

  private log(line: string) {
    const t = new Date();
    const ts = `${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    this.logLines.push(`${ts} ${line}`);
    if (this.logLines.length > 40) this.logLines.shift();
    this.emit();
  }

  private emit() {
    this.opts.onChange(this.view());
  }

  private reset() {
    this.solo = false;
    this.room?.stop();
    this.room = null;
    for (const o of this.oldRooms) o.room.stop();
    this.oldRooms = [];
    this.roomOf.clear();
    this.hostKey = null;
    this.newSecret = null;
    this.relinked = false;
    this.found.clear();
    for (const p of this.peers.values()) p.close();
    this.peers.clear();
    this.heard.clear();
    this.off = [];
    this.lastTick = 0;
    this.hostLink?.close();
    this.hostLink = null;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.state = null;
    this.clock.reset();
    this.switching = null;
    this.loading = null;
    this.proposed = null;
    this.followUntil = 0;
    this.resolving.clear();
    this.resolveRetry.clear();
    this.resolvedAt.clear();
    this.unresolvedSince.clear();
    this.departedRoles.clear();
    this.endReason = undefined;
    this.error = undefined;
    this.report = null;
    this.notFound = false;
    this.logLines = [];
    this.myId = randomId();
  }

  private finish(reason: EndReason, closeDelayMs = 0) {
    const keepSecret = this.secret;
    if (closeDelayMs) {
      // Detach now (so nothing reacts any more), close the links a bit later.
      const links = [...this.peers.values(), ...(this.hostLink ? [this.hostLink] : [])];
      for (const l of links) {
        l.onMessage = () => {};
        l.onClose = () => {};
      }
      this.peers.clear();
      this.hostLink = null;
      setTimeout(() => links.forEach((l) => l.close()), closeDelayMs);
    }
    this.reset();
    this.role = null;
    this.secret = reason === 'error' ? keepSecret : null;
    this.phase = 'ended';
    this.endReason = reason;
    if (this.rate !== 1) void this.opts.adapter()?.setRate?.(1).catch(() => {});
    this.otherPlayer();
    void this.opts.adapter()?.pause().catch(() => {});
    this.emit();
  }

  private async openRoom() {
    const host = this.role === 'host' ? this.hostKey ?? undefined : undefined;
    const keys = await deriveRoomKeys(this.secret!);
    // Left, or somebody was kicked, in the meantime.
    if (this.secret !== keys.secret) return;
    const room: Room = new Room({
      keys,
      peerId: this.myId,
      role: this.role!,
      host,
      relays: this.opts.relays,
      iceServers: this.opts.iceServers,
      onPeer: (link) => (this.role === 'host' ? this.onGuestLink(link, room) : this.onHostLink(link)),
      onRelayStatus: () => this.emit(),
      onLog: (l) => this.log(l),
    });
    this.room = room;
    room.start();
  }

  private refreshRooms() {
    this.room?.refresh();
    for (const o of this.oldRooms) o.room.refresh();
  }

  /**
   * Whoever was kicked still has the link. So the jam gets a new one, and the old one only still works for who is in the jam
   * now. They notice nothing: they stay connected, and can come back through the old room when their connection drops.
   */
  private async newLinkAfterKick() {
    if (!this.room || !this.state) return;
    const members = this.state.members.map((m) => m.id);
    this.oldRooms.push({ room: this.room, usedAt: this.now() });
    for (const o of this.oldRooms) o.room.lock(members);
    this.room = null;
    this.secret = null;
    this.relinked = true;
    const state = this.state, key = await newHostKey();
    if (this.role !== 'host' || !this.state || this.state.hostId !== state.hostId || this.secret) return;
    this.hostKey = key;
    this.secret = key.secret;
    for (const l of this.peers.values()) this.tellLink(l);
    await this.openRoom();
    this.emit();
  }

  /** A guest from before the last kick has an old link to invite others with. */
  private tellLink(l: Link) {
    if (!this.relinked || !this.secret || this.roomOf.get(l.remoteId) === this.room) return;
    // Over the relays it is encrypted with the key of the old link, and who was kicked has that one.
    l.send({ t: 'link', secret: l.relayed ? '' : this.secret });
  }

  private closeOldRooms() {
    const now = this.now();
    this.oldRooms = this.oldRooms.filter((o) => {
      if (o.room.known.some((id) => this.state && memberOf(this.state, id))) o.usedAt = now;
      if (now - o.usedAt < OLD_ROOM_MS) return true;
      o.room.stop();
      return false;
    });
  }

  private startTimers() {
    this.timers.push(setInterval(() => void this.syncPlayer(), 1000));
    if (this.role === 'host') {
      this.timers.push(setInterval(() => this.hostTick(), 500));
      // Heartbeat so late/lossy guests converge.
      this.timers.push(setInterval(() => {
        this.broadcastState(true);
        this.closeOldRooms();
      }, 5000));
    } else {
      this.timers.push(setInterval(() => this.ping(), 3000));
    }
    this.timers.push(setInterval(() => this.checkLinks(), 1000));
  }

  /** Links that say nothing are dead, also when nobody told us. */
  private checkLinks() {
    if (!this.room && !this.oldRooms.length) return;
    const now = Date.now();
    // Nothing ran for a while: the device slept. Nothing that was open still is.
    if (this.lastTick && now - this.lastTick > 20_000) this.refreshRooms();
    this.lastTick = now;
    const quiet = (id: string, ms: number) => this.now() - (this.heard.get(id) ?? 0) > ms;
    if (this.role === 'guest') {
      const l = this.hostLink;
      if (l && quiet(l.remoteId, l.relayed ? SILENT_RELAYED_MS : SILENT_MS)) {
        this.log('the host is silent, looking for it again');
        this.refreshRooms();
        l.close();
      }
    } else {
      // A guest that stops talking can also mean that our own network changed.
      for (const l of [...this.peers.values()]) {
        if (quiet(l.remoteId, SILENT_GUEST_MS)) l.close();
        else if (quiet(l.remoteId, SILENT_MS)) this.refreshRooms();
      }
    }
  }

  // ---- host side

  private onGuestLink(link: Link, room: Room) {
    link.onMessage = (msg) => {
      this.heard.set(link.remoteId, this.now());
      this.onGuestMessage(link, msg, room);
    };
    link.onClose = () => {
      if (this.peers.get(link.remoteId) !== link) return;
      this.peers.delete(link.remoteId);
      if (this.state) {
        const m = memberOf(this.state, link.remoteId);
        if (m && m.role !== 'host') this.departedRoles.set(m.id, m.role);
        this.setState(removeMember(this.state, link.remoteId));
      }
    };
  }

  private onGuestMessage(link: Link, msg: WireMessage, room: Room) {
    if (!this.state) return;
    switch (msg.t) {
      case 'hello': {
        if (msg.version !== PROTOCOL_VERSION) {
          link.send({ t: 'error', message: 'version-mismatch' });
          return;
        }
        // Kicked while it was still connecting.
        if (!room.known.includes(link.remoteId)) return link.close();
        this.peers.get(link.remoteId)?.close();
        this.peers.set(link.remoteId, link);
        this.roomOf.set(link.remoteId, room);
        let s = addMember(this.state, { id: link.remoteId, name: String(msg.name).slice(0, 40), platform: isPlatform(msg.platform) ? msg.platform : 'ytmusic' }, this.now());
        const role = this.departedRoles.get(link.remoteId);
        if (role) s = applyAction(s, this.myId, { type: 'setRole', memberId: link.remoteId, role }, this.now()).state;
        this.state = s;
        link.send({ t: 'welcome', youId: link.remoteId, state: s });
        this.tellLink(link);
        this.broadcastState();
        this.emit();
        break;
      }
      case 'ping':
        link.send({ t: 'pong', id: msg.id, t0: msg.t0, t1: this.now() });
        break;
      case 'action': {
        if (this.peers.get(link.remoteId) !== link) return;
        const action = cleanAction(msg.action);
        if (action) this.applyAsHost(link.remoteId, action, link);
        break;
      }
      case 'profile':
        if (this.peers.get(link.remoteId) !== link) return;
        this.setState(addMember(this.state, { id: link.remoteId, name: String(msg.name).slice(0, 40), platform: isPlatform(msg.platform) ? msg.platform : 'ytmusic' }, this.now()));
        break;
      case 'bye':
        link.close();
        break;
    }
  }

  private applyAsHost(actorId: string, action: Action, from?: Link) {
    if (!this.state) return;
    const res = applyAction(this.state, actorId, action, this.now());
    if (res.error) {
      from?.send({ t: 'error', message: res.error });
      if (!from) {
        this.error = res.error;
        this.emit();
      }
      return;
    }
    if (res.kicked) {
      const l = this.peers.get(res.kicked);
      l?.send({ t: 'bye', reason: 'kicked' });
      this.peers.delete(res.kicked);
      setTimeout(() => l?.close(), 300);
    }
    if (res.state.playback.track?.key !== this.state.playback.track?.key) this.endedAt = 0;
    this.setState(res.state);
    if (res.kicked) void this.newLinkAfterKick();
  }

  private setState(s: JamState) {
    // Another song in the jam: what our player still plays for a moment is nobody's choice.
    if (s.playback.track && s.playback.track.key !== this.state?.playback.track?.key) {
      this.loading = { key: s.playback.track.key, was: new Set([...(this.loading?.was ?? []), this.report?.trackId ?? null, this.asked]), at: this.now() };
      this.switching = null;
    }
    this.state = s;
    if (this.role === 'host') this.broadcastState();
    this.emit();
    void this.syncPlayer();
  }

  private broadcast(msg: WireMessage) {
    for (const l of this.peers.values()) l.send(msg);
  }

  /** beat: only so that late or lossy guests catch up. Relays get fewer of those. */
  private broadcastState(beat = false) {
    if (!this.state) return;
    if (beat) this.beats++;
    for (const l of this.peers.values()) if (!beat || !l.relayed || this.beats % 3 === 0) l.send({ t: 'state', state: this.state });
  }
  private beats = 0;

  private hostTick() {
    const s = this.state;
    if (s?.hostReadOnly) return; // the host's own player decides what comes next
    if (!s?.playback.track || !s.playback.playing) return;
    // Unknown length: the host's player moving on tells us when it ended.
    if (!(s.playback.track.durationMs > 0)) return;
    const pos = positionAt(s.playback, this.now());
    if (pos < s.playback.track.durationMs - 300) return;
    if (s.queue.length) {
      this.endedAt = 0;
      this.setState(advance(s, this.now()));
    } else {
      // Give the host's own player a moment to autoplay something.
      if (!this.endedAt) this.endedAt = this.now();
      else if (this.now() - this.endedAt > AUTOPLAY_WAIT_MS) {
        this.endedAt = 0;
        this.setState(advance(s, this.now()));
      }
    }
  }

  // ---- guest side

  private onHostLink(link: Link) {
    this.hostLink = link;
    this.heard.set(link.remoteId, this.now());
    this.beats = 0;
    link.onMessage = (msg) => {
      this.heard.set(link.remoteId, this.now());
      this.onHostMessage(msg);
    };
    link.onClose = () => {
      if (this.hostLink !== link || this.phase === 'ended') return;
      this.hostLink = null;
      this.phase = 'reconnecting';
      this.emit();
      this.room?.reconnect();
      const since = this.now();
      const giveUp = setInterval(() => {
        if (this.phase !== 'reconnecting') clearInterval(giveUp);
        else if (this.now() - since > RECONNECT_GIVE_UP_MS) {
          clearInterval(giveUp);
          this.finish('ended');
        }
      }, 1000);
      this.timers.push(giveUp);
    };
    const p = this.opts.profile();
    link.send({ t: 'hello', name: p.name, platform: p.platform, version: PROTOCOL_VERSION });
    for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 200);
  }

  private onHostMessage(msg: WireMessage) {
    switch (msg.t) {
      case 'welcome':
      case 'state': {
        const state = cleanState(msg.state);
        if (!state) return;
        if (msg.t === 'welcome') {
          this.phase = 'connected';
          this.error = undefined;
        } else if (this.state && state.version < this.state.version && state.hostId === this.state.hostId) return;
        this.setState(state);
        break;
      }
      case 'link':
        if (msg.secret !== '' && !isValidSecret(String(msg.secret))) return;
        this.newSecret = msg.secret;
        this.relinked = true;
        this.emit();
        break;
      case 'pong':
        this.clock.addSample(msg.t0, msg.t1, this.now());
        break;
      case 'error':
        this.error = String(msg.message).slice(0, 200);
        this.emit();
        break;
      case 'bye':
        this.finish(msg.reason === 'kicked' ? 'kicked' : 'ended');
        break;
    }
  }

  private ping() {
    // Over the relays a few at first, for the clock, and then only to stay alive.
    if (this.hostLink?.relayed && ++this.beats > 8 && this.beats % 3) return;
    this.hostLink?.send({ t: 'ping', id: ++this.pingId, t0: this.now() });
  }

  // ---- player following

  /** Do we look songs up for everybody on this platform? Keeps API use independent of the number of listeners. */
  private isResolver(platform: Platform): boolean {
    return !!this.state && resolverOf(this.state, platform) === this.myId;
  }

  /**
   * Matches songs to our platform ahead of time. The resolver does the current
   * song and the whole queue (so the next song is ready before it starts, and
   * queue changes are picked up right away); the others only step in for the
   * current or next song when it stays unmatched.
   */
  private resolveAhead(a: PlayerAdapter) {
    const s = this.state;
    if (!s) return;
    const now = this.now();
    const key = (t: Track) => `${t.key}|${a.platform}`;
    const need = (t: Track | null | undefined): t is Track =>
      !!t && !t.ids[a.platform] && !t.notFound?.includes(a.platform) && now - (this.resolvedAt.get(key(t)) ?? 0) > RESOLVE_SETTLE_MS;

    let todo: Track[];
    if (this.isResolver(a.platform)) {
      todo = [s.playback.track, ...s.queue.map((q) => q.track)].filter(need);
    } else {
      todo = [];
      for (const t of [s.playback.track, s.queue[0]?.track]) {
        if (!need(t)) continue;
        const since = this.unresolvedSince.get(t.key) ?? now;
        this.unresolvedSince.set(t.key, since);
        if (now - since > RESOLVE_FALLBACK_MS) todo.push(t);
      }
    }
    if (this.resolving.size) return;
    const next = todo.find((t) => (this.resolveRetry.get(key(t))?.at ?? 0) <= now);
    if (next) void this.resolveTrack(next, a.platform, a);
  }

  private async resolveTrack(track: Track, platform: Platform, a: PlayerAdapter) {
    const k = `${track.key}|${platform}`;
    if (this.resolving.has(k)) return;
    this.resolving.add(k);
    try {
      const id = this.found.has(k) ? this.found.get(k)! : await a.resolve(track);
      this.found.set(k, id);
      this.resolveRetry.delete(k);
      this.resolvedAt.set(k, this.now());
      this.dispatch({ type: 'resolve', trackKey: track.key, platform, id });
    } catch {
      // Back off: 5 s, 10 s, 20 s… up to a minute (rate limits, page not ready).
      const fails = (this.resolveRetry.get(k)?.fails ?? 0) + 1;
      this.resolveRetry.set(k, { fails, at: this.now() + Math.min(60_000, 5000 * 2 ** (fails - 1)) });
    } finally {
      this.resolving.delete(k);
      // Next one soon (the queue may hold more), spaced out to stay gentle on rate limits.
      if (this.phase === 'connected') setTimeout(() => this.opts.adapter() && this.resolveAhead(this.opts.adapter()!), 1000);
    }
  }

  /** How far is our player from the jam? Only from reports that say something about that. */
  private measure(r: PlayerReport) {
    const s = this.state, p = s?.playback, a = this.opts.adapter();
    if (!s || !p?.track || !a || this.phase !== 'connected' || !p.playing || !r.playing || r.trackId !== this.idOn(p.track, a.platform) || r.at - this.lastCmdAt < SETTLE_MS) {
      this.off = [];
      return;
    }
    // Another moment in the jam: what we measured was about the old one.
    const about = `${p.track.key}|${p.updatedAt}|${p.positionMs}`;
    if (about !== this.offFor) this.off = [];
    this.offFor = about;
    const at = r.at + (this.role === 'host' ? 0 : this.clock.offset);
    this.off.push({ at: r.at, ms: r.positionMs - positionAt(p, at) });
    if (this.off.length > 4) this.off.shift();
  }

  /** The distance, once the reports agree about it. null: not yet. */
  private distance(): number | null {
    const [a, b] = this.off.slice(-2);
    if (!a || !b) return null;
    if (Math.abs(a.ms - b.ms) < 45) return (a.ms + b.ms) / 2;
    if (this.off.length < 3) return null;
    // A player that is not precise about where it is.
    const all = this.off.map((x) => x.ms).sort((x, y) => x - y), mid = (all[1]! + all[all.length - 2]!) / 2;
    return Math.abs(mid) > (all[all.length - 1]! - all[0]!) / 2 ? mid : null;
  }

  /** Playing the same song, but not at the same moment. */
  private async stayInStep(a: PlayerAdapter, p: JamState['playback'], expected: number) {
    const ms = this.distance();
    if (ms === null) return;
    const left = (p.track!.durationMs || Infinity) - expected;
    if (this.role === 'host') {
      // The host's player is the reference: when it started late or had to buffer, the jam moves to it instead of
      // yanking the music back and forth.
      // Small steps only when four reports agree: a player that guesses would keep everybody busy.
      const all = this.off.map((x) => x.ms), spread = Math.max(...all) - Math.min(...all);
      if (Math.abs(ms) <= ANCHOR_MS || left < 1500 || (Math.abs(ms) < 90 && (all.length < 4 || Math.abs(ms) < spread * 0.75))) return;
      this.off = [];
      const now = this.now(), s = structuredClone(this.state!);
      s.playback.positionMs = Math.max(0, positionAt(p, now) + ms);
      s.playback.updatedAt = now;
      s.version++;
      this.setState(s);
      return;
    }
    if (this.landed) {
      // Learn from where the last jump ended up.
      if (Math.abs(ms) < 3000) this.lead[this.landed] = Math.max(-500, Math.min(4000, this.lead[this.landed] - ms * 0.7));
      this.landed = null;
    }
    const slides = !!a.setRate && this.now() > this.noRateUntil;
    const often = this.jumps >= JUMPS_FREE, far = slides ? JUMP_MS : often ? JUMP_NO_RATE_MS * 1.6 : JUMP_NO_RATE_MS;
    if (Math.abs(ms) > far && !(often && Math.abs(ms) < 3000 && this.now() - this.lastCmdAt < JUMP_AGAIN_MS)) {
      if (left < 5000) return; // the next song starts soon, together
      this.jumps++;
      if (this.rate !== 1) await this.setRate(a, 1);
      this.landed = 'seek';
      await this.cmd(() => a.seek(Math.max(0, expected + this.lead.seek + this.soundDelay())));
      return;
    }
    if (!slides) return;
    const rate = Math.abs(ms) <= RATE_OK_MS ? 1 : Math.round((1 - Math.max(-RATE_MAX, Math.min(RATE_MAX, ms / 4000))) * 1000) / 1000;
    if (rate !== this.rate) await this.setRate(a, rate);
  }

  private async setRate(a: PlayerAdapter, rate: number) {
    try {
      await a.setRate!(rate);
      this.rate = rate;
    } catch {
      this.rate = 1;
      this.noRateUntil = this.now() + RATE_RETRY_MS;
    }
  }

  private async cmd(fn: () => Promise<void>) {
    this.off = [];
    this.lastCmdAt = this.now();
    try {
      await fn();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.emit();
    }
    this.lastCmdAt = this.now();
  }

  private async syncPlayer() {
    const a = this.opts.adapter();
    const s = this.state;
    if (!a || !s || this.phase !== 'connected' || a.status() !== 'ready') return;
    this.resolveAhead(a);
    const readOnly = !!a.readOnly?.();
    if (this.role === 'host') this.setHostReadOnly(readOnly);
    if (readOnly) return; // we can't control this player: never send it commands
    const p = s.playback;
    const r = this.report && this.now() - this.report.at < 6000 ? this.report : null;

    if (!p.track) {
      if (r?.playing && this.now() - this.lastCmdAt > GRACE_MS && this.role !== 'host') await this.cmd(() => a.pause());
      return;
    }
    const id = this.idOn(p.track, a.platform);
    const wasNotFound = this.notFound;
    this.notFound = !id && (!!p.track.notFound?.includes(a.platform) || this.found.has(`${p.track.key}|${a.platform}`));
    if (wasNotFound !== this.notFound) this.emit();
    if (!id) {
      // resolveAhead() is looking it up; meanwhile keep quiet if it can't be found.
      // A player we just took over still plays its own song: hush it until the match is in.
      const quiet = this.notFound || this.now() < this.followUntil;
      if (quiet && r?.playing && this.now() - this.lastCmdAt > GRACE_MS) await this.cmd(() => a.pause());
      return;
    }
    if (this.now() - this.lastCmdAt < 1500) return;

    const expected = positionAt(p, this.hostNow());
    if (!r || r.trackId !== id) {
      const waiting = !!r && this.switching?.id === r.trackId && this.now() - this.switching.at < SWITCH_WAIT_MS;
      // At its end already: do not start it once more for the last second.
      const over = !!r?.trackId && p.playing && p.track.durationMs > 0 && p.track.durationMs - expected < ENDED_MS;
      if (!waiting && !over && this.now() - this.lastCmdAt > GRACE_MS) {
        this.loading = { key: p.track.key, was: new Set([...(this.loading?.was ?? []), r?.trackId ?? null, this.asked]), at: this.now() };
        this.loading.was.delete(id);
        this.asked = id;
        this.rate = 1;
        this.jumps = 0;
        this.landed = p.playing && this.role === 'guest' ? 'load' : null;
        await this.cmd(() => a.load(id, Math.max(0, expected + (p.playing && this.role === 'guest' ? this.lead.load : 0) + this.soundDelay()), p.playing));
      }
      return;
    }
    if (r.playing !== p.playing) {
      await this.cmd(() => (p.playing ? a.play() : a.pause()));
      return;
    }
    if (p.playing) return this.stayInStep(a, p, expected);
    if (this.rate !== 1) await this.setRate(a, 1);
    // Paused: only the place counts.
    if (Math.abs(r.positionMs - expected) > SEEK_TOLERANCE_MS * 2) {
      if (this.role === 'host' && r.at > p.updatedAt) this.applyAsHost(this.myId, { type: 'seek', positionMs: r.positionMs });
      else await this.cmd(() => a.seek(expected));
    }
  }
}
