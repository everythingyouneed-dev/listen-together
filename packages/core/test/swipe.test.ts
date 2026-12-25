import { describe, expect, it } from 'vitest';
import { baseRate, isCatalog, learn, pickSong, songTrack, type Catalog, type Taste } from '../src';

const id = (n: number) => `v${String(n).padStart(10, '0')}`;
/** 400 songs: even ones rock, odd ones jazz; 80 artists. */
const c: Catalog = {
  genres: ['rock', 'jazz', 'folk'],
  artists: Array.from({ length: 80 }, (_, i) => `Artist ${i}`),
  songs: Array.from({ length: 400 }, (_, i) => [`Song ${i}`, [i % 80], id(i), i % 2 ? 1965 : 1995, [i > 380 ? 2 : i % 2], 5 + (i % 30), 1860]),
};
const seeded = () => { let x = 7; return () => (x = (x * 16807) % 2147483647) / 2147483647; };

describe('swiping', () => {
  it('learns what someone likes and keeps trying other things', () => {
    const random = seeded();
    let taste: Taste = {};
    const seen = new Set<string>();
    const recent: number[] = [];
    const heard: number[] = [];
    for (let turn = 1; turn <= 90; turn++) {
      const s = pickSong(c, taste, seen, recent, turn, random)!;
      expect(seen.has(s[2])).toBe(false);
      expect(recent.slice(-10)).not.toContain(s[1][0]);
      seen.add(s[2]);
      recent.push(...s[1]);
      heard.push(s[4][0]!);
      taste = learn(c, taste, s, s[4][0] === 0); // only keeps rock
    }
    const rock = heard.slice(-40).filter((g) => g === 0).length;
    expect(rock).toBeGreaterThan(30);
    expect(heard).toContain(2);
    expect(baseRate(taste)).toBeGreaterThan(0.5);
  });
  it('stops when everything was heard', () => {
    expect(pickSong(c, {}, new Set(c.songs.map((s) => s[2])), [], 1)).toBeNull();
  });
  it('makes a song for the jam and refuses a broken list', () => {
    expect(songTrack(c, c.songs[3]!)).toMatchObject({ title: 'Song 3', artists: ['Artist 3'], ids: { ytmusic: id(3) } });
    expect(isCatalog(c)).toBe(true);
    expect(isCatalog({ ...c, songs: [['x', [0], '<script>', 0, [], 1, 0]] })).toBe(false);
  });
});
