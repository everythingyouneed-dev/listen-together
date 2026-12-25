import type { Track } from './types';

/**
 * Suggestions for swiping. The same sums are in tools/listen-together/swipe/index.html of the website repo: change them
 * together. Everything runs on the device; nobody hears what you like.
 */
export interface Catalog {
  genres: string[];
  artists: string[];
  /** [title, artists, YouTube id, year or 0, genres, how known it is, language] */
  songs: [string, number[], string, number, number[], number, number][];
}
export type Song = Catalog['songs'][number];
/** Per trait (g:rock, a:artist, y:1980, l:1860): how often kept, how often heard. */
export type Taste = Record<string, [number, number]>;
export const SONGS_URL = 'https://everythingyouneed.dev/tools/listen-together/swipe/songs.json';

const WEIGHT: Record<string, number> = { g: 1.5, a: 1.1, y: 0.7, l: 0.5 };
const logit = (p: number) => Math.log(p / (1 - p));

export function traits(c: Catalog, s: Song): string[] {
  return [
    ...s[4].map((g) => `g:${c.genres[g]}`),
    ...s[1].slice(0, 2).map((a) => `a:${c.artists[a]}`),
    ...(s[3] ? [`y:${Math.floor(s[3] / 10) * 10}`] : []),
    ...(s[6] ? [`l:${s[6]}`] : []),
  ];
}
/** The share of songs this person keeps. */
export function baseRate(taste: Taste): number {
  let yes = 0;
  let all = 0;
  for (const k in taste) if (k[0] === 'y') { yes += taste[k]![0]; all += taste[k]![1]; }
  return (yes + 2) / (all + 5);
}
/** How much more than average this person keeps songs with this trait. Heard little = little opinion. */
export function pull(taste: Taste, k: string, m: number): number {
  const [yes, all] = taste[k] ?? [0, 0];
  return all ? logit(Math.min(0.97, Math.max(0.03, (yes + 3 * m) / (all + 3)))) - logit(m) : 0;
}
export function score(c: Catalog, taste: Taste, s: Song, m = baseRate(taste)): number {
  const sum: Record<string, number> = {};
  const n: Record<string, number> = {};
  for (const k of traits(c, s)) {
    sum[k[0]!] = (sum[k[0]!] ?? 0) + pull(taste, k, m);
    n[k[0]!] = (n[k[0]!] ?? 0) + 1;
  }
  let out = Math.log(Math.max(1, s[5])) * 0.22; // well-known songs a little sooner
  for (const k in sum) out += (WEIGHT[k]! * sum[k]!) / Math.sqrt(n[k]!);
  return out;
}
/** Every sixth card is something different, or you keep hearing the same. */
export function pickSong(c: Catalog, taste: Taste, seen: ReadonlySet<string>, recentArtists: number[], turn: number, random = Math.random): Song | null {
  const last = new Set(recentArtists.slice(-10));
  const left = c.songs.filter((s) => !seen.has(s[2]));
  const calm = left.filter((s) => !s[1].some((a) => last.has(a)));
  const pool = calm.length >= 30 ? calm : left;
  if (!pool.length) return null;
  const m = baseRate(taste);
  const fresh = turn % 6 === 0 ? pool.filter((s) => s[4].every((g) => (taste[`g:${c.genres[g]}`]?.[1] ?? 0) < 2)).sort((a, b) => b[5] - a[5]).slice(0, 200) : [];
  const use: [number, Song][] = fresh.length ? fresh.map((s) => [0, s]) : pool.map((s): [number, Song] => [score(c, taste, s, m), s]).sort((a, b) => b[0] - a[0]).slice(0, 60);
  const top = use[0]![0];
  let sum = 0;
  const steps = use.map(([v]) => (sum += Math.exp((v - top) / 0.45)));
  const at = random() * sum;
  return (use[steps.findIndex((x) => x >= at)] ?? use[0]!)[1];
}
export function learn(c: Catalog, taste: Taste, s: Song, yes: boolean): Taste {
  const out = { ...taste };
  for (const k of traits(c, s)) {
    const [a, b] = out[k] ?? [0, 0];
    out[k] = [a + (yes ? 1 : 0), b + 1];
  }
  return out;
}
/** A YouTube id also plays on YouTube Music. The length is not known: the player tells it. */
export function songTrack(c: Catalog, s: Song): Track {
  return { key: `yt:${s[2]}`, title: s[0], artists: s[1].map((a) => c.artists[a]!), durationMs: 0, artwork: `https://i.ytimg.com/vi/${s[2]}/mqdefault.jpg`, ids: { ytmusic: s[2] } };
}
export function isCatalog(v: unknown): v is Catalog {
  const c = v as Catalog;
  return Array.isArray(c?.genres) && Array.isArray(c.artists) && Array.isArray(c.songs) && c.songs.length > 0 && c.songs.every((s) => Array.isArray(s) && typeof s[0] === 'string' && Array.isArray(s[1]) && /^[\w-]{11}$/.test(s[2]) && Array.isArray(s[4]));
}
