import type { Track } from './types';

/**
 * Suggestions for swiping. The same sums are in tools/listen-together/swipe/index.html of the website repo: change them
 * together. Everything runs on the device; nobody hears what you like.
 *
 * Every artist is a point (`vec`, made by .github/songs/music.py of the website repo): artists with the same genres, years and
 * language are close together. What you keep and skip bends a landscape over those points (a Gaussian process), and for every card we
 * draw one landscape that fits what we know so far and take its highest song (Thompson sampling). So it goes on with what you
 * like, and looks around exactly where it does not know you yet.
 */
export interface Catalog {
  genres: string[];
  /** [name, genres] */
  artists: [string, number[]][];
  /** [title, artists, YouTube id, year or 0, how known it is (10 × log2 of the listeners), seconds or 0], best known first */
  songs: [string, number[], string, number, number, number][];
  dims: number;
  /** `dims` numbers per artist. */
  vec: Int8Array;
}
export type Song = Catalog['songs'][number];
/** What someone chose, oldest first: the YouTube id, and whether it was kept. */
export type Choices = [string, boolean][];
export interface Pick { song: Song; /** The artist you kept that this looks like most. Empty: something new. */ like: string }
export const SONGS_URL = 'https://everythingyouneed.dev/tools/listen-together/swipe/';

/** How far likes reach: with 0.55, half of a like is left at an angle of about 38 degrees. */
const REACH = 0.55;
/** How much a card depends on chance. More looks around longer, and then people keep fewer songs (tried on made-up listeners). */
const EXPLORE = 0.1;
const WAVES = 96;
const SPREAD = 0.13;
const NOISE = 0.2;
/** Artists that count at most, or a card takes too long. The last ones chosen stay. */
const MOST = 260;

const normal = (random: () => number) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

export class Taster {
  private c: Catalog;
  private random: () => number;
  private x: Float32Array;
  private waves: Float32Array;
  private near = new Map<number, Float32Array>();
  /** Per artist: kept, heard, when. */
  private heard = new Map<number, [number, number, number]>();
  private years = new Map<number, [number, number]>();
  /** Artists of a genre someone chose at the start. */
  private asked: Uint8Array;
  private yes = 0;
  private all = 0;
  private turn = 0;
  private recent: number[] = [];
  private byId: Map<string, Song>;
  /** Chosen before, and not in the songs we have so far. */
  private later = new Map<string, boolean>();
  readonly seen = new Set<string>();

  constructor(c: Catalog, choices: Choices = [], genres: readonly string[] = [], random: () => number = Math.random) {
    this.c = c; this.random = random;
    const n = c.artists.length, d = c.dims;
    this.x = new Float32Array(n * d);
    for (let i = 0; i < this.x.length; i++) this.x[i] = c.vec[i]! / 127;
    // Waves over the points, to draw a random landscape from (random Fourier features).
    const w = new Float32Array(WAVES * d), b = new Float32Array(WAVES);
    for (let i = 0; i < w.length; i++) w[i] = normal(random) / REACH;
    for (let k = 0; k < WAVES; k++) b[k] = random() * 2 * Math.PI;
    this.waves = new Float32Array(n * WAVES);
    for (let a = 0; a < n; a++) for (let k = 0; k < WAVES; k++) {
      let s = b[k]!;
      for (let i = 0; i < d; i++) s += this.x[a * d + i]! * w[k * d + i]!;
      this.waves[a * WAVES + k] = Math.cos(s);
    }
    this.byId = new Map(c.songs.map((s) => [s[2], s]));
    // Genres someone chose at the start: as if they kept a few well-known artists of each.
    const asked = new Set(genres.map((g) => c.genres.indexOf(g)));
    this.asked = Uint8Array.from(c.artists, ([, of]) => (of.some((g) => asked.has(g)) ? 1 : 0));
    for (const g of genres) {
      const at = c.genres.indexOf(g), who = new Set<number>();
      for (const s of c.songs) { if (c.artists[s[1][0]!]![1].slice(0, 3).includes(at)) who.add(s[1][0]!); if (who.size >= 6) break; }
      for (const a of who) this.heard.set(a, [0.6, 0.6, 0]);
    }
    this.remember(choices);
  }
  /** What someone chose before, or on another device. */
  remember(choices: Choices): void {
    for (const [id, yes] of choices) {
      if (this.seen.has(id)) continue;
      const s = this.byId.get(id);
      this.seen.add(id);
      if (s) this.learn(s, yes); else this.later.set(id, yes);
    }
    this.recent = this.recent.slice(-8);
  }
  /** Songs that came in later (the longer list). */
  add(songs: Song[]): void {
    const { recent } = this;
    for (const s of songs) if (!this.byId.has(s[2])) {
      this.c.songs.push(s); this.byId.set(s[2], s);
      const yes = this.later.get(s[2]);
      if (yes !== undefined) { this.recent = []; this.learn(s, yes); this.later.delete(s[2]); }
    }
    this.recent = recent;
  }

  learn(s: Song, yes: boolean, by = 1): void {
    const a = s[1][0]!, h = this.heard.get(a) ?? [0, 0, 0], y = s[3] ? Math.floor(s[3] / 10) : 0, e = this.years.get(y) ?? [0, 0];
    this.heard.set(a, [Math.max(0, h[0] + (yes ? by : 0)), Math.max(0, h[1] + by), ++this.turn]);
    this.years.set(y, [Math.max(0, e[0] + (yes ? by : 0)), Math.max(0, e[1] + by)]);
    if (this.heard.get(a)![1] < 0.01) this.heard.delete(a);
    this.yes += yes ? by : 0; this.all += by;
    if (by > 0) { this.seen.add(s[2]); this.recent.push(a); } else { this.seen.delete(s[2]); this.recent.pop(); }
  }
  private column(a: number): Float32Array {
    let out = this.near.get(a);
    if (!out) {
      const n = this.c.artists.length, d = this.c.dims, x = this.x;
      out = new Float32Array(n);
      for (let j = 0; j < n; j++) {
        let s = 0;
        for (let i = 0; i < d; i++) { const v = x[a * d + i]! - x[j * d + i]!; s += v * v; }
        out[j] = Math.exp(-s / (2 * REACH * REACH));
      }
      out[a] = 1;
      this.near.set(a, out);
    }
    return out;
  }
  /** One landscape that fits what we know: how much this person would like each artist. */
  private landscape(): Float32Array {
    const n = this.c.artists.length, out = new Float32Array(n), w = Array.from({ length: WAVES }, () => EXPLORE * normal(this.random) * Math.sqrt((2 * SPREAD) / WAVES));
    for (let a = 0; a < n; a++) { let s = 0; for (let k = 0; k < WAVES; k++) s += this.waves[a * WAVES + k]! * w[k]!; out[a] = s; }
    const who = [...this.heard].sort((p, q) => q[1][2] - p[1][2]).slice(0, MOST), m = who.length;
    if (!m) return out;
    const base = (this.yes + 1) / (this.all + 3), cols = who.map(([a]) => this.column(a));
    // Solve (K + noise) z = what we saw − this landscape, with Cholesky.
    const K = new Float64Array(m * m), z = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const [a, [yes, all]] = who[i]!, noise = NOISE / all;
      z[i] = yes / all - base - out[a]! - EXPLORE * normal(this.random) * Math.sqrt(noise);
      for (let j = 0; j <= i; j++) K[i * m + j] = SPREAD * cols[i]![who[j]![0]]! + (i === j ? noise : 0);
    }
    for (let i = 0; i < m; i++) for (let j = 0; j <= i; j++) {
      let s = K[i * m + j]!;
      for (let k = 0; k < j; k++) s -= K[i * m + k]! * K[j * m + k]!;
      K[i * m + j] = i === j ? Math.sqrt(Math.max(s, 1e-9)) : s / K[j * m + j]!;
    }
    for (let i = 0; i < m; i++) { let s = z[i]!; for (let k = 0; k < i; k++) s -= K[i * m + k]! * z[k]!; z[i] = s / K[i * m + i]!; }
    for (let i = m - 1; i >= 0; i--) { let s = z[i]!; for (let k = i + 1; k < m; k++) s -= K[k * m + i]! * z[k]!; z[i] = s / K[i * m + i]!; }
    for (let i = 0; i < m; i++) { const f = z[i]! * SPREAD, c = cols[i]!; for (let a = 0; a < n; a++) out[a]! += f * c[a]!; }
    return out;
  }
  pick(): Pick | null {
    const { songs } = this.c;
    if (!songs.length) return null;
    const f = this.landscape(), last = new Set(this.recent.slice(-8)), top = songs[0]![4], base = (this.yes + 1) / (this.all + 3);
    // Someone new hears what most people know. That fades as we learn.
    const known = 0.55 / (1 + this.all / 20) + 0.1;
    // Who chose hip-hop, hears hip-hop first. That fades too: what you keep says more.
    const asked = 0.5 / (1 + this.all / 25);
    const era = new Map([...this.years].filter(([y]) => y).map(([y, [yes, all]]) => [y, ((yes + 4 * base) / (all + 4) - base) * 0.35]));
    let best: Song | null = null, high = -Infinity;
    for (const calm of [true, false]) {
      for (const s of songs) {
        if (this.seen.has(s[2]) || (calm && s[1].some((a) => last.has(a)))) continue;
        const v = f[s[1][0]!]! + asked * this.asked[s[1][0]!]! + (known * (s[4] - top)) / 100 + (era.get(Math.floor(s[3] / 10)) ?? 0) + this.random() * 0.03;
        if (v > high) { high = v; best = s; }
      }
      if (best) break;
    }
    if (!best) return null;
    const a = best[1][0]!;
    let like = '', most = 0.42;
    for (const [b, [yes, all, when]] of this.heard) if (b !== a && when && all && yes / all > 0.5) { const v = this.column(b)[a]!; if (v > most) { most = v; like = this.c.artists[b]![0]; } }
    return { song: best, like: (this.heard.get(a)?.[0] ?? 0) >= 1 ? this.c.artists[a]![0] : like };
  }
}

/** Puts the files of the website together. `more` can come later. */
export function readCatalog(main: unknown, vec: ArrayBuffer): Catalog | null {
  const m = main as { format?: number } & Catalog;
  if (m?.format !== 2 || !Array.isArray(m.genres) || !Array.isArray(m.artists) || !Number.isInteger(m.dims) || vec.byteLength !== m.artists.length * m.dims) return null;
  return { genres: m.genres, artists: m.artists, songs: readSongs(m), dims: m.dims, vec: new Int8Array(vec) };
}
export function readSongs(v: unknown): Song[] {
  const list = (v as Catalog)?.songs;
  return Array.isArray(list) ? list.filter((s) => Array.isArray(s) && typeof s[0] === 'string' && Array.isArray(s[1]) && s[1].length > 0 && /^[\w-]{11}$/.test(s[2])) : [];
}
export const artistsOf = (c: Catalog, s: Song): string[] => s[1].map((a) => c.artists[a]![0]);
export const genresOf = (c: Catalog, s: Song): string[] => c.artists[s[1][0]!]![1].slice(0, 3).map((g) => c.genres[g]!);
/** A YouTube id also plays on YouTube Music. */
export function songTrack(c: Catalog, s: Song): Track {
  return { key: `yt:${s[2]}`, title: s[0], artists: artistsOf(c, s), durationMs: 0, artwork: `https://i.ytimg.com/vi/${s[2]}/mqdefault.jpg`, ids: { ytmusic: s[2] } };
}
