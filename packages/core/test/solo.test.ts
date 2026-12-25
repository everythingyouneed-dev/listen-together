import { afterEach, describe, expect, it } from 'vitest';
import { JamEngine, parseLink, type EngineView, type Track } from '../src';

const track = (id: string): Track => ({ key: `yt:${id}`, title: id, artists: ['A'], durationMs: 200_000, ids: { ytmusic: id } });
let view: EngineView;
const engine = new JamEngine({ profile: () => ({ name: 'Me', platform: 'ytmusic' }), adapter: () => null, onChange: (v) => (view = v), relays: [] });
afterEach(() => engine.leave());

describe('listening alone', () => {
  it('plays and queues without a jam: no link and no room', () => {
    engine.listenAlone();
    engine.dispatch({ type: 'playNow', track: track('a'), positionMs: 60_000, playing: true });
    engine.dispatch({ type: 'queueAdd', track: track('b') });
    expect(view).toMatchObject({ phase: 'connected', solo: true, link: null, relays: 0 });
    expect(view.state!.playback.track!.key).toBe('yt:a');
    expect(view.state!.queue).toHaveLength(1);
    expect((engine as unknown as { room: unknown }).room).toBeNull();
  });

  it('becomes a jam only when asked, with the same song and queue', async () => {
    engine.listenAlone();
    engine.dispatch({ type: 'playNow', track: track('a'), positionMs: 0, playing: true });
    engine.dispatch({ type: 'queueAdd', track: track('b') });
    const id = view.myId, secret = await engine.host();
    expect(parseLink(view.link!)).toBe(secret);
    expect(view).toMatchObject({ phase: 'connected', solo: false, myId: id });
    expect(view.state!.queue[0]!.track.key).toBe('yt:b');
    engine.leave();
    expect(view).toMatchObject({ phase: 'ended', solo: false, link: null });
  });
});
