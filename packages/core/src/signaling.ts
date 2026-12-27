/**
 * Serverless signaling over public Nostr relays.
 *
 * Every peer uses a throwaway Nostr key. Messages are ephemeral events
 * (kind 25050, relays do not store them) tagged with the room topic, and their
 * content is AES-GCM encrypted with the room key, so relays only see noise.
 * Several relays are used at once; duplicates are dropped by event id.
 */
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { decrypt, encrypt, type RoomKeys } from './link';

export const SIGNAL_KIND = 25050;
export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.band',
  'wss://nostr.mom',
  'wss://relay.snort.social',
];
/** Clocks of devices differ, sometimes minutes. Relays keep nothing of this kind, so old messages hardly exist. */
const MAX_AGE_MS = 15 * 60_000;
/** Ask a relay for a sign of life this often. A phone that changes network leaves sockets that look open and are not. */
const ALIVE_EVERY_MS = 45_000;
const ALIVE_WAIT_MS = 10_000;

export type SignalMessage =
  /** relay: no direct connection is possible, so everything goes over the relays. */
  | { type: 'hello'; from: string; relay?: boolean; ts: number }
  /** The host agrees to that. */
  | { type: 'link'; from: string; to: string; sid: string; ts: number }
  /** A piece of what otherwise goes over the direct connection. */
  | { type: 'data'; from: string; to: string; sid: string; n: number; part: number; parts: number; body: string; ts: number }
  | { type: 'offer'; from: string; to: string; sid: string; sdp: string; ts: number }
  | { type: 'answer'; from: string; to: string; sid: string; sdp: string; ts: number };

type Unsent<T> = T extends unknown ? Omit<T, 'from' | 'ts'> : never;

export interface SignalingOptions {
  keys: RoomKeys;
  peerId: string;
  relays?: string[];
  onMessage: (msg: SignalMessage) => void;
  onStatus?: (connectedRelays: number) => void;
}

interface RelayConn {
  url: string;
  ws: WebSocket | null;
  retry: number;
  timer?: ReturnType<typeof setTimeout>;
  heard: number;
}

export class NostrSignaling {
  private sk = generateSecretKey();
  private pk = getPublicKey(this.sk);
  private conns: RelayConn[];
  private seen = new Set<string>();
  private subId = Math.random().toString(36).slice(2, 10);
  private stopped = true;
  private alive?: ReturnType<typeof setInterval>;

  constructor(private opts: SignalingOptions) {
    this.conns = (opts.relays ?? DEFAULT_RELAYS).map((url) => ({ url, ws: null, retry: 0, heard: 0 }));
  }

  start(): void {
    this.stopped = false;
    for (const c of this.conns) if (!c.ws) { clearTimeout(c.timer); c.retry = 0; this.connect(c); }
    clearInterval(this.alive);
    this.alive = setInterval(() => this.check(), ALIVE_EVERY_MS);
  }

  /** The network changed: whatever is open now leads nowhere. */
  refresh(): void {
    if (this.stopped) return;
    for (const c of this.conns) this.drop(c);
    this.start();
  }

  private drop(c: RelayConn) {
    const ws = c.ws;
    c.ws = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close();
    } catch {
      /* was still opening */
    }
  }

  private check() {
    for (const c of this.conns) {
      const ws = c.ws;
      if (ws?.readyState !== WebSocket.OPEN) continue;
      const asked = performance.now();
      this.subscribe(ws);
      setTimeout(() => {
        if (c.ws !== ws || c.heard >= asked || this.stopped) return;
        this.drop(c);
        this.connect(c);
        this.reportStatus();
      }, ALIVE_WAIT_MS);
    }
  }

  private subscribe(ws: WebSocket) {
    ws.send(JSON.stringify(['REQ', this.subId, { kinds: [SIGNAL_KIND], '#t': [this.opts.keys.topic], since: Math.floor((Date.now() - MAX_AGE_MS) / 1000) }]));
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.alive);
    for (const c of this.conns) {
      clearTimeout(c.timer);
      this.drop(c);
    }
    this.reportStatus();
  }

  get connectedRelays(): number {
    return this.conns.filter((c) => c.ws?.readyState === WebSocket.OPEN).length;
  }

  /** most: over how many relays. Finding each other uses all of them, a conversation does not have to. */
  async send(msg: Unsent<SignalMessage>, most = Infinity): Promise<void> {
    const full = { ...msg, from: this.opts.peerId, ts: Date.now() };
    const content = await encrypt(this.opts.keys.key, full);
    const event = finalizeEvent(
      {
        kind: SIGNAL_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['t', this.opts.keys.topic]],
        content,
      },
      this.sk,
    );
    const frame = JSON.stringify(['EVENT', event]);
    for (const c of this.conns.filter((x) => x.ws?.readyState === WebSocket.OPEN).slice(0, most)) c.ws!.send(frame);
  }

  private reportStatus() {
    this.opts.onStatus?.(this.connectedRelays);
  }

  private connect(c: RelayConn) {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(c.url);
    } catch {
      return this.scheduleReconnect(c);
    }
    c.ws = ws;
    ws.onopen = () => {
      c.retry = 0;
      this.subscribe(ws);
      this.reportStatus();
    };
    ws.onmessage = (ev) => {
      c.heard = performance.now();
      void this.handle(String(ev.data));
    };
    ws.onclose = () => {
      if (c.ws === ws) c.ws = null;
      this.reportStatus();
      this.scheduleReconnect(c);
    };
    ws.onerror = () => ws.close();
  }

  private scheduleReconnect(c: RelayConn) {
    if (this.stopped) return;
    clearTimeout(c.timer);
    const delay = Math.min(30_000, 1000 * 2 ** c.retry++);
    c.timer = setTimeout(() => this.connect(c), delay);
  }

  private async handle(raw: string) {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(data) || data[0] !== 'EVENT') return;
    const event = data[2] as { id?: string; pubkey?: string; kind?: number; content?: string };
    if (!event?.id || event.kind !== SIGNAL_KIND || event.pubkey === this.pk || typeof event.content !== 'string') return;
    if (this.seen.has(event.id)) return;
    this.seen.add(event.id);
    if (this.seen.size > 2000) this.seen = new Set([...this.seen].slice(-1000));
    // Decryption with the room key authenticates the message (AES-GCM).
    const msg = await decrypt<SignalMessage>(this.opts.keys.key, event.content);
    if (!msg || typeof msg.from !== 'string' || msg.from === this.opts.peerId) return;
    if (Math.abs(Date.now() - msg.ts) > MAX_AGE_MS) return;
    if ('to' in msg && msg.to !== this.opts.peerId) return;
    this.opts.onMessage(msg);
  }
}
