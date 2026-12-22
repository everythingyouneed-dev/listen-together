import type { EngineView } from '@lt/core';

/** What the join page may know about the jam. */
export function joinView(v: EngineView) {
  return {
    phase: v.phase,
    role: v.role,
    jamName: v.state?.name,
    hostName: v.state?.members.find((m) => m.role === 'host')?.name,
    members: v.state?.members.length ?? 0,
    platform: v.player.platform,
    playerStatus: v.player.status,
    endReason: v.endReason,
  };
}
