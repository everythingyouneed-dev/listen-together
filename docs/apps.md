# The apps (Windows, Linux, Android)

Next to the browser extension there is an app for Windows, Linux and Android.
It does the same as the extension: start or join a jam, play it on YouTube
Music or Spotify, and keep going in the background. YouTube Music plays
inside the app; Spotify plays in the user's own Spotify app, which the app
controls.

## How it works

The extension controls music.youtube.com from inside a browser tab. The apps
do the same, with the site in an embedded browser view instead of a tab:

```
apps/app        the app UI and logic, shared by desktop and Android (Vite + Svelte)
apps/desktop    Windows and Linux: Electron
apps/android    Android: Capacitor, plus a small native plugin (Java)
```

`apps/app` reuses the extension's code unchanged: the UI (`lib/ui`), the
engine host, the background logic (`entrypoints/background.ts`), the Spotify
Web API adapter and the YouTube Music page bridge (`lib/ytmusic-page.ts`). It replaces
`wxt/browser` with a small shim (`apps/app/src/shim/browser.ts`):

| extension API         | in the app                                            |
| --------------------- | ----------------------------------------------------- |
| `runtime` messages    | an in-page message bus (everything runs in one page)  |
| `storage.local`       | `localStorage`                                         |
| `identity` (login)    | a login window (desktop) or Custom Tab (Android)      |
| `tabs`                | tab 1 = the embedded YouTube Music, tab 2 = the Spotify app (desktop Linux, over MPRIS) |

`apps/app/src/players.ts` does what the extension's content scripts do:
relay between the engine and the bridge in the player page.
`dist/player.js` is the code that runs inside the YouTube Music site (the
bridge), injected at document start.

A change to the extension's shared code therefore also changes the apps.
Run `npm run check` (it type-checks the apps against the extension code too).

### Desktop (Electron)

- One window: the jam on the left, YouTube Music on the right (narrow windows
  show one at a time). YouTube Music is a `WebContentsView` with its own
  persistent session, so the login sticks.
- Plain Electron: nothing embedded needs DRM (Widevine).
- Closing the window keeps the app running in the tray (a jam goes on).
  Quit from the tray menu.
- `listentogether://` links open the app (registered by the installer).
- The player only loads YouTube and Google (`src/hosts.ts`: all country domains
  of Google by name, and https only). There is no address bar, so anything else
  opens in the browser. Android has the same list in `LtNativePlugin.java`; a
  test compares them.
- Sites get a regular Chrome user agent, otherwise Google's login refuses.

### Android (Capacitor)

- The app's own WebView runs the UI and the jam engine. YouTube Music is an
  extra WebView laid over the app (tabs at the bottom: Jam, YouTube Music,
  Spotify).
- It loads the **desktop** site, with a desktop Chrome user agent and
  matching client hints. That is the site the bridge is written for, it keeps
  playing in the background, and Google's sign-in accepts it.
- While a jam runs or YouTube Music plays, a foreground service keeps the app
  alive, with a wake lock and a Wi-Fi lock. Its notification is the player of
  Android (`NowPlaying`). In a jam its buttons ask the jam, without a jam they go
  straight to YouTube Music (`apps/app/src/alone.ts`). The WebViews never tell their pages
  they are hidden, so timers and playback keep running with the screen off.
- **Your own YouTube Music app** (from 0.7.0, off until someone turns it on in Settings): the jam plays in an app that is
  already on the phone. `MusicApps.java` sees and presses its media session, like a watch does. Android ties that to
  notification access (`MusicAccess`, which asks for no notifications at all). Nothing in the other app is changed. A list
  shows every app that opens music.youtube.com links. `apps/app/src/phone.ts` makes it look like the page to the jam:
  it looks up which song a title is (in the page, which stays silent), and starts a song in the first way that works:
  `playFromUri`, `playFromSearch`, opening the link, or a notification to tap on. Which ones work differs per app.
  Swiping keeps using the player in this app.
- Back button: goes back in the player, then to the jam, then sends the app to
  the background (it does not close it).
- `listentogether://join#…` links and https links to the join page open the
  app. The https links are verified App Links: Android checks
  `https://everythingyouneed.dev/.well-known/assetlinks.json` (in the
  everythingyouneed repo), which holds the app id and the certificate of the
  release key. Elsewhere the join page's "open in the app" button does it.
- Up to 0.1.4 the app id was `io.github.klaasvm.listentogether`. Android sees
  `dev.everythingyouneed.listentogether` as another app: remove the old one.

### Spotify

Spotify is not embedded: the jam plays in the user's own Spotify app, and the
Spotify tab only has an "Open Spotify" button and the Spotify settings.

- **Linux:** the app controls the Spotify desktop app directly over MPRIS
  (D-Bus, `apps/desktop/src/mpris.ts`): open a track, play, pause, seek, and
  read what it plays. Any account works, free too. It poses as the extension's
  Spotify page bridge (tab 2), so the engine needs no changes. Spotify's MPRIS
  has no search: searching needs the Web API connection below.
- **Windows and Android:** through the Spotify Web API, like the extension's
  "Spotify app" mode. That needs Spotify Premium and a connection in Settings
  (a developer app's Client ID). Without Premium the user can still listen
  along on YouTube Music.

The redirect URI to add to the Spotify developer app differs per platform and
is shown in Settings:

- desktop: `http://127.0.0.1:43821/spotify` (the login window catches it before it loads)
- Android: `listentogether://spotify`

The extension's dashboard helper (developer.spotify.com) adds these two next
to the extension's own redirect URI when it creates the Spotify app, and
offers to add them to an existing one. One Spotify app then works everywhere.

#### Shared with the extension (desktop)

The extension and the desktop app on the same computer share the Spotify
connection (Client ID and login), in both directions: log in on one side and
the other is logged in too, log out and both are.

- The desktop app runs a small server on `127.0.0.1:43821`
  (`apps/desktop/src/link-server.ts`). `GET /lt/spotify` returns
  the app's connection, `POST /lt/spotify` hands it the extension's.
- Every program and every extension on the computer can reach that address, so
  from 0.8.1 it only answers an extension the user linked. "Link with the app"
  in the extension's Settings asks for the optional permission for
  `http://127.0.0.1/*`, makes a random key and sends it with a code of four
  digits (`POST /lt/pair`). The app shows a window with the same code. After
  "Link" it keeps a hash of the key (`linked-extensions.json` in its user data),
  and the extension sends the key as `X-Listen-Together`. After a no it does not
  ask again for 30 seconds. "Unlink the browser extension" in the tray menu
  forgets all of them. Who linked before 0.8.1 has to do it once more.
- Web pages get nothing: the `Origin` must be a `chrome-extension://` or
  `moz-extension://` origin (or absent), a page can only add the header after a
  CORS preflight, which the server refuses, and the `Host` must be
  `127.0.0.1:43821` (no DNS rebinding).
  The extension then pulls and pushes (`apps/extension/lib/app-link.ts`): at
  startup, when its own connection changes, when Settings opens, before it
  refreshes a token, and every minute while its background runs.
- The side that changed last on purpose wins (`spotifySyncAt`: login, logout,
  a new Client ID, a token refresh). A refresh that fails does not count, so
  a stale token on one side never logs the other side out.
- Android has no browser extension: nothing is shared there.

### Links that ask to join

Anybody can put a jam link behind a web page that opens it by itself. So a link never joins without a question: the engine host
keeps it (`ask`), and the UI shows "Join this jam?" (`lib/ui/Ask.svelte`). In the app that is the jam screen. The extension opens a
small window for it. A link that is pasted in the app or extension joins right away.

## Develop

```bash
npm install
npm run desktop            # build and start the desktop app
npm run dev:app            # the app UI in a browser (no players), for UI work
npm run android            # build the web part and copy it into the Android project
npm run android:apk        # release APK (signed with the debug key without a key, see below)
npm run open -w @lt/android  # open the project in Android Studio
```

Debugging: in the app's DevTools (desktop: start Electron with
`--remote-debugging-port=9222`; Android: `chrome://inspect`), run
`localStorage['lt-debug'] = '1'` and reload. `window.__lt.toEngine(...)` and
`window.__lt.toBg(...)` then talk to the engine like the UI does.

Desktop with a separate profile: `LT_USER_DATA=/tmp/lt npm run desktop`.

## Build and release

`npm run release` raises the version of the extension and the apps together
(they share one version). The Release workflow then also builds:

- Windows: `Listen-Together-<version>-win-x64.exe` (NSIS installer)
- Linux: `.AppImage` and `.deb`
- Android: `Listen-Together-<version>-android.apk`

and adds them to the GitHub Release.

### Downloads and updates

- Users download from https://everythingyouneed-dev.github.io/listen-together/download.html
  (`pages/download.html`): it recognizes the system, asks the GitHub API for
  the latest release and links its file directly, with short install steps.
  Without the API (offline, rate limit) the buttons lead to the release page.
- **Desktop:** electron-updater (`setupUpdates()` in `apps/desktop/src/main.ts`)
  reads `latest.yml` (Windows) / `latest-linux.yml` (Linux) of the latest
  GitHub Release, every 4 hours. It downloads a new version in the background
  (only the changed blocks, through the `.blockmap` files), then the app shows
  "Version x is ready · Restart" (also in the tray menu). Quitting installs it
  too. The Release workflow uploads those `.yml` and `.blockmap` files: never
  remove them from a release. Test against a local server:
  `LT_UPDATE_URL=http://127.0.0.1:8765/ ./Listen-Together-….AppImage`, with a
  newer build's `latest-linux.yml` and AppImage served there.
- **Android:** the app does not install anything itself. It reads the catalog of
  the [EYN App Manager](https://github.com/everythingyouneed-dev/eyn-app-manager) (at start, on
  resume, every 6 hours), tells that there is a newer version, and "Update" opens
  the App Manager (`LtNativePlugin.openManager`). A release here reaches Android
  users only after it is published there. A version can be marked as required:
  then the app stays shut for older versions, but never in the middle of a jam.

### Google sign-in on Android

Google refuses to sign in in a WebView that poses as desktop Chrome ("This
browser or app may not be secure"). So the player WebView is desktop Chrome
on YouTube Music, but its own self (Android WebView user agent and client
hints) on `accounts.google.*` (`setIdentity` in `LtNativePlugin.java`).

### Android signing key (once)

Android only installs updates signed with the same key. The release key
exists (made on 2026-12-21, kept outside the repo by the maintainer, with a
backup) and is in the repo's secrets. A new key could not update installed apps.

How it was made (openssl, a PKCS12 keystore; `keytool -genkeypair` works too):

```bash
openssl req -x509 -newkey rsa:4096 -sha256 -days 10000 -nodes -subj "/CN=Listen Together" -keyout key.pem -out cert.pem
openssl pkcs12 -export -inkey key.pem -in cert.pem -name listen-together -out release.jks
base64 -w0 release.jks   # the value for ANDROID_KEYSTORE_BASE64
```

Secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Without them the workflow signs
with a throwaway debug key (fine for testing, but such an APK cannot be
updated by a properly signed one later).

Locally, put the same four values (with `ANDROID_KEYSTORE_FILE` as a path
instead of the base64) in `apps/android/android/keystore.properties`. That
file is ignored by git.

### Windows notes

- The installer is not code-signed, so SmartScreen warns on first start
  ("More info" → "Run anyway"). A code-signing certificate fixes that.

## Known limits

- YouTube Music has no official API: like the extension, the apps depend on
  the site's internals.
- Spotify on Windows and Android needs Premium (the Web API only controls
  Premium accounts). On Linux a free account works through MPRIS.
- Playing in your own YouTube Music app: Android only opens it from the background with "display over other apps".
  With a free account that app also stops when it is not on the screen.
- Google may still refuse sign-in in an embedded browser at some point. The
  apps present themselves as desktop Chrome to avoid that.
- On Android the desktop YouTube Music site is laid out for a phone-width
  screen; it works, but it is not Google's mobile design.
