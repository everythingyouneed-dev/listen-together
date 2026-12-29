import { can, positionAt, type Action, type EngineView, type PermissionKey } from '@lt/core';
import type { HostView } from './messages';

/** What the join page may know about the jam. */
export function joinView(v: EngineView) {
  return {
    // Listening alone is not a jam: the site still offers to start one.
    phase: v.solo ? 'idle' : v.phase,
    role: v.role,
    jamName: v.state?.name,
    hostName: v.state?.members.find((m) => m.role === 'host')?.name,
    members: v.state?.members.length ?? 0,
    platform: v.player.platform,
    playerStatus: v.player.status,
    endReason: v.endReason,
  };
}

/** The same for the page of a link: that one waits until the person answered (engine-host.ts, 'ask'). */
export function linkView(v: HostView) {
  if (v.asked === 'open') return { ...joinView(v), phase: 'asking' as const };
  if (v.asked === 'no') return { ...joinView(v), phase: 'ended' as const, endReason: 'refused' as const };
  return joinView(v);
}

/** The control panel on tools/listen-together of our site: what it shows. The key of the jam is only in the answer to 'link'. */
export function panelView(v: EngineView) {
  const s = v.state, p = s?.playback, may = (k: PermissionKey) => !!s && !s.hostReadOnly && can(s, v.myId, k);
  return {
    ...joinView(v),
    members: (s?.members ?? []).map((m) => ({ name: m.name, role: m.role, platform: m.platform })),
    track: p?.track ? { title: p.track.title, artists: p.track.artists, artwork: p.track.artwork, durationMs: p.track.durationMs } : null,
    playing: !!p?.playing,
    positionMs: p ? positionAt(p, Date.now() + v.clockOffset) : 0,
    queue: (s?.queue ?? []).slice(0, 50).map((q) => ({ id: q.id, title: q.track.title, artists: q.track.artists })),
    readOnly: !!s?.hostReadOnly,
    can: { playPause: may('playPause'), skip: may('skip'), queueAdd: may('queueAdd'), queueManage: may('queueManage') },
  };
}

const text = (v: unknown, n: number) => String(v ?? '').slice(0, n);
/** Only these actions may come from the site, and every field is made again. */
export function panelAction(a: unknown): Action | null {
  const x = a as { type?: string; itemId?: unknown; track?: Record<string, unknown> } | null;
  if (x?.type === 'play' || x?.type === 'pause' || x?.type === 'next' || x?.type === 'prev') return { type: x.type };
  if (x?.type === 'queueRemove' && typeof x.itemId === 'string') return { type: 'queueRemove', itemId: x.itemId };
  const id = (x?.track?.ids as { ytmusic?: unknown } | undefined)?.ytmusic;
  if (x?.type === 'queueAdd' && typeof id === 'string' && /^[\w-]{11}$/.test(id) && Array.isArray(x.track!.artists))
    return { type: 'queueAdd', track: { key: `yt:${id}`, title: text(x.track!.title, 200), artists: x.track!.artists.slice(0, 5).map((n) => text(n, 200)), durationMs: 0, artwork: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, ids: { ytmusic: id } } };
  return null;
}
