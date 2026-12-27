/**
 * The jam plays in the YouTube Music app that someone already has on their phone, instead of in ours. Android lets an app
 * with "notification access" see and press the buttons of every media player (that is also how a watch does it): see
 * MusicApps.java. Nothing in that app is changed, and it needs no login here.
 *
 * To the jam it looks like the page of YouTube Music (players.ts): the same commands, the same reports. Two things are
 * different. The app tells a title and an artist but no id, so we look the song up. And there is no sure way to start one
 * song from outside, so there are a few, tried in turn until the right song plays.
 *
 * Looking songs up still happens in the page of YouTube Music, which stays silent then.
 */
import { bestMatch, normalize, scoreCandidate, similarity, MATCH_THRESHOLD, type Candidate, type PlayerReport, type Track } from '@lt/core';
import type { MusicState, StartWay } from './native/types';

type Found = Candidate & { album?: string; artwork?: string };
export interface PhoneDeps {
  /** False: this way cannot work now. True only says that it was tried. */
  start(way: StartWay, song: { id: string; title: string; artist: string }): Promise<boolean>;
  press(cmd: 'play' | 'pause' | 'next' | 'prev' | 'seek', positionMs?: number): void;
  search(query: string): Promise<Found[]>;
  /** What the jam knows about the song with this id. */
  trackOf(id: string): Track | undefined;
  report(r: PlayerReport & { ad: boolean }): void;
  now?(): number;
  wait?(ms: number): Promise<void>;
}

/** Without a word from the app about it: `uri` is exact, `search` starts a song without leaving where you are, `open` shows the app. */
const WAYS: StartWay[] = ['uri', 'search', 'open'];
/** This long to start playing the right song. An app that has to start first needs more. */
const PATIENCE: Record<StartWay, number> = { uri: 4000, search: 6000, open: 12_000, ask: 0 };
/** A song that would not start is tried again after this long. In between a notification asks for a tap. */
const RETRY_MS = 30_000;
/** Two times nothing: that way does not work with this app. */
const GIVE_UP = 2;

const splitArtists = (s: string): string[] => s.split(/\s*(?:,|&|•|·|\bfeat\.?|\bft\.?|\band\b|\ben\b|×|\bx\b)\s*/i).map((a) => a.trim()).filter(Boolean);
const keyOf = (s: MusicState): string => `${normalize(s.title)}|${normalize(s.artist)}|${Math.round(s.durationMs / 5000)}`;
const plain = (s: MusicState) => ({ id: '', title: s.title, artists: [s.artist, ...splitArtists(s.artist)], durationMs: s.durationMs || undefined });

export class Phone {
  private s: MusicState | null = null;
  private heard = 0;
  /** Song details of the app -> the song on YouTube Music. null: looked for, not found. */
  private known = new Map<string, Found | null>();
  private looking = new Set<string>();
  private job: { id: string; done: Promise<void> } | null = null;
  /** `was`: what the app was playing then. That is still nobody's choice. */
  private failed: { id: string; at: number; was: string } | null = null;
  private fails: Partial<Record<StartWay, number>> = {};
  private now: () => number;
  private wait: (ms: number) => Promise<void>;

  constructor(private d: PhoneDeps) {
    this.now = d.now ?? Date.now;
    this.wait = d.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Another app was chosen: what we learned about the old one says nothing. */
  reset(): void { this.s = null; this.known.clear(); this.fails = {}; this.failed = null; this.job = null; }

  /** The app plays something else, pauses, or moved. null: it is closed. */
  hear(s: MusicState | null): void { this.s = s; this.heard = this.now(); this.tell(); }
  get state(): MusicState | null { return this.s; }

  position(): number { const s = this.s; return !s ? 0 : Math.max(0, s.positionMs + (s.playing ? this.now() - this.heard : 0)); }

  /** Once a second, like the page does. */
  tell(): void {
    const at = this.now(), base = { at, ad: false };
    // Halfway to another song: what still plays is nobody's choice.
    if (this.job || !this.s?.title || this.failed?.was === keyOf(this.s)) return this.d.report({ ...base, trackId: null, positionMs: 0, playing: false });
    const s = this.s, id = this.idOf(s);
    if (id === undefined) { void this.look(s); return this.d.report({ ...base, trackId: `?${keyOf(s)}`, positionMs: this.position(), playing: s.playing }); }
    if (id === null) return this.d.report({ ...base, trackId: null, positionMs: 0, playing: false });
    const c = this.known.get(keyOf(s))!;
    this.d.report({ ...base, trackId: id, positionMs: this.position(), playing: s.playing, track: { key: `ytmusic:${id}`, title: c.title, artists: c.artists, album: c.album, durationMs: s.durationMs || c.durationMs || 0, artwork: c.artwork, ids: { ytmusic: id } } });
  }
  private idOf(s: MusicState): string | null | undefined { const c = this.known.get(keyOf(s)); return c === null ? null : c?.id; }

  /** Someone picked a song in the app itself. */
  private async look(s: MusicState): Promise<void> {
    const key = keyOf(s); if (this.looking.has(key)) return; this.looking.add(key);
    try {
      const ref = { title: s.title, artists: plain(s).artists, durationMs: s.durationMs }, list = await this.d.search(`${s.title} ${s.artist}`);
      const hit = bestMatch(ref, list) ?? list.find((c) => similarity(c.title, s.title) >= 0.5);
      this.known.set(key, (hit && list.find((c) => c.id === hit.id)) ?? null);
      if (this.s && keyOf(this.s) === key) this.tell();
    } catch { await this.wait(3000); /* the page is not ready: the next report asks again */ } finally { this.looking.delete(key); }
  }

  /** Is this what plays now? Then we also know its id from here on. */
  private plays(id: string, track: Track): boolean {
    const s = this.s; if (!s?.title) return false;
    if (this.idOf(s) !== id && scoreCandidate(track, plain(s)) < MATCH_THRESHOLD) return false;
    this.known.set(keyOf(s), { id, title: track.title, artists: track.artists, album: track.album, durationMs: track.durationMs || s.durationMs, artwork: track.artwork });
    return true;
  }

  play(): void { this.d.press('play'); }
  pause(): void { this.d.press('pause'); }
  seek(positionMs: number): void { this.d.press('seek', positionMs); }

  /** Starts a song of the jam. The jam asks again and again while another one plays, so the same question gets the same answer. */
  load(id: string, positionMs: number, playing: boolean): Promise<void> {
    if (this.job?.id === id) return this.job.done;
    if (this.failed?.id === id && this.now() - this.failed.at < RETRY_MS) return Promise.resolve();
    const job = { id, done: Promise.resolve() }; this.job = job;
    job.done = this.start(id, positionMs, playing, () => this.job === job).finally(() => { if (this.job === job) this.job = null; });
    return job.done;
  }
  /** The jam can ask for a song just before it tells which one that is. */
  private async meant(id: string): Promise<Track | undefined> {
    for (let i = 0; ; i++) { const t = this.d.trackOf(id); if (t || i > 4) return t; await this.wait(100); }
  }
  private async start(id: string, positionMs: number, playing: boolean, still: () => boolean): Promise<void> {
    const began = this.now(), track = (await this.meant(id)) ?? (await this.d.search(id).catch(() => [])).filter((c) => c.id === id).map((c): Track => ({ key: `ytmusic:${id}`, title: c.title, artists: c.artists, durationMs: c.durationMs ?? 0, ids: { ytmusic: id } }))[0];
    if (!track) return;
    const song = { id, title: track.title, artist: track.artists.join(', ') };
    let there = this.plays(id, track);
    for (const way of WAYS) {
      if (there || !still()) break;
      if ((this.fails[way] ?? 0) >= GIVE_UP || !(await this.d.start(way, song))) continue;
      for (const end = this.now() + PATIENCE[way]; this.now() < end && still() && !(there = this.plays(id, track)); ) await this.wait(200);
      if (still()) this.fails[way] = there ? 0 : (this.fails[way] ?? 0) + 1;
    }
    if (!still()) return;
    if (!there) {
      this.failed = { id, at: this.now(), was: this.s?.title ? keyOf(this.s) : '' }; this.fails = {};
      if (this.s?.playing) this.pause();
      await this.d.start('ask', song); return;
    }
    this.failed = null;
    const target = positionMs + (playing ? this.now() - began : 0);
    if (Math.abs(this.position() - target) > 1500) this.seek(target);
    if (this.s?.playing !== playing) { if (playing) this.play(); else this.pause(); }
  }
}
