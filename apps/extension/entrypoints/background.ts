import { browser } from 'wxt/browser';
import { appLinkInfo, linkWithApp, startAppLink, syncWithApp } from '@/lib/app-link';
import { createEngineHost, type BgCall } from '@/lib/engine-host';
import { linkView, panelAction, panelView } from '@/lib/join-view';
import { isValidSecret, type EngineView } from '@lt/core';
import type { AnyMessage, BgRequest, EngineRequest, EngineSettings, HostView } from '@/lib/messages';
import { listen, send } from '@/lib/rpc';
import { loadSettings, saveSettings, SETTINGS_KEY } from '@/lib/settings';
import { SPOTIFY_SETUP_KEY, SPOTIFY_TOKEN_KEY, spotifyConnected, spotifyInfo, spotifyLogin, spotifyLogout, spotifyToken } from '@/lib/spotify-auth';

export default defineBackground(() => {
  // Chrome/Edge MV3: the service worker cannot do WebRTC, so the engine lives
  // in an offscreen document. Firefox: the background page can host it.
  const useOffscreen = !import.meta.env.FIREFOX;
  let local: ReturnType<typeof createEngineHost> | null = null;
  let creating: Promise<void> | null = null;

  async function engineSettings(): Promise<EngineSettings> {
    return { ...(await loadSettings()), spotifyConnected: await spotifyConnected() };
  }

  async function offscreenOpen(): Promise<boolean> {
    const contexts = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType] });
    return contexts.length > 0;
  }

  async function ensureEngine(): Promise<void> {
    if (!useOffscreen || (await offscreenOpen())) return;
    creating ??= browser.offscreen
      .createDocument({
        url: browser.runtime.getURL('/offscreen.html'),
        reasons: ['WEB_RTC' as Browser.offscreen.Reason],
        justification: 'Keeps the peer-to-peer connection of your jam alive.',
      })
      .catch((e: unknown) => {
        if (!String(e).includes('single offscreen')) throw e;
      })
      .finally(() => (creating = null));
    await creating;
  }

  async function engineCall<T = unknown>(msg: EngineRequest): Promise<T | undefined> {
    if (local) return (await local.handle(msg)) as T;
    await ensureEngine();
    // The offscreen document may need a moment to register its listener.
    for (let i = 0; i < 10; i++) {
      const res = await send<T>(msg);
      if (res !== undefined) return res;
      await new Promise((r) => setTimeout(r, 100));
    }
    return undefined;
  }

  /**
   * A link can be anywhere, also behind a page that opens it by itself. Joining tells your name to the others and lets them
   * choose what you hear, so the person answers first, in a window of the extension (the app shows the question itself).
   */
  let askWindow: number | undefined;
  async function askToJoin(secret: string): Promise<boolean> {
    const v = await engineCall<HostView>({ to: 'engine', type: 'ask', secret });
    if (v?.asked !== 'open' || !browser.windows?.create) return !!v;
    // The page can ask again (it was reloaded): one window is enough.
    if (askWindow !== undefined && (await browser.windows.update(askWindow, { focused: true }).catch(() => null))) return true;
    askWindow = (await browser.windows.create({ url: browser.runtime.getURL('/popup.html#ask'), type: 'popup', width: 400, height: 520, focused: true }).catch(() => null))?.id;
    return true;
  }

  async function handle(msg: BgRequest): Promise<unknown> {
    switch (msg.type) {
      case 'myTabId':
        return null; // answered in the listener, which knows the sender
      case 'ensureEngine':
        await ensureEngine();
        return true;
      case 'getEngineSettings':
        return engineSettings();
      case 'setPlatform':
        await saveSettings({ platform: msg.platform });
        return true;
      case 'engine':
        return engineCall(msg.msg);
      case 'join':
        return askToJoin(msg.secret);
      case 'toTab':
        try {
          return (await browser.tabs.sendMessage(msg.tabId, msg.msg)) ?? null;
        } catch (e) {
          return { error: String(e) };
        }
      case 'spotifyToken':
        return spotifyToken();
      case 'spotifyLogin':
        try {
          await spotifyLogin();
          return { ok: true };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      case 'spotifyLogout':
        await spotifyLogout();
        return { ok: true };
      case 'openSpotify': {
        const tabs = await browser.tabs.query({ url: 'https://open.spotify.com/*' });
        if (tabs.length) return true;
        const url = msg.trackId ? `https://open.spotify.com/track/${msg.trackId}` : 'https://open.spotify.com/';
        await browser.tabs.create({ url, active: true });
        return true;
      }
      case 'spotifyInfo':
        // The desktop app may have logged in (or out) in the meantime.
        await syncWithApp();
        return spotifyInfo();
      case 'appLinkInfo':
        return appLinkInfo();
      case 'appLinkStart':
        return linkWithApp();
      case 'spotifySetupStart':
        await browser.storage.local.set({ [SPOTIFY_SETUP_KEY]: Date.now() });
        await browser.tabs.create({ url: 'https://developer.spotify.com/dashboard/create', active: true });
        return true;
      case 'openYtMusic': {
        const tabs = await browser.tabs.query({ url: 'https://music.youtube.com/*' });
        if (tabs.length) return true;
        const url = msg.videoId ? `https://music.youtube.com/watch?v=${msg.videoId}` : 'https://music.youtube.com/';
        await browser.tabs.create({ url, active: !msg.quiet });
        return true;
      }
    }
  }

  const bgCall: BgCall = async <T,>(msg: BgRequest) => (await handle(msg)) as T;

  if (!useOffscreen) {
    local = createEngineHost(bgCall);
    listen<EngineRequest>('engine', (m, sender) =>
    local!.handle(m.type === 'ytReport' || m.type === 'spReport' ? { ...m, tabId: sender.tab?.id } : m),
  );
  }
  listen<BgRequest>('bg', (m, sender) => (m.type === 'myTabId' ? (sender.tab?.id ?? null) : handle(m)));

  // The join page on everythingyouneed.dev (Chrome and Edge; Firefox uses join.content.ts).
  browser.runtime.onMessageExternal?.addListener((msg: unknown, sender, sendResponse) => {
    const url = new URL(sender.url ?? 'about:blank');
    const page = url.origin === 'https://everythingyouneed.dev' && /^(?:\/[a-z]{2})?\/tools\/listen-together\/(join\/|swipe\/)?(?:index\.html)?$/.exec(url.pathname);
    if (!page) return false;
    const m = msg as { type?: string; secret?: string; action?: unknown } | null;
    // The control panel and the swipe page. Not on the join page: there someone else chose the link.
    if (page[1] !== 'join/') {
      const answer = async (): Promise<unknown> => {
        const now = async (v?: EngineView) => { const x = v ?? (await engineCall<EngineView>({ to: 'engine', type: 'getView' })); return x && panelView(x); };
        if (m?.type === 'panel') return now();
        if (m?.type === 'host') return now(await engineCall<EngineView>({ to: 'engine', type: 'host' }));
        if (m?.type === 'leave') return now(await engineCall<EngineView>({ to: 'engine', type: 'leave' }));
        if (m?.type === 'link') return (await engineCall<EngineView>({ to: 'engine', type: 'getView' }))?.link ?? null;
        const action = m?.type === 'do' ? panelAction(m.action) : null;
        return action ? now(await engineCall<EngineView>({ to: 'engine', type: 'dispatch', action })) : null;
      };
      void answer().then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (m?.type === 'join' && typeof m.secret === 'string' && isValidSecret(m.secret)) {
      void askToJoin(m.secret).then(sendResponse);
      return true;
    }
    if (m?.type === 'view') {
      void engineCall<HostView>({ to: 'engine', type: 'getView' }).then((v) => sendResponse(v && linkView(v)));
      return true;
    }
    return false;
  });
  // Share the Spotify connection with the desktop app on this computer, when the user allowed that.
  startAppLink();

  // Keep the engine's copy of the settings up to date.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(SETTINGS_KEY in changes || SPOTIFY_TOKEN_KEY in changes)) return;
    void (async () => {
      if (useOffscreen && !(await offscreenOpen())) return;
      await engineCall({ to: 'engine', type: 'settings', settings: await engineSettings() });
    })();
  });

  // Updates: by default the browser restarts the extension as soon as a new
  // version is downloaded, which would drop a running jam. Listening to
  // onUpdateAvailable postpones that; we reload once no jam is active.
  const jamPhase = (view: EngineView | undefined) => !!view && view.phase !== 'idle' && view.phase !== 'ended';
  let updatePending = false;

  async function applyUpdateWhenIdle(): Promise<void> {
    if (!updatePending) return;
    if (useOffscreen && !(await offscreenOpen())) return browser.runtime.reload();
    if (!jamPhase(await engineCall<EngineView>({ to: 'engine', type: 'getView' }))) browser.runtime.reload();
  }

  browser.runtime.onUpdateAvailable.addListener(() => {
    updatePending = true;
    void applyUpdateWhenIdle();
  });
  // The offscreen engine (Chrome/Edge) broadcasts every view change: react as soon as a jam ends.
  browser.runtime.onMessage.addListener((msg: unknown) => {
    const m = msg as AnyMessage;
    if (updatePending && m?.to === 'ui' && m.type === 'view' && !jamPhase(m.view)) void applyUpdateWhenIdle();
    return false;
  });
  setInterval(() => void applyUpdateWhenIdle(), 60_000);
});
