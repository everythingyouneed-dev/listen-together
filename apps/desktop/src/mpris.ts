/**
 * Linux: drives the Spotify desktop app over MPRIS (D-Bus), so the jam plays
 * in the user's own Spotify app. Works with a free account (unlike the Web
 * API, which only lets Premium accounts be controlled).
 *
 * To the app this looks like the Spotify page bridge of the extension
 * (lib/spotify-page.ts): it sends the same 'report' messages and answers the
 * same commands (load, play, pause, seek). Search is not possible over MPRIS:
 * it answers with an error and the engine falls back to the Web API.
 */
import dbus, { type ClientInterface, type MessageBus, type Variant } from 'dbus-next';

dbus.setBigIntCompat(true);

const PATH = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const isSpotify = (name: string) => name === 'org.mpris.MediaPlayer2.spotify' || name.startsWith('org.mpris.MediaPlayer2.spotify.instance');

export type MprisEvent = { type: 'opened' } | { type: 'closed' } | { type: 'message'; data: unknown };

interface Command {
  source?: string;
  id?: number;
  cmd?: string;
  id_?: string;
  positionMs?: number;
  playing?: boolean;
}

type Metadata = Record<string, Variant>;

function num(v: unknown): number {
  if (typeof v === 'bigint') return Number(v);
  if (v && typeof (v as { toNumber?: () => number }).toNumber === 'function') return (v as { toNumber(): number }).toNumber();
  return Number(v) || 0;
}

/** Spotify's MPRIS track id: '/com/spotify/track/<id>' (newer) or 'spotify:track:<id>' (older). */
function parseId(meta: Metadata): { id: string | null; ad: boolean } {
  const raw = String(meta['mpris:trackid']?.value ?? '');
  const url = String(meta['xesam:url']?.value ?? '');
  if (/\/ad\/|spotify:ad:/.test(raw)) return { id: null, ad: true };
  const m = raw.match(/(?:\/com\/spotify\/track\/|spotify:track:)([A-Za-z0-9]{22})/) ?? url.match(/open\.spotify\.com\/track\/([A-Za-z0-9]{22})/);
  return { id: m?.[1] ?? null, ad: false };
}

export class SpotifyMpris {
  private bus: MessageBus | null = null;
  private name: string | null = null;
  private player: ClientInterface | null = null;
  private props: ClientInterface | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private meta: Metadata = {};
  private playing = false;
  /**
   * Our own estimate of the position: some Spotify versions always report
   * Position 0. Reset on song changes, Seeked signals and play/pause.
   */
  private est = { base: 0, at: Date.now(), id: '' };

  constructor(private emit: (ev: MprisEvent) => void) {}

  get connected(): boolean {
    return !!this.player;
  }

  async start(): Promise<void> {
    try {
      this.bus = dbus.sessionBus();
      const obj = await this.bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus');
      const iface = obj.getInterface('org.freedesktop.DBus');
      iface.on('NameOwnerChanged', (name: string, _old: string, owner: string) => {
        if (!isSpotify(name)) return;
        if (owner) void this.attach(name);
        else if (name === this.name) this.detach();
      });
      const names = (await iface.ListNames()) as string[];
      const found = names.find(isSpotify);
      if (found) await this.attach(found);
    } catch (e) {
      console.warn('[listen-together] no D-Bus session bus, the Spotify app is controlled through the Web API only:', e);
    }
  }

  /** Brings the Spotify window to the front. False when Spotify does not run. */
  async raise(): Promise<boolean> {
    if (!this.bus || !this.name) return false;
    try {
      const obj = await this.bus.getProxyObject(this.name, PATH);
      await obj.getInterface('org.mpris.MediaPlayer2').Raise();
      return true;
    } catch {
      return false;
    }
  }

  private async attach(name: string) {
    if (!this.bus || (this.name === name && this.player)) return;
    try {
      const obj = await this.bus.getProxyObject(name, PATH);
      this.player = obj.getInterface(PLAYER);
      this.props = obj.getInterface('org.freedesktop.DBus.Properties');
    } catch {
      return;
    }
    this.name = name;
    this.props.on('PropertiesChanged', (iface: string, changed: Record<string, Variant>) => {
      if (iface !== PLAYER) return;
      if (changed.Metadata) this.onMeta(changed.Metadata.value as Metadata);
      if (changed.PlaybackStatus) this.onStatus(String(changed.PlaybackStatus.value));
      void this.report();
    });
    this.player.on('Seeked', (us: unknown) => {
      this.setEst(num(us) / 1000);
      void this.report();
    });
    try {
      this.onMeta((await this.props.Get(PLAYER, 'Metadata')).value as Metadata);
      this.onStatus(String((await this.props.Get(PLAYER, 'PlaybackStatus')).value));
    } catch {
      // Spotify is still starting: the next report fills it in
    }
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.report(), 1000);
    this.emit({ type: 'opened' });
    void this.report();
  }

  private detach() {
    clearInterval(this.timer);
    this.player = null;
    this.props = null;
    this.name = null;
    this.meta = {};
    this.emit({ type: 'closed' });
  }

  private estimate(): number {
    return this.est.base + (this.playing ? Date.now() - this.est.at : 0);
  }

  private setEst(ms: number) {
    this.est.base = ms;
    this.est.at = Date.now();
  }

  private onMeta(meta: Metadata) {
    this.meta = meta ?? {};
    const id = parseId(this.meta).id ?? '';
    if (id !== this.est.id) {
      this.est.id = id;
      this.setEst(0);
    }
  }

  private onStatus(status: string) {
    const playing = status === 'Playing';
    if (playing === this.playing) return;
    this.setEst(this.estimate());
    this.playing = playing;
  }

  private async position(): Promise<number> {
    const est = this.estimate();
    try {
      const pos = num((await this.props!.Get(PLAYER, 'Position')).value) / 1000;
      if (pos === 0 && est > 1500) return est; // a Spotify that always says 0
      this.setEst(pos);
      return pos;
    } catch {
      return est;
    }
  }

  private async report() {
    if (!this.player) return;
    const { id, ad } = parseId(this.meta);
    const positionMs = Math.round(await this.position());
    const title = String(this.meta['xesam:title']?.value ?? '');
    const durationMs = Math.round(num(this.meta['mpris:length']?.value) / 1000);
    const artists = ((this.meta['xesam:artist']?.value as string[] | undefined) ?? []).filter(Boolean);
    const report = {
      trackId: id,
      positionMs,
      playing: this.playing,
      at: Date.now(),
      ad: ad && this.playing,
      // Only describe the song once Spotify has its details: the engine waits for that.
      ...(id && title && durationMs > 0
        ? {
            track: {
              key: `spotify:${id}`,
              title,
              artists,
              album: String(this.meta['xesam:album']?.value ?? '') || undefined,
              durationMs,
              artwork: String(this.meta['mpris:artUrl']?.value ?? '') || undefined,
              ids: { spotify: id },
            },
          }
        : {}),
    };
    this.emit({ type: 'message', data: { source: 'lt-bridge', type: 'report', report } });
  }

  private async seekTo(ms: number) {
    const trackPath = String(this.meta['mpris:trackid']?.value ?? '');
    if (trackPath.startsWith('/')) await this.player!.SetPosition(trackPath, BigInt(Math.round(ms * 1000)));
    else await this.player!.Seek(BigInt(Math.round((ms - (await this.position())) * 1000)));
    this.setEst(ms);
  }

  private async waitForTrack(id: string, timeoutMs: number): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      try {
        this.onMeta((await this.props!.Get(PLAYER, 'Metadata')).value as Metadata);
      } catch {
        // keep waiting
      }
      if (parseId(this.meta).id === id) return true;
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  }

  /** A command from the engine, in the page-bridge format. */
  async handle(msg: Command): Promise<void> {
    if (msg?.source !== 'lt-content' || !msg.id) return; // id 0: fire-and-forget (jamState), nothing to do here
    const reply = (result: unknown, error?: string) =>
      this.emit({ type: 'message', data: { source: 'lt-bridge', type: 'reply', id: msg.id, result, error } });
    if (!this.player) return reply(null, 'spotify-no-tab');
    try {
      switch (msg.cmd) {
        case 'load': {
          const id = String(msg.id_);
          await this.player.OpenUri(`spotify:track:${id}`);
          if (!(await this.waitForTrack(id, 6000))) return reply(null, 'spotify-local-load-failed');
          const pos = Number(msg.positionMs) || 0;
          if (pos > 1500) await this.seekTo(pos);
          if (msg.playing) await this.player.Play();
          else await this.player.Pause();
          break;
        }
        case 'play':
          await this.player.Play();
          break;
        case 'pause':
          await this.player.Pause();
          break;
        case 'seek':
          await this.seekTo(Number(msg.positionMs) || 0);
          break;
        case 'search':
          return reply(null, 'spotify-local-no-search');
        default:
          return reply(null, `unknown command ${msg.cmd}`);
      }
      setTimeout(() => void this.report(), 300);
      reply(true);
    } catch (e) {
      reply(null, e instanceof Error ? e.message : String(e));
    }
  }
}
