import { expect, test } from 'vitest';
import { Alone } from '../../../apps/app/src/alone';

const track = (id: string) => ({ key: `ytmusic:${id}`, title: `Song ${id}`, artists: ['A', 'B'], durationMs: 200_000, artwork: 'https://x/y.jpg', ids: { ytmusic: id } });
const report = (id: string | null, positionMs: number, playing = true, extra = {}) => ({ trackId: id, track: id ? track(id) : undefined, positionMs, playing, at: 0, ad: false, ...extra });

test('music without a jam is told once, and again when something changes', () => {
  const a = new Alone();
  // Only there from last time: not playing, so nothing to show.
  expect(a.report(report('1', 0, false), 0)).toEqual({ song: null, changed: false });
  const first = a.report(report('1', 1000), 1000);
  expect(first.changed).toBe(true);
  expect(first.song).toMatchObject({ title: 'Song 1', artist: 'A, B', playing: true, position: 1000, mayPlay: true, maySkip: true, maySeek: true });
  expect(a.report(report('1', 2000), 2000).changed).toBe(false);
  expect(a.report(report('1', 60_000), 3000).changed).toBe(true); // a jump
  expect(a.report(report('1', 61_000, false), 4000)).toMatchObject({ changed: true, song: { playing: false } });
  expect(a.report(report('1', 61_000, false), 9000).changed).toBe(false);
  expect(a.report(report('2', 0, true, { ad: true }), 10_000).changed).toBe(false);
  expect(a.report(report('2', 0, true, { track: undefined }), 10_500)).toMatchObject({ changed: false, song: { title: 'Song 1' } });
  expect(a.report(report('2', 500), 11_000)).toMatchObject({ changed: true, song: { title: 'Song 2' } });
  expect(a.current(16_000)?.position).toBe(5500);
});

test('a song that stays paused leaves, and comes back when it plays', () => {
  const a = new Alone();
  a.report(report('1', 0), 0);
  expect(a.report(report('1', 1000, false), 1000).changed).toBe(true);
  expect(a.report(report('1', 1000, false), 11 * 60_000)).toEqual({ song: null, changed: true });
  expect(a.report(report('1', 1000, false), 11 * 60_000 + 1000).changed).toBe(false);
  expect(a.report(report('1', 1000), 12 * 60_000).changed).toBe(true);
  expect(a.report(report(null, 0, false), 12 * 60_000 + 1000)).toEqual({ song: null, changed: true });
});
