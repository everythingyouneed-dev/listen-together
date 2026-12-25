import { describe, expect, it } from 'vitest';
import { cleanSwipe, mergeSwipe, readCatalog, readSongs, sameSwipe, setSong, songTrack, Taster, type Catalog, type Choices, type Song } from '../src';

const id = (n: number) => `v${String(n).padStart(10, '0')}`;
const seeded = (x = 7) => () => (x = (x * 16807) % 2147483647) / 2147483647;
/** 6 groups of 40 artists, each around its own direction, with 5 songs per artist. */
function world(): Catalog {
  const r = seeded(3), dims = 12, groups = 6, artists: Catalog['artists'] = [], vec = new Int8Array(groups * 40 * dims);
  for (let a = 0; a < groups * 40; a++) {
    const g = a % groups, v = Array.from({ length: dims }, (_, i) => (i === g ? 1 : 0) + (r() - 0.5) * 0.5), l = Math.hypot(...v);
    v.forEach((x, i) => { vec[a * dims + i] = Math.round((x / l) * 127); });
    artists.push([`Artist ${a}`, [g]]);
  }
  const songs: Song[] = Array.from({ length: groups * 40 * 5 }, (_, i) => [`Song ${i}`, [i % (groups * 40)], id(i), 1960 + (i % 60), 180 - Math.floor(i / 12), 200]);
  return { genres: ['a', 'b', 'c', 'd', 'e', 'f'], artists, songs, dims, vec };
}
const group = (c: Catalog, s: Song) => c.artists[s[1][0]!]![1][0]!;

describe('swiping', () => {
  it('finds two different tastes at once, and keeps looking around', () => {
    const c = world(), t = new Taster(c, [], [], seeded()), heard: number[] = [], recent: number[] = [];
    for (let i = 0; i < 80; i++) {
      const p = t.pick()!, g = group(c, p.song);
      expect(t.seen.has(p.song[2])).toBe(false);
      expect(recent.slice(-8)).not.toContain(p.song[1][0]);
      recent.push(p.song[1][0]!);
      heard.push(g);
      t.learn(p.song, g === 1 || g === 4);
    }
    const last = heard.slice(-40);
    expect(last.filter((g) => g === 1 || g === 4).length).toBeGreaterThan(30);
    expect(last).toContain(1);
    expect(last).toContain(4);
    expect(new Set(heard).size).toBe(6);
  });
  it('starts from what was chosen before, and from genres', () => {
    const c = world(), before: Choices = c.songs.slice(0, 60).map((s) => [s[2], group(c, s) === 2]), t = new Taster(c, before, [], seeded(5));
    expect(Array.from({ length: 12 }, () => { const p = t.pick()!; t.learn(p.song, group(c, p.song) === 2); return group(c, p.song); }).filter((g) => g === 2).length).toBeGreaterThan(8);
    const fresh = new Taster(c, [], ['d'], seeded(9));
    expect(Array.from({ length: 30 }, () => group(c, fresh.pick()!.song)).filter((g) => g === 3).length).toBeGreaterThan(9);
  });
  it('takes a choice back and stops when everything was heard', () => {
    const c = world(), t = new Taster(c, [], [], seeded()), s = c.songs[4]!;
    t.learn(s, true); t.learn(s, true, -1);
    expect(t.seen.size).toBe(0);
    expect(new Taster(c, c.songs.map((x) => [x[2], true])).pick()).toBeNull();
  });
  it('also counts choices on songs that come in later', () => {
    const c = world(), all = c.songs, late = all.slice(200), t = new Taster({ ...c, songs: all.slice(0, 200) }, late.slice(0, 90).map((s) => [s[2], group(c, s) === 5]), [], seeded(8));
    t.add(late);
    expect(Array.from({ length: 12 }, () => { const p = t.pick()!; t.learn(p.song, group(c, p.song) === 5); return group(c, p.song); }).filter((g) => g === 5).length).toBeGreaterThan(8);
  });
  it('says which artist it looks like', () => {
    const c = world(), t = new Taster(c, [[id(1), true]], [], seeded());
    const near = Array.from({ length: 40 }, () => t.pick()!).filter((p) => group(c, p.song) === 1);
    expect(near.some((p) => p.like === 'Artist 1')).toBe(true);
  });
  it('reads the files and refuses broken ones', () => {
    const { vec, ...c } = world();
    expect(readCatalog({ format: 2, ...c }, vec.buffer as ArrayBuffer)?.songs.length).toBe(1200);
    expect(readCatalog({ format: 2, ...c }, new ArrayBuffer(4))).toBeNull();
    expect(readCatalog({ format: 1, ...c }, vec.buffer as ArrayBuffer)).toBeNull();
    expect(readSongs({ songs: [['x', [0], '<script>', 0, 0, 0]] })).toEqual([]);
    expect(songTrack({ ...c, vec }, c.songs[3]!)).toMatchObject({ title: 'Song 3', artists: ['Artist 3'], ids: { ytmusic: id(3) } });
  });
});

const song = (n: number): [string, string, string] => [id(n), `Song ${n}`, 'Someone'];
const ids = (s: ReturnType<typeof cleanSwipe>) => s.lists[0]!.songs.map((x) => x[0]);
describe('what you keep', () => {
  it('puts two devices together, and nothing comes back that was taken out', () => {
    const phone = cleanSwipe(null);
    for (const n of [1, 2]) setSong(phone, 'likes', song(n), true);
    phone.seen = { [id(1)]: 1, [id(2)]: 1, [id(9)]: 0 };
    const web = mergeSwipe(cleanSwipe(null), phone);
    expect(ids(web)).toEqual([id(2), id(1)]);
    setSong(web, 'likes', song(1), false, 100);
    setSong(web, 'likes', song(3), true, 100);
    const both = mergeSwipe(web, phone);
    expect(ids(both)).toEqual([id(3), id(2)]);
    // Everyone ends with the same, so it stops there.
    expect(sameSwipe(both, web)).toBe(true);
    expect(sameSwipe(mergeSwipe(both, both), both)).toBe(true);
    expect(sameSwipe(mergeSwipe(phone, web), mergeSwipe(web, phone))).toBe(true);
    setSong(both, 'likes', song(1), true, 200);
    expect(ids(mergeSwipe(web, both))).toContain(id(1));
  });
  it('makes something usable of anything', () => {
    expect(cleanSwipe({ lists: [{ id: 'a', songs: [['bad']] }], into: 'q', seen: { nope: 1 }, taste: 4 })).toEqual({ format: 1, lists: [{ id: 'a', name: '', songs: [] }], into: 'a', seen: {}, taste: {}, edits: {} });
    expect(cleanSwipe('x').lists).toHaveLength(1);
  });
});
