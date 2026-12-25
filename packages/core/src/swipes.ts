/* What someone keeps while swiping (Listen Together): the same as `eyn-lt-swipe` on the website. The app, the website and EYN
 * Pass put it together in exactly the same way. This file is in packages/core/src of `listen-together` and of `eyn-pass`, and
 * js/swipe-merge.js in `website` does the same: change them together. See "One save for swiping" in docs/sync.md of `eyn-pass`. */

export interface SwipeList { id: string; name: string; /** [YouTube id, title, artist], newest first */ songs: [string, string, string][] }
/**
 * `taste` is only what was chosen at the start (`g:<genre>`) and what older versions counted. `edits` is there for songs and
 * lists that were taken away at least once: when that was, below zero while it is gone. So nothing comes back by itself.
 */
export interface SwipeState { format: 1; lists: SwipeList[]; into: string; seen: Record<string, 0 | 1>; taste: Record<string, [number, number]>; edits: Record<string, number> }

const ID = /^[\w-]{11}$/;
const text = (x: unknown, n: number) => String(x ?? '').slice(0, n);
const ours = (o: unknown): [string, unknown][] => Object.entries((o && typeof o === 'object' ? o : {}) as Record<string, unknown>);

export function cleanSwipe(v: unknown): SwipeState {
  const s = (v ?? {}) as Partial<SwipeState>, out: SwipeState = { format: 1, lists: [], into: '', seen: {}, taste: {}, edits: {} };
  for (const l of Array.isArray(s.lists) ? s.lists.slice(0, 100) : []) if (l && Array.isArray(l.songs)) out.lists.push({ id: text(l.id, 40), name: text(l.name, 60), songs: l.songs.filter((x) => Array.isArray(x) && ID.test(x[0])).slice(0, 2000).map((x) => [x[0], text(x[1], 200), text(x[2], 200)]) });
  for (const [k, yes] of ours(s.seen)) if (ID.test(k)) out.seen[k] = yes ? 1 : 0;
  for (const [k, x] of ours(s.taste)) if (Array.isArray(x) && x[0] >= 0 && x[1] > 0) out.taste[text(k, 80)] = [Number(x[0]), Number(x[1])];
  for (const [k, at] of ours(s.edits)) if (Number.isFinite(at) && at) out.edits[text(k, 60)] = Number(at);
  if (!out.lists.length) out.lists.push({ id: 'likes', name: '', songs: [] });
  out.into = out.lists.some((l) => l.id === s.into) ? text(s.into, 40) : out.lists[0]!.id;
  return out;
}
/** Everything of `there`, with what only `here` knows. `here` decides in which list new songs go. */
export function mergeSwipe(there: SwipeState, here: SwipeState): SwipeState {
  const out = cleanSwipe(there), o = cleanSwipe(here);
  for (const [k, at] of Object.entries(o.edits)) if (Math.abs(at) > Math.abs(out.edits[k] ?? 0)) out.edits[k] = at;
  for (const [k, yes] of Object.entries(o.seen)) out.seen[k] = yes || out.seen[k] ? 1 : 0;
  for (const [k, x] of Object.entries(o.taste)) { const m = out.taste[k]; if (!m || x[1] > m[1] || (x[1] === m[1] && x[0] > m[0])) out.taste[k] = x; }
  for (const l of o.lists) {
    const m = out.lists.find((x) => x.id === l.id);
    if (!m) { if (l.songs.length || l.id !== 'likes') out.lists.push(l); continue; }
    const have = new Set(m.songs.map((s) => s[0]));
    m.songs = [...l.songs.filter((s) => !have.has(s[0])), ...m.songs].slice(0, 2000);
  }
  const gone = (k: string) => (out.edits[k] ?? 0) < 0;
  out.lists = out.lists.filter((l) => l.id === 'likes' || !gone(`list:${l.id}`));
  for (const l of out.lists) l.songs = l.songs.filter((s) => !gone(`${l.id}:${s[0]}`));
  return cleanSwipe({ ...out, into: o.into });
}
/** The order and the list that is open do not count, or two devices would keep answering each other. */
export function sameSwipe(a: SwipeState, b: SwipeState): boolean {
  const of = (s: SwipeState) => JSON.stringify([s.lists.map((l) => [l.id, l.name, l.songs.map((x) => x[0]).sort()]).sort((x, y) => (x[0]! < y[0]! ? -1 : 1)), ...[s.seen, s.taste, s.edits].map((o) => Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1)))]);
  return of(a) === of(b);
}
/** Adds a song to a list or takes it out, so that other devices understand it. */
export function setSong(s: SwipeState, list: string, song: SwipeList['songs'][number], on: boolean, now = Date.now()): void {
  const l = s.lists.find((x) => x.id === list), key = `${list}:${song[0]}`;
  if (!l) return;
  l.songs = l.songs.filter((x) => x[0] !== song[0]);
  if (on) l.songs.unshift(song);
  if (!on || key in s.edits) s.edits[key] = on ? now : -now;
}
export const swipeEmpty = (s: SwipeState): boolean => !Object.keys(s.seen).length && !s.lists.some((l) => l.songs.length);
