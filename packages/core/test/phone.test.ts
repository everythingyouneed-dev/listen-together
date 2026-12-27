import { expect, test } from 'vitest';
import { Phone, type PhoneDeps } from '../../../apps/app/src/phone';
import type { MusicState } from '../../../apps/app/src/native/types';
import type { PlayerReport, Track } from '../src';

const track = (id: string, title: string, artist = 'Someone'): Track => ({ key: `ytmusic:${id}`, title, artists: [artist], durationMs: 200_000, ids: { ytmusic: id } });
const plays = (title: string, artist = 'Someone', more: Partial<MusicState> = {}): MusicState => ({ title, artist, album: '', durationMs: 200_400, playing: true, positionMs: 0, ...more });

function setup(ways: Partial<Record<string, (p: Phone) => void>>, songs: Track[]) {
  let t = 1000; const pressed: unknown[] = [], tried: string[] = [], reports: PlayerReport[] = [];
  const deps: PhoneDeps = {
    start: async (way, s) => { tried.push(`${way} ${s.id}`); if (!(way in ways)) return false; ways[way]!(phone); return true; },
    press: (...a) => void pressed.push(a.filter((x) => x !== undefined)), search: async (q) => songs.filter((s) => q.includes(s.title)).map((s) => ({ id: s.ids.ytmusic!, title: s.title, artists: s.artists, durationMs: s.durationMs })),
    trackOf: (id) => songs.find((s) => s.ids.ytmusic === id), report: (r) => void reports.push(r), now: () => t, wait: async (ms) => { t += ms; },
  };
  const phone: Phone = new Phone(deps);
  return { phone, pressed, tried, reports, last: () => reports.at(-1)!, pass: (ms: number) => { t += ms; } };
}

test('a song starts the first way that works, at the right moment', async () => {
  const songs = [track('a', 'First'), track('b', 'Second (feat. Other)')];
  const x = setup({ uri: () => {}, search: (p) => p.hear(plays('Second', 'Someone & Other')) }, songs);
  x.phone.hear(plays('First')); await Promise.resolve(); await new Promise((r) => setTimeout(r));
  expect(x.last()).toMatchObject({ trackId: 'a', playing: true });
  const load = x.phone.load('b', 30_000, true);
  x.phone.tell(); expect(x.last().trackId).toBeNull(); // on the way: nobody picked what still plays
  expect(x.phone.load('b', 30_000, true)).toBe(load);
  await load;
  expect(x.tried).toEqual(['uri b', 'search b']); expect(x.pressed).toEqual([['seek', 34_000]]);
  x.pass(500); x.phone.tell(); expect(x.last()).toMatchObject({ trackId: 'b', positionMs: 500, track: { title: 'Second (feat. Other)' } });
});

test('nothing works: a notification asks for a tap, and it does not keep trying', async () => {
  const x = setup({ ask: () => {} }, [track('a', 'First'), track('b', 'Old')]);
  x.phone.hear(plays('Old')); await new Promise((r) => setTimeout(r)); expect(x.last().trackId).toBe('b');
  await x.phone.load('a', 0, true); expect(x.pressed).toEqual([['pause']]);
  x.phone.hear(plays('Old', 'Someone', { playing: false })); expect(x.last().trackId).toBeNull(); // nobody picked the old song again
  expect(x.tried).toEqual(['uri a', 'search a', 'open a', 'ask a']);
  await x.phone.load('a', 0, true); expect(x.tried.length).toBe(4);
  x.phone.hear(plays('First')); await new Promise((r) => setTimeout(r)); expect(x.last().trackId).toBe('a');
});

test('a way that failed twice is left alone, and paused stays paused', async () => {
  const songs = [track('a', 'One'), track('b', 'Two'), track('c', 'Three')], name: Record<string, string> = { a: 'One', b: 'Two', c: 'Three' }; let id = 'a';
  const x = setup({ search: () => {}, open: (p) => p.hear(plays(name[id]!)) }, songs);
  for (id of ['a', 'b', 'c']) await x.phone.load(id, 0, false);
  expect(x.tried.filter((w) => w.startsWith('search'))).toEqual(['search a', 'search b']);
  expect(x.pressed.at(-1)).toEqual(['pause']);
});

test('the app is closed, or plays something nobody knows', async () => {
  const x = setup({}, []);
  x.phone.hear(null); expect(x.last()).toMatchObject({ trackId: null, playing: false });
  x.phone.hear(plays('A voice memo')); expect(x.last().trackId).toMatch(/^\?/); expect(x.last().track).toBeUndefined();
  await new Promise((r) => setTimeout(r)); expect(x.last().trackId).toBeNull();
});
