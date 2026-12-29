/** What somebody with the link, but with a program of their own, cannot do. In the pretend world of sim.ts. */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanAction, cleanArtwork, cleanState, cleanTrack, createJam, deriveRoomKeys, isHostKey, newHostKey, isValidSecret, PERMISSION_PRESETS, Room, type Link, type RoomOptions } from '../src';
import { APP, Device, PAGE, song, World, type DeviceOptions } from './sim';

let w: World | undefined;
afterEach(() => { w?.uninstall(); w = undefined; });
const inside = <T>(d: Device) => d.engine as unknown as T;
const code = (d: Device) => d.view.link!.split('#')[1]!;
const names = (h: Device) => h.view.state!.members.map((m) => `${m.name}:${m.role}`).sort();

async function jam(guests: DeviceOptions[], blocked = false) {
  const world = (w = new World(5)); w.install(); w.blocked = blocked;
  const h = new Device(w, 'Host'), g = guests.map((o, i) => new Device(world, `Guest ${i}`, o));
  let secret = ''; h.run(() => void h.engine.host().then((s) => (secret = s))); await w.run(1500);
  for (const d of g) d.run(() => void d.engine.join(secret));
  await w.run(blocked ? 25_000 : 8000);
  return { w, h, g, secret };
}

describe('a guest that may only listen', () => {
  it('cannot put another song in place of the one that plays', async () => {
    const { w, h, g } = await jam([{}, {}]), a = song('aaaaaaaaaaa'); song('evilevilevi');
    h.do({ type: 'setPermissions', permissions: PERMISSION_PRESETS.listen }); h.do({ type: 'playNow', track: a }); await w.run(15_000);
    g[0]!.do({ type: 'resolve', trackKey: a.key, platform: 'ytmusic', id: 'evilevilevi' }); await w.run(15_000);
    for (const d of [h, ...g]) expect(d.player.id).toBe('aaaaaaaaaaa');
  });
  it('cannot match a song for others, unless that is its task', async () => {
    const { w, h, g } = await jam([{}, {}]);
    // The guests listen on Spotify, the host on YouTube Music. The first one looks the songs up.
    for (const d of g) { d.player.platform = 'spotify'; d.player.resolve = async (t) => `sp-${t.title.replace(/\W/g, '')}`; d.run(() => d.engine.profileChanged(true)); }
    await w.run(2000);
    h.do({ type: 'setPermissions', permissions: PERMISSION_PRESETS.listen }); const a = song('aaaaaaaaaaa'); h.do({ type: 'playNow', track: a }); await w.run(200);
    g[1]!.do({ type: 'resolve', trackKey: a.key, platform: 'spotify', id: 'evil' }); await w.run(12_000);
    expect(h.view.state!.playback.track!.ids).toEqual({ ytmusic: 'aaaaaaaaaaa', spotify: 'sp-Songaaaaaaaaaaa' });
    expect(g.map((d) => d.player.id)).toEqual(['sp-Songaaaaaaaaaaa', 'sp-Songaaaaaaaaaaa']);
  });
  it('still hears the jam when the one that looks songs up cannot', async () => {
    const { w, h, g } = await jam([{}, {}]); let asked = 0;
    for (const d of g) { d.player.platform = 'spotify'; d.run(() => d.engine.profileChanged(true)); }
    g[0]!.player.ready = false; g[1]!.player.resolve = async () => { asked++; return 'own-match'; };
    h.do({ type: 'setPermissions', permissions: PERMISSION_PRESETS.listen }); h.do({ type: 'playNow', track: song('aaaaaaaaaaa', 900) }); await w.run(60_000);
    expect(g[1]!.player.id).toBe('own-match'); expect(asked).toBe(1);
    expect(h.view.state!.playback.track!.ids.spotify).toBeUndefined();
  });
});

describe('nobody can pretend to be somebody else', () => {
  for (const blocked of [false, true]) it(`not a co-host${blocked ? ', over the relays' : ''}`, async () => {
    const { w, h, g, secret } = await jam([{}, {}], blocked), id = g[0]!.view.myId;
    h.do({ type: 'setPermissions', permissions: PERMISSION_PRESETS.shared }); h.do({ type: 'setRole', memberId: id, role: 'cohost' }); h.do({ type: 'playNow', track: song('aaaaaaaaaaa', 900) }); await w.run(5000);
    const bad = new Device(w, 'Bad'); bad.run(() => { void bad.engine.join(secret); inside<{ myId: string }>(bad).myId = id; }); await w.run(20_000);
    bad.do({ type: 'pause' }); await w.run(1500);
    expect(names(h)).toEqual(['Guest 0:cohost', 'Guest 1:guest', 'Host:host']); expect(h.view.state!.playback.playing).toBe(true); expect(bad.view.phase).toBe('connecting');
    // The real one still can, also after its connection dropped.
    g[0]!.move(); await w.run(blocked ? 45_000 : 20_000); g[0]!.do({ type: 'pause' }); await w.run(1500);
    expect(names(h)).toContain('Guest 0:cohost'); expect(h.view.state!.playback.playing).toBe(false);
  });

  it('not the host', async () => {
    const { w, h, secret } = await jam([{}]), keys = await deriveRoomKeys(secret), fake = new Device(w, 'Fake'), caught: Link[] = [], own = await newHostKey();
    // Once with a proof that does not fit, once as an old version that has none.
    const rooms = [own, undefined].map((host, i) => fake.run(() => { const r = new Room({ keys, peerId: `fake${i}`, role: 'host', host, relays: ['wss://a'], onPeer: (l) => caught.push(l) } satisfies RoomOptions); r.start(); return r; }));
    await w.run(1500);
    const n = new Device(w, 'New'); n.run(() => void n.engine.join(secret)); await w.run(8000);
    expect(n.view.state!.hostId).toBe(h.view.myId);
    // And not when the real one is gone for a moment either.
    h.move(30_000); await w.run(28_000); expect(n.view.phase).toBe('reconnecting'); expect(caught).toHaveLength(0);
    await w.run(40_000); expect(n.view.phase).toBe('connected'); expect(n.view.state!.hostId).toBe(h.view.myId);
    for (const r of rooms) fake.run(() => r.stop());
  });

  it('a link belongs to one key', async () => {
    const a = await newHostKey(), b = await newHostKey(), { getPublicKey } = await import('nostr-tools/pure');
    expect(isValidSecret(a.secret)).toBe(true);
    expect(await isHostKey(a.secret, getPublicKey(a.sk), a.proof)).toBe(true);
    expect(await isHostKey(a.secret, getPublicKey(b.sk), a.proof)).toBe(false);
    expect(await isHostKey(a.secret, getPublicKey(a.sk), b.proof)).toBe(false);
    expect(await isHostKey(a.secret, getPublicKey(a.sk), undefined)).toBe(false);
  });

  it('a host of before 0.8.1 has no proof, and still works', async () => {
    const world = (w = new World(3)); w.install(); const h = new Device(w, 'Host'), g = new Device(world, 'Guest');
    h.run(() => void h.engine.host()); await w.run(1500); delete inside<{ room: { opts: { host: { proof?: string } } } }>(h).room.opts.host.proof;
    const t0 = w.t; let at = NaN; g.run(() => void g.engine.join(code(h))); await w.run(15_000, () => { if (Number.isNaN(at) && g.view?.phase === 'connected') at = world.t - t0; });
    expect(at).toBeLessThan(9000);
  });
});

describe('somebody who was kicked', () => {
  for (const blocked of [false, true]) it(`does not come back with the old link, and the others stay${blocked ? ', over the relays' : ''}`, async () => {
    const { w, h, g, secret } = await jam([{}, { kind: APP }, { kind: PAGE }], blocked);
    h.do({ type: 'playNow', track: song('aaaaaaaaaaa', 900) }); await w.run(5000);
    h.do({ type: 'kick', memberId: g[0]!.view.myId }); await w.run(4000);
    expect(g[0]!.view.endReason).toBe('kicked'); expect(code(h)).not.toBe(secret); expect(h.view.newLink).toBe(true);
    g[0]!.run(() => void g[0]!.engine.join(secret)); const other = new Device(w, 'Friend of'); other.run(() => void other.engine.join(secret)); await w.run(20_000);
    expect(names(h)).toEqual(['Guest 1:guest', 'Guest 2:guest', 'Host:host']);
    // The new link works, and whoever is in the jam has it. Over the relays the one who was kicked could read along, so there it is not told.
    expect(g[1]!.view.link).toBe(blocked ? null : h.view.link);
    const n = new Device(w, 'New'); n.run(() => void n.engine.join(code(h))); await w.run(blocked ? 25_000 : 8000); expect(names(h)).toContain('New:guest'); expect(n.view.newLink).toBe(false);
    // Members of before the kick find their way back.
    g[1]!.move(); await w.run(blocked ? 60_000 : 25_000); expect(g[1]!.view.phase).toBe('connected'); expect(names(h)).toHaveLength(4);
    // And when they are gone, the old room closes.
    for (const d of g.slice(1)) d.run(() => d.engine.leave()); await w.run(200_000);
    expect(inside<{ oldRooms: unknown[] }>(h).oldRooms).toHaveLength(0); expect(names(h)).toEqual(['Host:host', 'New:guest']);
  });
});

describe('what comes from others is cleaned', () => {
  it('covers only from YouTube and Spotify', () => {
    for (const ok of ['https://i.ytimg.com/vi/abc/mqdefault.jpg', 'https://lh3.googleusercontent.com/x=w544', 'https://yt3.ggpht.com/a', 'https://i.scdn.co/image/ab67', 'https://image-cdn-ak.spotifycdn.com/image/a']) expect(cleanArtwork(ok)).toBe(ok);
    for (const bad of ['http://i.ytimg.com/a.jpg', 'https://evil.example/a.jpg', 'https://i.ytimg.com.evil.example/a', 'https://1.2.3.4.bc.googleusercontent.com/a', 'https://i.ytimg.com:8443/a', 'https://a@i.ytimg.com/a', 'http://192.168.0.1/', 'javascript:alert(1)', 'data:image/png;base64,AA', '', 5, null]) expect(cleanArtwork(bad)).toBeUndefined();
  });
  it('songs', () => {
    expect(cleanTrack({ key: 'k', title: 't'.repeat(9999), artists: ['a', 5, ''], durationMs: NaN, ids: { ytmusic: '../../evil', spotify: 'abc', __proto__: 'x', other: 'y' }, extra: 1, notFound: ['ytmusic', 'x'] })).toEqual({ key: 'k', title: 't'.repeat(200), artists: ['a'], durationMs: 0, ids: { spotify: 'abc' }, notFound: ['ytmusic'] });
    for (const bad of [null, 5, 'x', [], {}, { key: 5 }]) expect(cleanTrack(bad)).toBeNull();
  });
  it('actions', () => {
    for (const bad of [null, {}, { type: 'seek', positionMs: 'x' }, { type: 'seek', positionMs: Infinity }, { type: 'playNow' }, { type: 'resolve', platform: 'ytmusic', trackKey: 'k', id: 'a/b' }, { type: 'resolve', platform: '__proto__', trackKey: 'k', id: 'a' }, { type: 'setRole', memberId: 'a', role: 'host' }]) expect(cleanAction(bad)).toBeNull();
    expect(cleanAction({ type: 'seek', positionMs: 5, more: 1 })).toEqual({ type: 'seek', positionMs: 5 });
  });
  it('a whole jam stays the same, and only the host is host', () => {
    const s = createJam({ id: 'h', name: 'Host', platform: 'spotify' }, 5); s.queue.push({ id: 'q', addedBy: 'h', track: song('aaaaaaaaaaa') });
    expect(cleanState(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(cleanState({ ...s, members: [...s.members, { id: 'x', name: 'X', platform: '?', role: 'host', joinedAt: 'y' }] })!.members[1]).toEqual({ id: 'x', name: 'X', platform: 'ytmusic', role: 'guest', joinedAt: 0 });
    for (const bad of [null, {}, { playback: {} }, 'x']) expect(cleanState(bad)).toBeNull();
  });
});
