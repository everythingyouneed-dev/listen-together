/**
 * WebRTC data-channel link between two peers, plus the room logic that pairs
 * peers via signaling. Star topology: guests only connect to the host.
 *
 * We use non-trickle ICE (wait for candidate gathering, then send one SDP),
 * which keeps signaling down to a single offer and answer.
 */
import { NostrSignaling, type SignalMessage } from './signaling';
import { type HostKey, isHostKey, randomId, type RoomKeys } from './link';
import type { WireMessage } from './types';

export const DEFAULT_ICE: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
];
const GATHER_TIMEOUT_MS = 3000;
/** Once we know our public address the rest hardly helps. A STUN server that does not answer would cost seconds here. */
const GATHER_ENOUGH_MS = 250;
const CONNECT_TIMEOUT_MS = 20_000;
/** No direct connection this long after the first offer: also try over the relays. */
const FALLBACK_MS = 4500;
/** An offer or answer that got lost is sent again after this long. */
const RESEND_MS = 2500;
/** Hosts before 0.8.1 cannot prove who they are. Only when nobody who can has answered for this long, we take their word. */
const UNPROVEN_MS = 4000;
/** No message of a jam is this long. */
const MOST_CHARS = 1_000_000;

async function gathered(pc: RTCPeerConnection): Promise<string> {
  if (pc.iceGatheringState !== 'complete') {
    await new Promise<void>((resolve) => {
      let t = setTimeout(resolve, GATHER_TIMEOUT_MS), enough = false;
      pc.addEventListener('icecandidate', (ev) => {
        if (enough || !/ typ srflx/.test(ev.candidate?.candidate ?? '')) return;
        enough = true;
        clearTimeout(t);
        t = setTimeout(resolve, GATHER_ENOUGH_MS);
      });
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(t);
          resolve();
        }
      });
    });
  }
  return pc.localDescription!.sdp;
}

/** A conversation with one other member. */
export interface Link {
  readonly remoteId: string;
  /** Over the relays: slower, so say less. */
  readonly relayed: boolean;
  onMessage: (msg: WireMessage) => void;
  onClose: () => void;
  readonly open: boolean;
  send(msg: WireMessage): void;
  close(): void;
}

/** A relay refuses events that are too big. */
const PART_CHARS = 16_000;
/** Messages that come together go together. */
const BUNDLE_MS = 150;
/** A piece that did not arrive this long after the next one is lost. */
const LOST_MS = 1500;
type Piece = Extract<SignalMessage, { type: 'data' }>;

/**
 * For two networks that let nobody in: the same messages, encrypted with the key of the jam, over the relays that already
 * brought both together. Only when a direct connection does not work.
 */
export class RelayLink implements Link {
  readonly relayed = true;
  onMessage: (msg: WireMessage) => void = () => {};
  onClose: () => void = () => {};
  open = true;
  private out: WireMessage[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private n = 0;
  private next = 0;
  private got = new Map<number, string[]>();
  private skip?: ReturnType<typeof setTimeout>;

  constructor(readonly remoteId: string, readonly sid: string, private post: (m: { type: 'data'; to: string; sid: string; n: number; part: number; parts: number; body: string }) => void) {}

  send(msg: WireMessage): void {
    if (!this.open) return;
    this.out.push(msg);
    // The clock is measured with these, so they cannot wait.
    if (msg.t === 'ping' || msg.t === 'pong' || msg.t === 'bye') this.flush();
    else this.timer ??= setTimeout(() => this.flush(), BUNDLE_MS);
  }

  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    // Of a state only the newest counts.
    const last = this.out.map((m) => m.t).lastIndexOf('state');
    const text = JSON.stringify(this.out.filter((m, i) => m.t !== 'state' || i === last));
    this.out = [];
    const parts = Math.ceil(text.length / PART_CHARS), n = this.n++;
    for (let part = 0; part < parts; part++) this.post({ type: 'data', to: this.remoteId, sid: this.sid, n, part, parts, body: text.slice(part * PART_CHARS, (part + 1) * PART_CHARS) });
  }

  heard = 0;
  receive(m: Piece): void {
    this.heard = performance.now();
    if (!this.open || m.n < this.next || !(m.parts > 0 && m.parts <= 40) || !(m.part >= 0 && m.part < m.parts)) return;
    const all = this.got.get(m.n) ?? new Array<string>(m.parts);
    all[m.part] = m.body;
    this.got.set(m.n, all);
    this.deliver();
  }

  private whole = (n: number): boolean => {
    const all = this.got.get(n);
    return !!all && Array.from(all).every((x) => typeof x === 'string');
  };

  private deliver() {
    for (; this.whole(this.next); this.next++) {
      const text = this.got.get(this.next)!.join('');
      this.got.delete(this.next);
      try {
        for (const msg of JSON.parse(text) as WireMessage[]) this.onMessage(msg);
      } catch {
        /* ignore malformed */
      }
    }
    clearTimeout(this.skip);
    if (this.got.size) {
      this.skip = setTimeout(() => {
        const after = [...this.got.keys()].filter(this.whole).sort((a, b) => a - b)[0];
        if (after === undefined) return;
        for (const n of this.got.keys()) if (n < after) this.got.delete(n);
        this.next = after;
        this.deliver();
      }, LOST_MS);
    }
  }

  close(): void {
    if (!this.open) return;
    if (this.out.length) this.flush();
    this.open = false;
    clearTimeout(this.skip);
    this.onClose();
  }
}

export class PeerLink implements Link {
  readonly relayed = false;
  onMessage: (msg: WireMessage) => void = () => {};
  onOpen: () => void = () => {};
  onClose: () => void = () => {};
  private dc: RTCDataChannel | null = null;
  private closed = false;

  /** Diagnostics hook (ICE/connection state changes). */
  onLog: (line: string) => void = () => {};

  private constructor(public readonly remoteId: string, private pc: RTCPeerConnection) {
    pc.addEventListener('iceconnectionstatechange', () => this.onLog(`ICE: ${pc.iceConnectionState}`));
    pc.addEventListener('connectionstatechange', () => {
      this.onLog(`connection: ${pc.connectionState}`);
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
        // 'disconnected' can recover; give it a moment.
        if (pc.connectionState === 'disconnected') {
          setTimeout(() => pc.connectionState === 'disconnected' && this.close(), 5000);
        } else this.close();
      }
    });
  }

  private attach(dc: RTCDataChannel) {
    this.dc = dc;
    dc.onopen = () => this.onOpen();
    dc.onclose = () => this.close();
    dc.onmessage = (ev) => {
      const raw = String(ev.data);
      if (raw.length > MOST_CHARS) return;
      try {
        this.onMessage(JSON.parse(raw) as WireMessage);
      } catch {
        /* ignore malformed */
      }
    };
  }

  static async offer(remoteId: string, iceServers: RTCIceServer[]): Promise<{ link: PeerLink; sdp: string }> {
    const pc = new RTCPeerConnection({ iceServers });
    const link = new PeerLink(remoteId, pc);
    link.attach(pc.createDataChannel('jam', { ordered: true }));
    await pc.setLocalDescription(await pc.createOffer());
    return { link, sdp: await gathered(pc) };
  }

  static async answer(remoteId: string, offerSdp: string, iceServers: RTCIceServer[]): Promise<{ link: PeerLink; sdp: string }> {
    const pc = new RTCPeerConnection({ iceServers });
    const link = new PeerLink(remoteId, pc);
    pc.ondatachannel = (ev) => link.attach(ev.channel);
    await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
    await pc.setLocalDescription(await pc.createAnswer());
    return { link, sdp: await gathered(pc) };
  }

  async accept(answerSdp: string): Promise<void> {
    await this.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
  }

  get open(): boolean {
    return this.dc?.readyState === 'open';
  }

  send(msg: WireMessage): void {
    if (!this.open) return;
    try {
      this.dc!.send(JSON.stringify(msg));
    } catch {
      /* too big for this connection, or just closing: the others still have to get it */
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.dc?.close();
      this.pc.close();
    } catch {
      /* already closed */
    }
    this.onClose();
  }
}

export interface RoomOptions {
  keys: RoomKeys;
  peerId: string;
  role: 'host' | 'guest';
  /** Host: the key that belongs to the link. */
  host?: HostKey;
  relays?: string[];
  iceServers?: RTCIceServer[];
  /** A data channel to a peer is open. */
  onPeer: (link: Link) => void;
  /** Diagnostics: what is happening during connection setup. */
  onLog?: (line: string) => void;
  onRelayStatus?: (connected: number) => void;
}

/**
 * Host: answers every `hello` with an offer.
 * Guest: sends `hello` until the host's offer arrives and the channel opens.
 */
interface Pending { sid: string; link: PeerLink | null; at: number; /** What we sent, to send it again when it got lost. */ sdp?: string; sentAt?: number; answered?: boolean }

export class Room {
  private signaling: NostrSignaling;
  /** One negotiation per remote peer; `link` is null while the offer/answer is being prepared. */
  private pending = new Map<string, Pending>();
  /** Conversations over the relays, by the other member. */
  private relayed = new Map<string, RelayLink>();
  private told = new WeakSet<RelayLink>();
  /**
   * Whose key belongs to which member. Everybody in the jam sees the ids of the others, so an id alone proves nothing: the
   * first key that used it owns it.
   */
  private keyOf = new Map<string, string>();
  /** Guest: the key of the host, once we know it. */
  private hostKey = '';
  private since = 0;
  private locked = false;
  private firstOffer = 0;
  private refreshed = 0;
  private hellosSent = 0;
  private relaysUp = 0;
  private helloTimer?: ReturnType<typeof setInterval>;
  private connected = false;

  constructor(private opts: RoomOptions) {
    this.signaling = new NostrSignaling({
      keys: opts.keys,
      peerId: opts.peerId,
      relays: opts.relays,
      sk: opts.host?.sk,
      onMessage: (m, key) => void this.onSignal(m, key),
      onStatus: (n) => {
        // Guest: say hello as soon as the first relay is up instead of waiting for the next tick.
        if (n > 0 && this.relaysUp === 0 && this.opts.role === 'guest' && !this.connected && this.helloTimer) {
          void this.signaling.send({ type: 'hello' });
        }
        this.relaysUp = n;
        opts.onRelayStatus?.(n);
      },
    });
  }

  get relays(): number {
    return this.signaling.connectedRelays;
  }

  /** Host: from now on only these members can come back. The link is dead for everybody else. */
  lock(members: string[]): void {
    this.locked = true;
    for (const id of [...this.keyOf.keys()]) if (!members.includes(id)) this.forget(id);
  }
  /** The members that can come back here. */
  get known(): string[] {
    return [...this.keyOf.keys()];
  }
  private forget(id: string) {
    this.keyOf.delete(id);
    this.pending.get(id)?.link?.close();
    this.pending.delete(id);
  }

  /** Is this message really from the one it says it is from? */
  private async trusted(m: SignalMessage, key: string): Promise<boolean> {
    if (this.opts.role === 'host') {
      const owner = this.keyOf.get(m.from);
      if (owner) return owner === key;
      if (m.type !== 'hello' || this.locked) return false;
      this.keyOf.set(m.from, key);
      return true;
    }
    if (this.hostKey) return key === this.hostKey;
    if (m.type !== 'offer' && m.type !== 'link') return false;
    if (m.proof === undefined) return performance.now() - this.since > UNPROVEN_MS;
    if (!(await isHostKey(this.opts.keys.secret, key, m.proof))) return false;
    this.hostKey ||= key;
    return this.hostKey === key;
  }

  start(): void {
    this.since = performance.now();
    this.signaling.start();
    if (this.opts.role === 'guest') this.startHello();
  }

  stop(): void {
    clearInterval(this.helloTimer);
    const links = [...this.relayed.values()];
    this.relayed.clear();
    for (const l of links) l.close();
    // What was just said still has to be encrypted.
    if (links.length) setTimeout(() => this.signaling.stop(), 300);
    else this.signaling.stop();
    for (const p of this.pending.values()) p.link?.close();
    this.pending.clear();
  }

  /** Guest: call when the link to the host dropped, to look for it again. */
  /** The network changed, or a link just died: do not trust the sockets. */
  refresh(): void {
    if (performance.now() - this.refreshed < 3000) return;
    this.refreshed = performance.now();
    this.signaling.refresh();
  }

  reconnect(): void {
    this.connected = false;
    this.firstOffer = 0;
    for (const p of this.pending.values()) p.link?.close();
    this.pending.clear();
    this.signaling.start();
    this.startHello();
  }

  private startHello() {
    clearInterval(this.helloTimer);
    const hello = () => {
      if (this.connected) return;
      if (this.hellosSent++ % 5 === 0) this.log(`hello sent (${this.hellosSent}) via ${this.signaling.connectedRelays} relays`);
      const relay = this.firstOffer > 0 && performance.now() - this.firstOffer > FALLBACK_MS;
      void this.signaling.send(relay ? { type: 'hello', relay } : { type: 'hello' });
    };
    hello();
    this.helloTimer = setInterval(hello, 3000);
  }

  private log(line: string) {
    this.opts.onLog?.(line);
  }

  private get ice() {
    return this.opts.iceServers ?? DEFAULT_ICE;
  }

  private relayLink(remoteId: string, sid: string): RelayLink {
    const link = new RelayLink(remoteId, sid, (m) => void this.signaling.send(m, 2));
    const gone = () => {
      if (this.relayed.get(remoteId) === link) this.relayed.delete(remoteId);
    };
    // The engine sets its own onClose. This one comes along with it.
    let own = () => {};
    Object.defineProperty(link, 'onClose', { get: () => () => (gone(), own()), set: (f: () => void) => (own = f) });
    return link;
  }

  private track(link: PeerLink, sid: string, sdp: string, key: string) {
    this.pending.set(link.remoteId, { sid, link, at: Date.now(), sdp, sentAt: Date.now() });
    const short = link.remoteId.slice(0, 4);
    link.onLog = (l) => this.log(`[${short}] ${l}`);
    const timeout = setTimeout(() => {
      if (!link.open) {
        this.log(`[${short}] timed out`);
        link.close();
      }
    }, CONNECT_TIMEOUT_MS);
    link.onOpen = () => {
      clearTimeout(timeout);
      this.log(`[${short}] channel open`);
      this.pending.delete(link.remoteId);
      if (this.opts.role === 'guest') {
        // The relays were faster. That works too.
        if (this.connected) return link.close();
        this.connected = true;
        this.hostKey ||= key;
        clearInterval(this.helloTimer);
        // The host link is up; stop talking to relays until we need them again.
        this.signaling.stop();
      }
      this.opts.onPeer(link);
    };
    const prevClose = link.onClose;
    link.onClose = () => {
      clearTimeout(timeout);
      if (this.pending.get(link.remoteId)?.link === link) this.pending.delete(link.remoteId);
      prevClose();
    };
  }

  private async onSignal(m: SignalMessage, key: string) {
    if (!(await this.trusted(m, key))) return;
    const proof = this.opts.host?.proof;
    const short = m.from.slice(0, 4);
    if (m.type === 'data') {
      const l = this.relayed.get(m.from);
      if (l?.sid !== m.sid) return;
      // A guest that speaks heard our "link", so now it is one.
      if (this.opts.role === 'host' && !this.told.has(l)) {
        this.told.add(l);
        this.opts.onPeer(l);
      }
      l.receive(m);
      return;
    }
    if (this.opts.role === 'host') {
      if (m.type === 'hello') {
        if (m.relay) {
          let l = this.relayed.get(m.from);
          // It was talking and starts over: it lost that conversation.
          if (l?.heard && performance.now() - l.heard > 5000) {
            l.close();
            l = undefined;
          }
          if (!l) this.relayed.set(m.from, (l = this.relayLink(m.from, randomId(6))));
          // Again when it asks again: then the first answer got lost.
          await this.signaling.send({ type: 'link', to: m.from, sid: l.sid, proof });
          return;
        }
        const p = this.pending.get(m.from);
        if (p && Date.now() - p.at < CONNECT_TIMEOUT_MS) {
          // Already busy. Still a hello and no answer: the offer or the answer got lost.
          if (p.sdp && !p.answered && Date.now() - p.sentAt! > RESEND_MS) {
            p.sentAt = Date.now();
            await this.signaling.send({ type: 'offer', to: m.from, sid: p.sid, sdp: p.sdp, proof });
          }
          return;
        }
        p?.link?.close();
        // Reserve before the (slow) ICE gathering, so repeated hellos don't start a second offer.
        const sid = randomId(6);
        this.pending.set(m.from, { sid, link: null, at: Date.now() });
        this.log(`[${short}] hello received, preparing offer`);
        const { link, sdp } = await PeerLink.offer(m.from, this.ice);
        if (this.pending.get(m.from)?.sid !== sid) return link.close();
        this.track(link, sid, sdp, key);
        this.log(`[${short}] offer sent (${describeCandidates(sdp)})`);
        await this.signaling.send({ type: 'offer', to: m.from, sid, sdp, proof });
      } else if (m.type === 'answer') {
        const p = this.pending.get(m.from);
        if (!p?.link || p.sid !== m.sid) return; // stale answer
        if (p.answered) return; // the same answer again
        p.answered = true;
        this.log(`[${short}] answer received (${describeCandidates(m.sdp)})`);
        await p.link.accept(m.sdp).catch((e) => {
          this.log(`[${short}] answer rejected: ${e}`);
          p.link?.close();
        });
      }
    } else if (m.type === 'link' && !this.connected) {
      this.log(`[${short}] no direct connection, going over the relays`);
      this.connected = true;
      this.hostKey ||= key;
      clearInterval(this.helloTimer);
      const l = this.relayLink(m.from, m.sid);
      this.relayed.set(m.from, l);
      this.opts.onPeer(l);
    } else if (m.type === 'offer' && !this.connected) {
      this.firstOffer ||= performance.now();
      const old = this.pending.get(m.from);
      if (old?.sid === m.sid) {
        // The host asks again: our answer got lost.
        if (old.sdp) await this.signaling.send({ type: 'answer', to: m.from, sid: m.sid, sdp: old.sdp });
        return;
      }
      old?.link?.close();
      this.pending.set(m.from, { sid: m.sid, link: null, at: Date.now() });
      this.log(`[${short}] offer received (${describeCandidates(m.sdp)})`);
      const { link, sdp } = await PeerLink.answer(m.from, m.sdp, this.ice);
      if (this.pending.get(m.from)?.sid !== m.sid) return link.close();
      this.track(link, m.sid, sdp, key);
      this.log(`[${short}] answer sent (${describeCandidates(sdp)})`);
      await this.signaling.send({ type: 'answer', to: m.from, sid: m.sid, sdp });
    }
  }
}

/** "2 host (mDNS), 1 srflx" - which ICE candidates an SDP carries. */
export function describeCandidates(sdp: string): string {
  const counts: Record<string, number> = {};
  let mdns = 0;
  for (const line of sdp.split(/\r?\n/)) {
    const m = /^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\w+)/.exec(line);
    if (!m) continue;
    counts[m[2]!] = (counts[m[2]!] ?? 0) + 1;
    if (m[1]!.endsWith('.local')) mdns++;
  }
  const parts = Object.entries(counts).map(([k, v]) => `${v} ${k}`);
  if (mdns) parts.push(`${mdns} mDNS`);
  return parts.join(', ') || 'no candidates';
}
