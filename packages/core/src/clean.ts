/**
 * Whatever comes from another device is made again here, field by field, before anything else sees it. Other members run
 * their own copy of the code and can send what they like: numbers that are none, endless texts, or a picture on their own
 * server that would tell them the address of everybody who sees it.
 */
import type { Action, Allowed, JamState, Member, Permissions, Platform, QueueItem, Track } from './types';
import { PERMISSION_KEYS, PLATFORMS } from './types';

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const WEEK_MS = 7 * 24 * 60 * 60_000;
/** Not a number, or an impossible one: 0. */
const time = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(WEEK_MS, v)) : 0);
const moment = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const isPlatform = (v: unknown): v is Platform => PLATFORMS.includes(v as Platform);
/** The id of a song goes into addresses, so only what an id can be. */
export const isSongId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);
const isAllowed = (v: unknown): v is Allowed => v === 'everyone' || v === 'cohosts' || v === 'host';

/** Covers come from YouTube and Spotify. Anywhere else, whoever owns that server would see who looks at it. */
const COVERS = /^(?:(?:lh|yt)\d\.(?:googleusercontent|ggpht)\.com|(?:[\w-]+\.)*(?:ytimg\.com|scdn\.co|spotifycdn\.com))$/;
export function cleanArtwork(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 600) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.port && !u.username && COVERS.test(u.hostname) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

export function cleanTrack(v: unknown): Track | null {
  const o = obj(v), key = text(o?.key, 200);
  if (!o || !key) return null;
  const ids: Track['ids'] = {}, raw = obj(o.ids) ?? {};
  for (const p of PLATFORMS) if (Object.hasOwn(raw, p) && isSongId(raw[p])) ids[p] = raw[p];
  const t: Track = { key, title: text(o.title, 200), artists: list(o.artists, 10).map((a) => text(a, 80)).filter(Boolean), durationMs: time(o.durationMs), ids };
  const album = text(o.album, 150), artwork = cleanArtwork(o.artwork), notFound = list(o.notFound, 5).filter(isPlatform);
  if (album) t.album = album;
  if (artwork) t.artwork = artwork;
  if (typeof o.isrc === 'string' && /^[A-Za-z0-9-]{12,15}$/.test(o.isrc)) t.isrc = o.isrc;
  if (notFound.length) t.notFound = [...new Set(notFound)];
  return t;
}

/** What a guest asks. null: nothing we know. */
export function cleanAction(v: unknown): Action | null {
  const o = obj(v);
  switch (o?.type) {
    case 'play':
    case 'pause':
    case 'next':
    case 'prev':
      return { type: o.type };
    case 'seek':
      return typeof o.positionMs === 'number' && Number.isFinite(o.positionMs) ? { type: 'seek', positionMs: time(o.positionMs) } : null;
    case 'playNow': {
      const track = cleanTrack(o.track);
      return track && { type: 'playNow', track, positionMs: time(o.positionMs), playing: o.playing !== false };
    }
    case 'queueAdd': {
      const track = cleanTrack(o.track);
      return track && { type: 'queueAdd', track, next: o.next === true };
    }
    case 'queueRemove':
      return { type: 'queueRemove', itemId: text(o.itemId, 64) };
    case 'queueMove':
      return Number.isInteger(o.toIndex) ? { type: 'queueMove', itemId: text(o.itemId, 64), toIndex: o.toIndex as number } : null;
    case 'kick':
      return { type: 'kick', memberId: text(o.memberId, 64) };
    case 'resolve':
      return isPlatform(o.platform) && (o.id === null || isSongId(o.id)) ? { type: 'resolve', trackKey: text(o.trackKey, 200), platform: o.platform, id: o.id } : null;
    // Only the host may do these, and the host does not ask over the network.
    default:
      return null;
  }
}

/** The jam as a guest gets it. null: not a jam. */
export function cleanState(v: unknown): JamState | null {
  const o = obj(v), p = obj(o?.playback);
  if (!o || !p || typeof o.hostId !== 'string' || typeof o.version !== 'number') return null;
  const tracks = (x: unknown, max: number) => list(x, max).map(cleanTrack).filter((t): t is Track => !!t);
  const permissions = {} as Permissions, asked = obj(o.permissions) ?? {};
  for (const k of PERMISSION_KEYS) permissions[k] = isAllowed(asked[k]) ? asked[k] : 'host';
  const members = list(o.members, 500).flatMap((m): Member[] => {
    const x = obj(m), id = text(x?.id, 64);
    if (!x || !id) return [];
    return [{ id, name: text(x.name, 40), platform: isPlatform(x.platform) ? x.platform : 'ytmusic', role: id === o.hostId ? 'host' : x.role === 'cohost' ? 'cohost' : 'guest', joinedAt: moment(x.joinedAt) }];
  });
  const queue = list(o.queue, 200).flatMap((q): QueueItem[] => {
    const x = obj(q), track = cleanTrack(x?.track);
    return x && track ? [{ id: text(x.id, 64), track, addedBy: text(x.addedBy, 64) }] : [];
  });
  const track = cleanTrack(p.track);
  return {
    name: text(o.name, 60), hostId: o.hostId.slice(0, 64), members, queue, permissions, version: o.version,
    playback: { track, playing: !!track && p.playing === true, positionMs: time(p.positionMs), updatedAt: moment(p.updatedAt) },
    history: tracks(o.history, 30),
    ...(o.hostReadOnly === true ? { hostReadOnly: true } : {}),
  };
}
