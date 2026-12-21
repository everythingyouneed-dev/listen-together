/**
 * Listen Together for Windows and Linux.
 *
 * One window: the app UI (apps/app, served from app://local) with YouTube
 * Music next to it: a WebContentsView with its own persistent session,
 * running the real site plus dist/player.js, just like the browser extension
 * runs in it. It keeps playing while hidden.
 *
 * Spotify plays in the user's own Spotify app. On Linux the app controls it
 * directly over MPRIS (mpris.ts); elsewhere through the Spotify Web API (in
 * the renderer, the extension's SpotifyAdapter).
 *
 * Closing the window keeps the app (and a running jam) alive in the tray.
 *
 * Updates: electron-updater checks the GitHub Releases (latest.yml /
 * latest-linux.yml), downloads a new version in the background and installs
 * it when the app restarts (the user's choice: "Restart to update", or the
 * next quit). Windows (NSIS) and Linux (AppImage, .deb) alike.
 *
 * The browser extension on the same computer can share its Spotify connection
 * with the app (and the other way round) over a small server on 127.0.0.1
 * that only answers browser extensions: see linkServer() below and the
 * extension's lib/app-link.ts.
 */
import { app, BrowserWindow, ipcMain, Menu, nativeImage, net, Notification, protocol, session, shell, Tray, WebContentsView } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { autoUpdater } from 'electron-updater';
import { SpotifyMpris } from './mpris';

type Kind = 'yt' | 'sp';
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SCHEME = 'listentogether';
/** Port of the loopback server (the extension link) and of the Spotify login redirect. */
const LINK_PORT = 43821;
/** Loopback redirect for the Spotify login: the auth window catches it before it loads. */
const REDIRECT = `http://127.0.0.1:${LINK_PORT}/spotify`;
/** Origins of browser extensions (Chrome/Edge, Firefox). Web pages can never send these. */
const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i;
const YT_HOME = 'https://music.youtube.com/';
const YT_PARTITION = 'persist:ytmusic';
/** The Spotify login window (Web API): its own session, so the login is remembered. */
const SPOTIFY_LOGIN_PARTITION = 'persist:spotify-login';
const ROOT = path.join(__dirname, '..');
const APP_DIR = path.join(ROOT, 'app');
/** Sites that may load inside a player (logins included); anything else opens in the browser. */
const PLAYER_HOSTS = [/(^|\.)youtube\.com$/, /(^|\.)google\.[a-z.]+$/, /(^|\.)gstatic\.com$/];

// Development: a separate profile (LT_USER_DATA=/some/dir npm start).
if (process.env.LT_USER_DATA) app.setPath('userData', process.env.LT_USER_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// One instance: a second start (e.g. a listentogether:// link) hands over to the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

/** A desktop Chrome user agent: sites (and Google's login) treat Electron's own one as unsupported. */
function chromeUserAgent(): string {
  const major = process.versions.chrome.split('.')[0];
  const os =
    process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
app.userAgentFallback = chromeUserAgent();

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let jamActive = false;
let pendingLink: string | null = findLink(process.argv);
/** The embedded players: only YouTube Music ('yt'). */
const players = new Map<Kind, WebContentsView>();
const mpris = process.platform === 'linux' ? new SpotifyMpris((ev) => send('player:event', 'sp', ev)) : null;
let layout: { kind: Kind | null; rect: Rect | null } = { kind: null, rect: null };

function findLink(argv: string[]): string | null {
  return argv.find((a) => a.startsWith(`${SCHEME}:`)) ?? null;
}

const isHttp = (url: string) => /^https?:\/\//i.test(url);
function hostAllowed(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return PLAYER_HOSTS.some((re) => re.test(host));
  } catch {
    return false;
  }
}

function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function handleLink(url: string) {
  showWindow();
  send('deep-link', url);
}

// ---------------------------------------------------------------- players

function applyLayout() {
  if (!win) return;
  for (const [kind, view] of players) {
    const show = kind === layout.kind && !!layout.rect;
    if (show) {
      const r = layout.rect!;
      view.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
    }
    view.setVisible(show);
  }
}

async function createPlayer(kind: Kind): Promise<WebContentsView> {
  const existing = players.get(kind);
  if (existing) return existing;

  const view = new WebContentsView({
    webPreferences: {
      partition: YT_PARTITION,
      preload: path.join(__dirname, 'player-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  view.setBackgroundColor('#0e0f13');
  const wc = view.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (hostAllowed(url)) void wc.loadURL(url);
    else if (isHttp(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (!hostAllowed(url)) {
      e.preventDefault();
      if (isHttp(url)) void shell.openExternal(url);
    }
  });
  wc.on('did-finish-load', () => send('player:event', kind, { type: 'loaded', url: wc.getURL() }));
  wc.on('render-process-gone', () => wc.reload());

  players.set(kind, view);
  view.setVisible(false);
  win?.contentView.addChildView(view);
  applyLayout();
  send('player:event', kind, { type: 'opened' });
  return view;
}

function kindOf(sender: Electron.WebContents): Kind | null {
  for (const [kind, view] of players) if (view.webContents === sender) return kind;
  return null;
}

// ---------------------------------------------------------------- spotify

/** Starts the Spotify app, or brings it to the front. */
async function openSpotify(trackId?: string) {
  if (await mpris?.raise()) return;
  const uri = trackId && /^[A-Za-z0-9]{22}$/.test(trackId) ? `spotify:track:${trackId}` : 'spotify:';
  try {
    await shell.openExternal(uri);
  } catch {
    // No handler for spotify: links. On Linux try the command, else show where to get Spotify.
    if (process.platform === 'linux') {
      const { spawn } = await import('node:child_process');
      const child = spawn('spotify', [uri], { detached: true, stdio: 'ignore' });
      child.on('error', () => void shell.openExternal('https://www.spotify.com/download/'));
      child.unref();
    } else void shell.openExternal('https://www.spotify.com/download/');
  }
}

/** OAuth (Spotify Web API) in a small window with its own persistent session. */
function authFlow(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const auth = new BrowserWindow({
      parent: win ?? undefined,
      width: 520,
      height: 760,
      title: 'Spotify',
      autoHideMenuBar: true,
      backgroundColor: '#121212',
      webPreferences: { partition: SPOTIFY_LOGIN_PARTITION, sandbox: true, contextIsolation: true },
    });
    let done = false;
    const finish = (result: string | null) => {
      if (done) return;
      done = true;
      resolve(result);
      if (!auth.isDestroyed()) auth.close();
    };
    const check = (e: { preventDefault(): void }, target: string) => {
      if (!target.startsWith(REDIRECT)) return;
      e.preventDefault();
      finish(target);
    };
    auth.webContents.on('will-redirect', check);
    auth.webContents.on('will-navigate', check);
    auth.webContents.on('did-fail-load', (_e, _code, _desc, failedUrl) => {
      if (failedUrl.startsWith(REDIRECT)) finish(failedUrl);
    });
    // Should it get through after all (the link server answers there): still take it.
    auth.webContents.on('did-navigate', (_e, target) => {
      if (target.startsWith(REDIRECT)) finish(target);
    });
    auth.webContents.setWindowOpenHandler(({ url: u }) => {
      if (isHttp(u)) void auth.webContents.loadURL(u);
      return { action: 'deny' };
    });
    auth.on('closed', () => finish(null));
    void auth.loadURL(url);
  });
}

// ---------------------------------------------------------------- updates

/** The version that is downloaded and installs on the next start. */
let updateReady: string | null = null;
const UPDATE_EVERY_MS = 4 * 60 * 60 * 1000;

function setupUpdates() {
  // Only installed builds update themselves (not `npm start`). LT_UPDATE_URL points a build at a test server.
  const testFeed = process.env.LT_UPDATE_URL;
  if (!app.isPackaged && !testFeed) return;
  if (testFeed) {
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({ provider: 'generic', url: testFeed });
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = info.version;
    send('update', { version: info.version, state: 'ready' });
    updateTrayMenu();
    if (!win?.isVisible() && Notification.isSupported()) {
      const note = new Notification({ title: 'Listen Together', body: `Version ${info.version} is ready. Click to restart and update.` });
      note.on('click', installUpdate);
      note.show();
    }
  });
  autoUpdater.on('error', (e) => console.warn(`Update check failed: ${e.message}`));
  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 10_000);
  setInterval(check, UPDATE_EVERY_MS);
}

/** Quits, installs the downloaded version and starts it again. */
function installUpdate() {
  if (!updateReady) return;
  quitting = true;
  autoUpdater.quitAndInstall(true, true);
}

// ---------------------------------------------------------------- extension link

let shareSeq = 0;
const shareWaits = new Map<number, (value: unknown) => void>();

/** Asks the app page for its Spotify connection ('get') or hands it the extension's ('put'). Undefined: no answer. */
function askPage(op: 'get' | 'put', body?: unknown): Promise<unknown> {
  if (!win || win.isDestroyed()) return Promise.resolve(undefined);
  const id = ++shareSeq;
  return new Promise((resolve) => {
    shareWaits.set(id, resolve);
    send('share:request', id, op, body);
    setTimeout(() => {
      if (shareWaits.delete(id)) resolve(undefined);
    }, 3000);
  });
}

/**
 * GET/POST http://127.0.0.1:43821/lt/spotify: the extension's side of the
 * Spotify sharing. Only for browser extensions: requests must come from an
 * extension origin (or none, as an extension with host permission may send)
 * and carry X-Listen-Together, which a web page cannot add without a CORS
 * preflight that this server refuses.
 */
function linkServer() {
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const fromExtension = !origin || EXTENSION_ORIGIN.test(origin);
    const cors: Record<string, string> = origin && fromExtension ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
    const url = req.url ?? '';
    const end = (status: number, body?: unknown) => {
      res.writeHead(status, body === undefined ? cors : { ...cors, 'Content-Type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };

    if (url.startsWith('/spotify')) return end(204); // the login redirect, should a window ever load it
    if (!url.startsWith('/lt/spotify') || req.headers.host !== `127.0.0.1:${LINK_PORT}` || !fromExtension) return end(404);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'Content-Type, X-Listen-Together',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }
    if (req.headers['x-listen-together'] !== '1') return end(403);

    if (req.method === 'GET') {
      void askPage('get').then((share) => (share === undefined ? end(503) : end(200, share)));
      return;
    }
    if (req.method !== 'POST') return end(405);
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
      if (raw.length > 64 * 1024) req.destroy();
    });
    req.on('end', () => {
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return end(400);
      }
      void askPage('put', body).then((applied) => (applied === undefined ? end(503) : end(200, { applied: applied === true })));
    });
  });
  // Port taken (another program): no extension link, the rest of the app works as before.
  server.on('error', (e) => console.warn(`Extension link unavailable: ${e.message}`));
  server.listen(LINK_PORT, '127.0.0.1');
}

// ---------------------------------------------------------------- IPC

function setupIpc() {
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : process.platform === 'linux' ? 'linux' : 'other';
  ipcMain.handle('info', () => ({ version: app.getVersion(), redirectUri: REDIRECT, os }));

  ipcMain.handle('ready', async () => {
    // The UI (re)started: tell it about running players. (Which players to reopen at startup is up to the app.)
    for (const kind of players.keys()) send('player:event', kind, { type: 'opened' });
    if (mpris?.connected) send('player:event', 'sp', { type: 'opened' });
    if (pendingLink) {
      send('deep-link', pendingLink);
      pendingLink = null;
    }
    if (updateReady) send('update', { version: updateReady, state: 'ready' });
  });
  ipcMain.on('update:install', installUpdate);

  ipcMain.handle('player:open', async (_e, kind: Kind, url?: string) => {
    if (kind !== 'yt') return openSpotify();
    const isNew = !players.has(kind);
    const view = await createPlayer(kind);
    const target = url && hostAllowed(url) ? url : isNew ? YT_HOME : null;
    if (target) void view.webContents.loadURL(target);
  });

  ipcMain.on('player:send', (_e, kind: Kind, msg: unknown) => {
    if (kind === 'sp') void mpris?.handle(msg as Parameters<SpotifyMpris['handle']>[0]);
    else players.get(kind)?.webContents.send('to-page', msg);
  });
  ipcMain.on('spotify:open', (_e, trackId?: string) => void openSpotify(trackId));

  ipcMain.on('player:layout', (_e, kind: Kind | null, rect: Rect | null) => {
    layout = { kind, rect };
    applyLayout();
  });

  ipcMain.handle('player:back', (_e, kind: Kind) => {
    const history = players.get(kind)?.webContents.navigationHistory;
    if (!history?.canGoBack()) return false;
    history.goBack();
    return true;
  });

  // From player-preload: the page bridge's messages, and the script it runs in the page.
  ipcMain.on('player:msg', (e, data: unknown) => {
    const kind = kindOf(e.sender);
    if (kind) send('player:event', kind, { type: 'message', data });
  });
  const playerScript = readFileSync(path.join(APP_DIR, 'player.js'), 'utf8');
  ipcMain.on('player:script', (e) => {
    e.returnValue = kindOf(e.sender) ? playerScript : '';
  });

  ipcMain.on('open-external', (_e, url: string) => {
    if (isHttp(url)) void shell.openExternal(url);
  });
  ipcMain.handle('auth', (_e, url: string) => (url.startsWith('https://accounts.spotify.com/') ? authFlow(url) : null));
  ipcMain.on('jam-active', (_e, active: boolean, text: string) => {
    jamActive = active;
    tray?.setToolTip(active && text ? `Listen Together · ${text}` : 'Listen Together');
  });
  ipcMain.on('minimize', () => win?.hide());
  ipcMain.on('share:reply', (e, id: number, value: unknown) => {
    if (e.sender !== win?.webContents) return;
    shareWaits.get(id)?.(value);
    shareWaits.delete(id);
  });
}

// ---------------------------------------------------------------- window & tray

function trayIcon() {
  const img = nativeImage.createFromPath(path.join(ROOT, 'build', 'tray.png'));
  const hi = path.join(ROOT, 'build', 'tray@2x.png');
  if (existsSync(hi)) img.addRepresentation({ scaleFactor: 2, buffer: readFileSync(hi) });
  return img;
}

function updateTrayMenu() {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Listen Together', click: showWindow },
      ...(updateReady ? [{ label: `Restart to update (${updateReady})`, click: installUpdate }] : []),
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('Listen Together');
  updateTrayMenu();
  tray.on('click', showWindow);
}

let toldAboutTray = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 560,
    title: 'Listen Together',
    backgroundColor: '#0e0f13',
    autoHideMenuBar: true,
    icon: path.join(ROOT, 'build', 'tray@2x.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      // The jam engine (WebRTC, timers) runs in this page: keep it going while the window is hidden.
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttp(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('app://')) return;
    e.preventDefault();
    if (isHttp(url)) void shell.openExternal(url);
  });
  // Players created earlier (the window was closed and opened again) go into the new window.
  for (const view of players.values()) win.contentView.addChildView(view);

  win.on('close', (e) => {
    if (quitting) return;
    // Keep running in the tray, so a jam goes on.
    e.preventDefault();
    win?.hide();
    if (!toldAboutTray && Notification.isSupported()) {
      toldAboutTray = true;
      new Notification({
        title: 'Listen Together',
        body: jamActive ? 'The jam keeps playing. Find Listen Together in the tray.' : 'Listen Together is still running in the tray.',
      }).show();
    }
  });
  void win.loadURL('app://local/index.html');
}

app.on('second-instance', (_e, argv) => {
  const link = findLink(argv);
  if (link) handleLink(link);
  else showWindow();
});
app.on('open-url', (e, url) => {
  e.preventDefault();
  if (win) handleLink(url);
  else pendingLink = url;
});
app.on('before-quit', () => {
  quitting = true;
});
app.on('window-all-closed', () => {
  // Stay in the tray.
});

void app.whenReady().then(() => {
  if (process.defaultApp) app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1] ?? '.')]);
  else app.setAsDefaultProtocolClient(SCHEME);

  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(APP_DIR, decodeURIComponent(pathname)));
    if (!file.startsWith(APP_DIR + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  session.fromPartition(YT_PARTITION).setUserAgent(chromeUserAgent());
  void mpris?.start();

  Menu.setApplicationMenu(null);
  setupIpc();
  linkServer();
  createTray();
  createWindow();
  setupUpdates();
});
