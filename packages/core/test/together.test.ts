/** Listening together in the pretend world of sim.ts. The numbers are limits, the usual result is much better. */
import { afterEach, describe, expect, it } from 'vitest';
import { APP, Device, Meter, PAGE, song, SPOTIFY, World, type DeviceOptions } from './sim';

let w: World;
afterEach(() => w.uninstall());

async function jam(seed: number, guests: DeviceOptions[], host: DeviceOptions = {}, blocked = false) {
  w = new World(seed); w.install(); w.blocked = blocked;
  const h = new Device(w, 'Host', host), g = guests.map((o, i) => new Device(w, `Guest ${i}`, o));
  let secret = ''; h.run(() => void h.engine.host().then((s) => (secret = s))); await w.run(1500);
  const t0 = w.t; for (const d of g) d.run(() => void d.engine.join(secret));
  let joined = NaN; await w.run(20_000, () => { if (Number.isNaN(joined) && g.every((d) => d.view?.phase === 'connected')) joined = w.t - t0; });
  return { h, g, joined };
}
const PHONES: DeviceOptions[] = [{ clock: 73_000, lag: 20 }, { clock: -4_200, lag: 60, stun: 250 }];
const seeds = [1, 2, 3];

describe('finding each other', () => {
  it('takes about two seconds, also with a clock that is minutes off', async () => {
    for (const s of seeds) { expect((await jam(s, PHONES)).joined).toBeLessThan(3500); w.uninstall(); }
    expect((await jam(4, [{ clock: 6 * 60_000 }])).joined).toBeLessThan(3500);
  });
  it('goes over the relays when two networks let nobody in', async () => {
    const { h, g, joined } = await jam(1, PHONES, {}, true); expect(joined).toBeLessThan(12_000);
    h.do({ type: 'playNow', track: song('a') }); for (let i = 0; i < 60; i++) h.do({ type: 'queueAdd', track: { ...song(`long${i}`), title: 'x'.repeat(400) } });
    await w.run(15_000); const m = new Meter(w); await w.run(60_000); expect(m.stop()).toMatchObject({ apart: 0 }); expect(m.stop().p95).toBeLessThan(120);
    expect(g[1]!.view.state!.queue).toHaveLength(60);
    g[0]!.do({ type: 'pause' }); await w.run(2500); expect(h.player.playing || g[1]!.player.playing).toBe(false);
    h.do({ type: 'kick', memberId: g[0]!.view.myId }); await w.run(2000); expect(g[0]!.view).toMatchObject({ phase: 'ended', endReason: 'kicked' });
    h.run(() => h.engine.leave()); await w.run(2000); expect(g[1]!.view).toMatchObject({ phase: 'ended', endReason: 'ended' });
  });
});

describe('staying in step', () => {
  it('nobody hears an echo in the player of YouTube Music', async () => {
    for (const s of seeds) { const { h } = await jam(s, PHONES); h.do({ type: 'playNow', track: song('a', 400) }); await w.run(15_000); const m = new Meter(w); await w.run(120_000); const r = m.stop(); expect(r.p95).toBeLessThan(40); expect(r.apart).toBe(0); w.uninstall(); }
  });
  it('comes close with players that can only jump, without jumping all the time', async () => {
    for (const s of seeds) { const { h } = await jam(s, [{ clock: 9000, kind: APP }, { clock: -800, kind: SPOTIFY }]); h.do({ type: 'playNow', track: song('a', 400) }); await w.run(20_000); const m = new Meter(w), before = w.devices.reduce((n, d) => n + d.player.seeks, 0); await w.run(120_000); expect(m.stop().median).toBeLessThan(250); expect(w.devices.reduce((n, d) => n + d.player.seeks, 0) - before).toBeLessThan(12); w.uninstall(); }
  });
  it('plays the whole queue, whatever the players start by themselves at the end of a song', async () => {
    for (const s of [4, 5, 6]) { const { h } = await jam(s, [{ ...PHONES[0], autoplay: 'z' }, { ...PHONES[1], autoplay: 'y' }], { autoplay: 'q' }); for (const x of 'zyq') song(x); h.do({ type: 'playNow', track: song('a', 60) }); for (const x of 'bcdef') h.do({ type: 'queueAdd', track: song(x, 60) }); await w.run(340_000); expect(h.view.state!.history.map((t) => t.ids.ytmusic).reverse().join('')).toBe('abcde'); expect(h.view.state!.playback.track!.ids.ytmusic).toBe('f'); w.uninstall(); }
  });
  it('a corrected clock does not move the music', async () => {
    const { h, g } = await jam(1, PHONES); h.do({ type: 'playNow', track: song('a', 400) }); await w.run(15_000); const m = new Meter(w); g[0]!.clock += 3000; await w.run(30_000); h.clock -= 2000; await w.run(60_000); expect(m.stop().max).toBeLessThan(80);
  });
  it('someone with Bluetooth plays ahead, so it sounds together', async () => {
    const { h, g } = await jam(2, [{}]); (g[0]!.engine as unknown as { opts: { soundDelay: () => number } }).opts.soundDelay = () => 180; h.do({ type: 'playNow', track: song('a', 400) }); await w.run(30_000); expect(Math.abs(g[0]!.player.now() - h.player.now() - 180)).toBeLessThan(40);
  });
});

describe('a bad connection', () => {
  for (const [who, told, limit] of [['guest', true, 7000], ['host', true, 7000], ['guest', false, 25_000], ['host', false, 25_000]] as const)
    it(`${who} changes network${told ? '' : ', and the device does not say so'}`, async () => {
      for (const s of seeds) {
        const { h, g } = await jam(s, PHONES); h.do({ type: 'playNow', track: song('a', 900) }); await w.run(15_000); (who === 'host' ? h : g[0]!).move(1500, told); const t0 = w.t; let back = NaN; await w.run(2500); h.do({ type: 'seek', positionMs: 300_000 });
        await w.run(60_000, () => { if (Number.isNaN(back) && g.every((d) => d.view.phase === 'connected' && Math.abs(d.player.now() - h.player.now()) < 3000)) back = w.t - t0; }); expect(back).toBeLessThan(limit); expect(h.view.state!.members).toHaveLength(3); w.uninstall();
      }
    });
});

it('chaos: everybody does something at once, and in the end they still play the same', async () => {
  let wrong = 0; const N = +(process.env.CHAOS ?? 40);
  for (let s = 1; s <= N; s++) {
    w = new World(s * 7919); w.install(); const R = () => w.random(), pick = <T>(a: readonly T[]) => a[Math.floor(R() * a.length)]!; w.delay = 10 + R() * 120; w.jitter = R() * 60;
    const h = new Device(w, 'H', { autoplay: 'q', kind: pick([PAGE, PAGE, APP]) }), g = Array.from({ length: 1 + Math.floor(R() * 5) }, (_, i) => new Device(w, `G${i}`, { clock: (R() - 0.5) * 120_000, lag: R() * 100, autoplay: pick(['z', 'y', undefined]), kind: pick([PAGE, PAGE, APP, SPOTIFY]) })), all = [h, ...g];
    for (const x of 'zyq') song(x, 150); const songs = Array.from({ length: 12 }, (_, i) => song(`s${i}`, 40 + Math.floor(R() * 160)));
    let secret = ''; h.run(() => void h.engine.host().then((x) => (secret = x))); await w.run(1200); for (const d of g) { d.run(() => void d.engine.join(secret)); await w.run(R() * 3000); } await w.run(20_000); h.do({ type: 'playNow', track: pick(songs) });
    for (let i = 0; i < 14; i++) {
      const d = pick(all), len = d.player.length(); d.player.now();
      switch (pick(['next', 'prev', 'seek', 'pause', 'add', 'add', 'now', 'stall', 'move', 'userPause', 'userSeek', 'userPick', 'clock', 'relays', 'hung'])) {
        case 'next': d.do({ type: 'next' }); break; case 'prev': d.do({ type: 'prev' }); break; case 'seek': d.do({ type: 'seek', positionMs: R() * 100_000 }); break;
        case 'pause': d.do({ type: 'pause' }); await w.run(R() * 5000); pick(all).do({ type: 'play' }); break;
        case 'add': d.do({ type: 'queueAdd', track: pick(songs) }); break; case 'now': d.do({ type: 'playNow', track: pick(songs) }); break;
        case 'stall': d.player.stall(500 + R() * 5000); break; case 'move': d.move(500 + R() * 8000, R() < 0.6); break; case 'clock': d.clock += (R() - 0.5) * 8000; break;
        case 'userPause': d.player.playing = false; break; case 'userSeek': if (Number.isFinite(len)) d.player.pos = R() * len * 0.8; break; case 'userPick': d.player.id = pick(songs).ids.ytmusic!; d.player.pos = 0; break;
        case 'relays': w.relaysDown = new Set(['wss://a', 'wss://b'].slice(0, 1 + Math.floor(R() * 2))); break; case 'hung': d.player.ready = false; w.after(4000 + R() * 8000, () => (d.player.ready = true)); break;
      }
      await w.run(R() * 12_000);
    }
    // What people did last may still be on its way. Then it is quiet.
    await w.run(30_000); h.do({ type: 'playNow', track: song('end', 900) }); await w.run(70_000);
    const why = g.flatMap((d) => { const off = Math.round(d.player.now() - h.player.now()), most = d.player.kind === PAGE ? 80 : d.player.kind === APP ? 400 : 800; return d.view.phase !== 'connected' || d.player.id !== 'end' || !d.player.playing || Math.abs(off) > most ? [`${d.name} ${d.view.phase} ${d.player.id} ${off}`] : []; });
    if (h.player.id !== 'end' || h.view.state!.members.length !== all.length) why.push(`host ${h.player.id} ${h.view.state!.members.length}/${all.length}`);
    if (why.length) { wrong++; console.log(s, why.join(', ')); } w.uninstall();
  }
  expect(wrong).toBe(0);
}, 600_000);
