/**
 * A pretend world to test listening together in: devices with a clock of their own, players that need time to load and
 * seek, relays and connections with delay that also fail. Everything runs in virtual time, so an hour takes seconds.
 * The engine, the room and the signaling are the real ones.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { JamEngine, type Action, type EngineView, type Platform, type PlayerAdapter, type PlayerReport, type Track } from '../src';

const here = new AsyncLocalStorage<Device>();
const real = { now: Date.now, timeout: globalThis.setTimeout, interval: globalThis.setInterval, clear: globalThis.clearTimeout, clearI: globalThis.clearInterval, immediate: globalThis.setImmediate, perf: performance.now.bind(performance) };

export function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

interface Job { at: number; n: number; run: () => void; every?: number; dead?: boolean }
const START = 1_800_000_000_000;

export class World {
  t = 0; private n = 0; private jobs: Job[] = []; private crypto = 0; devices: Device[] = [];
  random: () => number;
  /** One way, ms. */ delay = 40; jitter = 15; relayDelay = 80; relaysDown = new Set<string>();
  /** These two never get a direct connection (strict networks on both sides). */ blocked = false;
  sockets = new Set<FakeSocket>(); pcs = new Map<string, FakePc>();
  constructor(seed = 1) { this.random = rng(seed); }

  after(ms: number, run: () => void, every?: number): Job { const j: Job = { at: this.t + Math.max(0, ms), n: this.n++, run, every }; this.jobs.push(j); return j; }
  install() {
    const w = this, bind = (f: () => void) => { const snap = AsyncLocalStorage.snapshot(); return () => snap(f); };
    Date.now = () => START + Math.round(w.t + (here.getStore()?.clock ?? 0));
    performance.now = () => w.t;
    globalThis.setTimeout = ((f: () => void, ms = 0) => w.after(ms, bind(f))) as never;
    globalThis.setInterval = ((f: () => void, ms = 0) => w.after(ms, bind(f), ms)) as never;
    globalThis.clearTimeout = globalThis.clearInterval = ((j?: Job) => { if (j) j.dead = true; }) as never;
    (globalThis as { WebSocket: unknown }).WebSocket = FakeSocket; (globalThis as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePc;
    // Encryption takes real time. The virtual clock waits for it.
    const s = crypto.subtle as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    for (const k of ['encrypt', 'decrypt', 'importKey', 'deriveBits', 'deriveKey', 'digest']) { const f = s[k]!.bind(crypto.subtle); s[k] = (...a) => { w.crypto++; return f(...a).finally(() => w.crypto--); }; }
    current = this;
  }
  uninstall() {
    Date.now = real.now; performance.now = real.perf; globalThis.setTimeout = real.timeout; globalThis.setInterval = real.interval; globalThis.clearTimeout = real.clear; globalThis.clearInterval = real.clearI;
    for (const k of ['encrypt', 'decrypt', 'importKey', 'deriveBits', 'deriveKey', 'digest']) delete (crypto.subtle as unknown as Record<string, unknown>)[k];
  }
  private async settle() { do { for (let i = 0; i < 3; i++) await new Promise<void>((r) => real.immediate(r)); } while (this.crypto > 0); }
  /** Lets time pass. */
  async run(ms: number, each?: () => void) {
    const end = this.t + ms; await this.settle();
    for (;;) {
      this.jobs = this.jobs.filter((j) => !j.dead); let next: Job | undefined; for (const j of this.jobs) if (j.at <= end && (!next || j.at < next.at || (j.at === next.at && j.n < next.n))) next = j;
      if (!next) break;
      this.t = Math.max(this.t, next.at); if (next.every) { next.at = this.t + next.every; next.n = this.n++; } else next.dead = true;
      next.run(); await this.settle(); each?.();
    }
    this.t = end;
  }
  way(ms: number) { return ms + this.random() * this.jitter; }
}
let current: World;

// ------------------------------------------------------------ relays
class FakeSocket {
  static OPEN = 1; readyState = 0; onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void; onerror?: () => void;
  topics = new Map<string, string>(); device = here.getStore()!; private w = current;
  constructor(public url: string) {
    this.w.sockets.add(this);
    this.w.after(this.w.way(this.w.relayDelay * 3), () => this.device.run(() => { if (this.readyState) return; if (!this.device.online || this.w.relaysDown.has(url)) { this.readyState = 3; this.w.sockets.delete(this); this.onerror?.(); this.onclose?.(); } else { this.readyState = 1; this.onopen?.(); } }));
  }
  /** The network went away: nobody tells a socket. */ lost = false;
  send(raw: string) {
    if (this.readyState !== 1 || this.lost || !this.device.online) return; const m = JSON.parse(raw) as [string, ...unknown[]], w = this.w;
    w.after(w.way(w.relayDelay), () => {
      if (m[0] === 'REQ') { const topic = (m[2] as Record<string, string[]>)['#t']?.[0]; if (topic) this.topics.set(m[1] as string, topic); this.get(['EOSE', m[1]]); }
      else if (m[0] === 'EVENT') { const ev = m[1] as { tags: string[][] }, topic = ev.tags.find((x) => x[0] === 't')?.[1]; w.events++; for (const s of w.sockets) if (s.url === this.url) for (const [id, x] of s.topics) if (x === topic) s.get(['EVENT', id, ev]); }
    });
  }
  get(m: unknown[]) { const w = this.w; w.after(w.way(w.relayDelay), () => this.device.run(() => { if (this.readyState === 1 && !this.lost && this.device.online) this.onmessage?.({ data: JSON.stringify(m) }); })); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.w.sockets.delete(this); this.w.after(0, () => this.device.run(() => this.onclose?.())); }
}
export interface World { events: number }
World.prototype.events = 0;

// ------------------------------------------------------------ a direct connection
type Listener = (e?: unknown) => void;
class Emitter { private l = new Map<string, Set<Listener>>(); addEventListener(k: string, f: Listener) { (this.l.get(k) ?? this.l.set(k, new Set()).get(k)!).add(f); } removeEventListener(k: string, f: Listener) { this.l.get(k)?.delete(f); } fire(k: string, e?: unknown) { (this as unknown as Record<string, Listener | undefined>)[`on${k}`]?.(e); for (const f of [...(this.l.get(k) ?? [])]) f(e); } }
class FakeDc extends Emitter {
  readyState = 'connecting'; other?: FakeDc; last = 0; constructor(public pc: FakePc) { super(); }
  send(data: string) {
    const w = current, o = this.other; if (this.readyState !== 'open' || !o) throw new Error('not open');
    // Reliable and in order: what cannot leave now goes when the network is back.
    const go = () => { if (this.pc.dead || o.pc.dead) return; if (!this.pc.up()) { w.after(300, go); return; } this.last = Math.max(this.last + 0.01, w.t + w.way(this.pc.device.lag + o.pc.device.lag + w.delay)); w.after(this.last - w.t, () => o.pc.device.run(() => { if (o.readyState === 'open') o.fire('message', { data }); })); };
    go();
  }
  close() { if (this.readyState === 'closed') return; this.readyState = 'closed'; const o = this.other; current.after(current.way(current.delay), () => o?.pc.device.run(() => { if (o.readyState !== 'closed' && this.pc.up()) { o.readyState = 'closed'; o.fire('close'); } })); }
}
let ids = 0;
class FakePc extends Emitter {
  id = `pc${++ids}`; device = here.getStore()!; net = this.device.net; iceGatheringState = 'new'; iceConnectionState = 'new'; connectionState = 'new'; localDescription: { sdp: string; type: string } | null = null; remote = ''; dc?: FakeDc; dead = false; private lostAt = 0; private watch?: Job;
  constructor() { super(); current.pcs.set(this.id, this); }
  createDataChannel() { this.dc = new FakeDc(this); return this.dc; }
  async createOffer() { return { type: 'offer', sdp: `v=0\r\nid=${this.id}\r\n` }; } async createAnswer() { return { type: 'answer', sdp: `v=0\r\nid=${this.id}\r\n` }; }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d; this.iceGatheringState = 'gathering'; const add = (ms: number, typ: string) => current.after(ms, () => this.device.run(() => { if (this.dead) return; const c = `candidate:1 1 udp 1 10.0.0.1 1 typ ${typ}`; this.localDescription = { ...this.localDescription!, sdp: `${this.localDescription!.sdp}a=${c}\r\n` }; this.fire('icecandidate', { candidate: { candidate: c, type: typ } }); }));
    add(20, 'host'); add(this.device.stun, 'srflx');
    // One of the STUN servers is often slow to answer.
    current.after(this.device.gather, () => this.device.run(() => { this.iceGatheringState = 'complete'; this.fire('icecandidate', { candidate: null }); this.fire('icegatheringstatechange'); }));
    this.pair();
  }
  async setRemoteDescription(d: { sdp: string }) { this.remote = /id=(\w+)/.exec(d.sdp)![1]!; this.pair(); }
  up() { const o = current.pcs.get(this.remote); return !!o && this.device.online && o.device.online && this.net === this.device.net && o.net === o.device.net; }
  private pair() {
    const w = current, o = w.pcs.get(this.remote); if (!o || o.remote !== this.id || !this.localDescription || !o.localDescription || this.connectionState !== 'new') return;
    for (const p of [this, o]) p.state('connecting'); if (w.blocked) { w.after(15_000, () => { for (const p of [this, o]) p.device.run(() => !p.dead && p.state('failed')); }); return; }
    w.after(w.way(w.delay * 6), () => {
      if (this.dead || o.dead || !this.up()) return; const a = this.dc ?? o.dc!, me = a.pc === this ? o : this, b = new FakeDc(me); a.other = b; b.other = a; me.dc = b;
      me.device.run(() => { me.state('connected'); me.fire('datachannel', { channel: b }); b.readyState = 'open'; b.fire('open'); }); a.pc.device.run(() => { a.pc.state('connected'); a.readyState = 'open'; a.fire('open'); });
      for (const p of [this, o]) p.watch = w.after(1000, () => p.device.run(() => p.check()), 1000);
    });
  }
  private check() { if (this.up()) { this.lostAt = 0; if (this.connectionState === 'disconnected') this.state('connected'); return; } this.lostAt ||= current.t; const gone = current.t - this.lostAt; if (gone > 25_000) this.state('failed'); else if (gone > 5000) this.state('disconnected'); }
  state(s: string) { if (this.connectionState === s || this.dead) return; this.connectionState = s; this.iceConnectionState = s; this.fire('iceconnectionstatechange'); this.fire('connectionstatechange'); }
  close() { if (this.dead) return; this.dead = true; this.connectionState = 'closed'; if (this.watch) this.watch.dead = true; this.dc?.close(); }
}

// ------------------------------------------------------------ a player
export interface PlayerKind { /** ms until another song plays */ load: [number, number]; /** ms of silence after a jump */ seek: [number, number]; /** can play a little faster or slower */ rate: boolean; /** plays this much slower than the clock, in parts per million */ drift: number; /** ms between reports */ every: number; /** says at once when it sounds again */ quick: boolean; /** what it says is off by up to this much */ noise: number }
export const PAGE: PlayerKind = { load: [500, 2200], seek: [80, 450], rate: true, drift: 30, every: 1000, quick: true, noise: 15 };
export const APP: PlayerKind = { load: [900, 3500], seek: [150, 600], rate: false, drift: 30, every: 1000, quick: false, noise: 40 };
export const SPOTIFY: PlayerKind = { load: [600, 1800], seek: [250, 700], rate: false, drift: 20, every: 2000, quick: false, noise: 120 };

export class SimPlayer implements PlayerAdapter {
  platform: Platform = 'ytmusic'; id: string | null = null; playing = false; pos = 0; private at: number; private waitUntil = 0; speed = 1; seeks = 0; loads = 0; commands: string[] = []; private busy = 0; ready = true; hung = false;
  constructor(private d: Device, public kind: PlayerKind) { this.at = d.w.t; }
  private pick([a, b]: [number, number]) { return a + this.d.w.random() * (b - a); }
  private soon() { if (this.kind.quick) for (const ms of [50, 450, 900]) this.d.w.after(this.waitUntil - this.d.w.t + ms, () => this.d.run(() => this.playing && this.tell())); }
  /** What comes out of the speaker now. */
  now(): number { const t = this.d.w.t, from = Math.max(this.at, this.waitUntil); if (this.playing && t > from) { this.pos += (t - from) * this.speed * (1 - this.kind.drift / 1e6); this.pos = Math.min(this.pos, this.length()); } this.at = t; return this.pos; }
  get audible() { return this.playing && this.d.w.t >= this.waitUntil && !!this.id; }
  length() { return this.d.library.get(this.id ?? '')?.durationMs ?? Infinity; }
  status() { return this.ready ? ('ready' as const) : ('no-player' as const); }
  private wait(ms: number) { return new Promise<void>((r) => this.d.w.after(ms, () => this.d.run(r))); }
  async load(id: string, positionMs: number, playing: boolean) {
    this.commands.push(`load ${id} ${Math.round(positionMs)}`); this.loads++; const job = ++this.busy, began = this.d.w.t; this.now(); const ms = this.pick(this.kind.load); await this.wait(ms); if (job !== this.busy || this.hung) return;
    // The way the page does it: it adds the time it lost. And then it still has to buffer.
    this.now(); this.id = id; this.pos = Math.max(0, positionMs + (playing ? this.d.w.t - began : 0)); this.playing = playing; this.speed = 1; this.at = this.d.w.t; this.waitUntil = this.d.w.t + this.pick(this.kind.seek); this.tell(); this.soon();
  }
  async play() { this.now(); this.commands.push('play'); if (!this.playing) { this.playing = true; this.at = this.d.w.t; this.waitUntil = this.d.w.t + 60 + this.d.w.random() * 120; this.soon(); } }
  async pause() { this.now(); this.commands.push('pause'); this.playing = false; }
  async seek(ms: number) { this.commands.push(`seek ${Math.round(ms)}`); this.seeks++; this.now(); this.pos = Math.max(0, ms); this.waitUntil = this.d.w.t + this.pick(this.kind.seek); this.soon(); }
  /** Only a player that can. */
  setRate?: (rate: number) => Promise<void>;
  /** The network is too slow: silence, and then it goes on where it was. */
  stall(ms: number) { this.now(); this.waitUntil = Math.max(this.waitUntil, this.d.w.t + ms); this.soon(); }
  async resolve(t: Track) { return t.ids[this.platform] ?? `x-${t.key.replace(/\W/g, '-')}`; } async search() { return []; }
  report(): PlayerReport { const pos = this.now(), t = this.id ? this.d.library.get(this.id) : undefined; return { trackId: this.id, track: t, positionMs: Math.max(0, Math.round(pos + (this.d.w.random() * 2 - 1) * this.kind.noise)), playing: this.playing, at: Date.now() }; }
  tell() { if (!this.ready) return; const r = this.report(); this.d.w.after(5 + this.d.w.random() * 40, () => this.d.run(() => this.d.engine.handleReport(r))); }
  /** At the end the player of YouTube goes on with something of its own. */
  tick() { const len = this.length(); if (this.id && this.playing && this.now() >= len - 1 && this.d.autoplay) { this.id = this.d.autoplay; this.pos = 0; } this.tell(); }
}

// ------------------------------------------------------------ a device
export interface DeviceOptions { clock?: number; lag?: number; kind?: PlayerKind; gather?: number; stun?: number; autoplay?: string }
export class Device {
  clock: number; lag: number; online = true; net = 1; gather: number; stun: number; autoplay?: string; engine!: JamEngine; player: SimPlayer; view!: EngineView; errors: string[] = []; library = library;
  constructor(public w: World, public name: string, o: DeviceOptions = {}) {
    this.clock = o.clock ?? 0; this.lag = o.lag ?? 0; this.gather = o.gather ?? 2600; this.stun = o.stun ?? 120; this.autoplay = o.autoplay; this.player = new SimPlayer(this, o.kind ?? PAGE);
    if (this.player.kind.rate) this.player.setRate = async (r) => { this.player.now(); this.player.speed = r; };
    this.run(() => { this.engine = new JamEngine({ profile: () => ({ name, platform: this.player.platform }), adapter: () => this.player, onChange: (v) => { this.view = v; if (v.error) this.errors.push(v.error); }, relays: ['wss://a', 'wss://b', 'wss://c'] }); });
    w.after(w.random() * this.player.kind.every, () => this.run(() => { this.player.tick(); setInterval(() => this.player.tick(), this.player.kind.every); })); w.devices.push(this);
  }
  run<T>(f: () => T): T { return here.run(this, f); }
  do(a: Action) { this.run(() => this.engine.dispatch(a)); }
  /** Another network: Wi-Fi to 4G. Every connection is dead, and nothing says so. */
  move(gap = 1500, told = true) { this.net++; this.online = false; for (const s of this.w.sockets) if (s.device === this) s.lost = true; this.w.after(gap, () => { this.online = true; if (told) this.run(() => this.engine.networkChanged()); }); }
}
const library = new Map<string, Track>();
export function song(id: string, seconds = 200): Track { const t: Track = { key: `ytmusic:${id}`, title: `Song ${id}`, artists: ['Someone'], durationMs: seconds * 1000, ids: { ytmusic: id } }; library.set(id, t); library.set(`x-${t.key.replace(/\W/g, '-')}`, t); return t; }

/** How far apart everyone hears the music, sampled ten times a second. */
export class Meter {
  off: number[] = []; silent = 0; total = 0; private job;
  constructor(private w: World, private devices = w.devices) { this.job = w.after(100, () => this.look(), 100); }
  private look() { const h = this.devices[0]!; for (const d of this.devices.slice(1)) { this.total++; if (h.player.audible && d.player.audible && h.player.id === d.player.id) this.off.push(d.player.now() - h.player.now()); else if (h.view?.state?.playback.playing) this.silent++; } }
  stop() { this.job.dead = true; const a = this.off.map(Math.abs).sort((x, y) => x - y), at = (p: number) => Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))] ?? NaN); return { median: at(0.5), p95: at(0.95), max: at(1), apart: +(this.silent / Math.max(1, this.total) * 100).toFixed(1), seeks: this.devices.reduce((n, d) => n + d.player.seeks, 0), loads: this.devices.reduce((n, d) => n + d.player.loads, 0) }; }
}
