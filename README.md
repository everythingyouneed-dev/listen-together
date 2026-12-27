# Listen Together

Jam with friends across **Spotify** and **YouTube Music**, in sync, peer-to-peer.
No account and no server: the jam lives in a short, encrypted link.

```
https://everythingyouneed.dev/tools/listen-together/join/#k7Qp2xVfL9mWz3RtYb8NcA
```

- Mixed jams: the host can play on Spotify while a guest listens along on YouTube Music.
- The host decides who may play/pause, skip, seek, add to the queue, and so on.
- Not sure what to play? Swipe on songs: you hear a part, and what you keep goes in the queue. In a jam everyone hears it. The app has a big button for it on the first screen. The suggestions are worked out on your own device (`packages/core/src/swipe.ts`), from a list of about 45,000 songs of MusicBrainz, ListenBrainz and Wikidata (CC0), made every month on the server of the website. Swiping is just for you: no jam and nothing over the network, until you ask friends along (then the song and the queue stay). With EYN Pass, what you keep is the same in the app and on the website. You can also swipe [on the website](https://everythingyouneed.dev/tools/listen-together/swipe/), without the extension.
- The [page on our website](https://everythingyouneed.dev/tools/listen-together/) is a control panel for the extension (Chrome and Edge).
- WebRTC peer-to-peer. Signaling runs over public Nostr relays and is end-to-end encrypted with the key in the link. When two networks allow no direct connection, the jam itself goes over those relays too, encrypted the same way.

## Install

- **Chrome / Edge:** [Chrome Web Store](https://chromewebstore.google.com/detail/listen-together/aaoockkaidbicgdceckfmpapdjpmaeik)
- **Firefox:** [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/listen-together/)
- **Windows, Linux, Android app:** [download page](https://everythingyouneed-dev.github.io/listen-together/download.html)
  (`.exe`, `.AppImage` / `.deb`, `.apk`; it picks the right one for you). The desktop apps update themselves; on Android the [EYN App Manager](https://everythingyouneed.dev/app/) does it. The app has YouTube Music built in, controls your own Spotify app, and keeps the jam going in the background. Link it with the extension (Settings) and your Spotify connection is shared between both. See [docs/apps.md](docs/apps.md).

See [PLAN.txt](PLAN.txt) for the roadmap and [docs/protocol.md](docs/protocol.md) for the protocol.

## Repo layout

```
packages/core      shared TypeScript: link/crypto, Nostr signaling, WebRTC, jam state, sync engine, matching
apps/extension     browser extension (Chrome, Edge, Firefox) built with WXT + Svelte
apps/app           the app UI, shared by desktop and Android (reuses the extension's code)
apps/desktop       Windows and Linux app (Electron)
apps/android       Android app (Capacitor)
pages/             GitHub Pages: privacy policy, downloads and the join page of versions before 0.1.5
docs/              protocol spec
```

## Development

```bash
npm install
npm test              # core unit tests
LIVE=1 npm test       # also the test against real Nostr relays
npm run check         # type checking
npm run dev           # extension dev mode (Chrome, auto-reload)
npm run dev:firefox
npm run build         # production builds -> apps/extension/.output/
npm run desktop       # build and start the desktop app
npm run android:apk   # Android APK (see docs/apps.md)
```

### Loading the extension by hand

- **Chrome / Edge**: open `chrome://extensions` (or `edge://extensions`), enable *Developer mode*, choose *Load unpacked*, and pick `apps/extension/.output/chrome-mv3` (or `edge-mv3`).
- **Firefox**: open `about:debugging#/runtime/this-firefox`, choose *Load Temporary Add-on*, and pick `apps/extension/.output/firefox-mv2/manifest.json`.

### Spotify setup (developers / testers)

1. Create an app on <https://developer.spotify.com/dashboard> and select **Web API**.
2. In the extension, open ⚙️ Settings and copy the **Redirect URI**. Add it to the Spotify app.
3. Paste the app's **Client ID** in Settings and click *Connect Spotify*.

You need Spotify Premium to control playback. While the Spotify app is in *Development Mode*, every user must be added in the dashboard.
The redirect URI depends on the extension ID. For an unpacked extension that ID stays the same as long as you load it from the same folder.

### YouTube Music

Keep a `music.youtube.com` tab open (a free or Premium account both work). YouTube Music has no official API, so the extension controls the player in that tab.

## License

[MIT](LICENSE)
