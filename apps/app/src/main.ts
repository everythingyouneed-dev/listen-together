import './globals';
import { mount } from 'svelte';
import type { EngineView } from '@lt/core';
import type { UiMessage } from '@/lib/messages';
import background from '@/entrypoints/background';
import { loadNative } from './native';
import { onEngineView, playerEvents, restorePlayers, startPlayers } from './players';
import { loadSettings } from '@/lib/settings';
import { applySpotifyShare, readSpotifyShare } from '@/lib/spotify-auth';
import { browser } from './shim/browser';
import { at } from './i18n';
import { syncPassName } from './pass-name';
import { keepSpotify } from './pass-spotify';
import { keepSwipe } from './pass-swipe';
import { toBg, toEngine } from '@/lib/rpc';
import Shell from './Shell.svelte';
import '@/lib/ui/style.css';
import './shell.css';

function jamText(view: EngineView): string {
  const track = view.state?.playback.track;
  if (track) return `${track.title} · ${track.artists.join(', ')}`;
  if (view.solo) return 'Listen Together';
  return view.state?.name ?? at('jamRunning');
}

async function boot() {
  const native = await loadNative();
  startPlayers();

  // The extension's background logic, unchanged: it hosts the jam engine and
  // answers the UI. Its "tabs" are our players.
  (background as unknown as { main(): void }).main();

  // Desktop: the browser extension on this computer shares its Spotify connection with us, and we ours with it.
  native.onShareRequest?.((op, body) => (op === 'get' ? readSpotifyShare() : applySpotifyShare(body)));

  // Follow the engine: keep the YT Music bridge informed and keep the app
  // alive in the background while a jam runs.
  let lastActive = false;
  let lastText = '';
  browser.runtime.onMessage.addListener((msg: unknown) => {
    const m = msg as UiMessage;
    if (m?.to !== 'ui' || m.type !== 'view') return;
    onEngineView(m.view);
    const active = m.view.phase !== 'idle' && m.view.phase !== 'ended';
    const text = active ? jamText(m.view) : '';
    if (active !== lastActive) playerEvents.onJam.forEach((cb) => cb(active));
    if (active !== lastActive || text !== lastText) {
      lastActive = active;
      lastText = text;
      native.setJamActive(active, text);
    }
  });

  // Debugging from DevTools: localStorage['lt-debug'] = '1', then reload.
  if (import.meta.env.DEV || localStorage.getItem('lt-debug')) Object.assign(window, { __lt: { toBg, toEngine } });

  void syncPassName();
  if (native.os === 'android') { keepSpotify(); keepSwipe(); }
  mount(Shell, { target: document.getElementById('app')! });
  await native.init();
  await restorePlayers((await loadSettings()).platform);
}

void boot();
