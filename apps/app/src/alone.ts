import type { PlayerReport } from '@lt/core';
import type { Song } from './native/types';

/** A paused song leaves the notifications after this long. */
const LEAVE_MS = 10 * 60_000;
/** The player reports every second. The system counts on by itself, so only a jump is worth telling. */
const JUMP_MS = 2500;

/** What YouTube Music plays while there is no jam, for the player of the system. */
export class Alone {
  private song: Song | null = null;
  private id = '';
  private told = 0;
  private heard = 0;

  /** The song to show, or null. `changed` is false when the system knows it already. */
  report(r: PlayerReport & { ad: boolean }, now = Date.now()): { song: Song | null; changed: boolean } {
    // An ad says nothing about the song.
    if (r.ad) return { song: this.song, changed: false };
    if (r.playing) this.heard = now;
    const old = this.song, t = r.track;
    if (!r.trackId || (!r.playing && now - this.heard > LEAVE_MS)) { this.song = null; this.id = ''; return { song: null, changed: !!old }; }
    // The details of a new song come a moment later. A song that is only there, from last time, is not playing yet.
    if (!t || (!old && !r.playing)) return { song: old, changed: false };
    const song: Song = { title: t.title, artist: t.artists.join(', '), artwork: t.artwork ?? '', duration: t.durationMs, playing: r.playing, position: r.positionMs, mayPlay: true, maySkip: true, maySeek: true };
    const should = old ? old.position + (old.playing ? now - this.told : 0) : 0;
    const same = !!old && this.id === r.trackId && old.title === song.title && old.artist === song.artist && old.artwork === song.artwork && old.duration === song.duration && old.playing === song.playing && Math.abs(song.position - should) < JUMP_MS;
    if (same) return { song: old, changed: false };
    this.song = song; this.id = r.trackId; this.told = now;
    return { song, changed: true };
  }
  /** It plays somewhere else now. */
  stop(): void { this.song = null; this.id = ''; }
  /** What the system should show again when a jam is over. */
  current(now = Date.now()): Song | null {
    if (this.song?.playing) { this.song = { ...this.song, position: this.song.position + now - this.told }; this.told = now; }
    return this.song;
  }
}
