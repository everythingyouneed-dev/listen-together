# Chrome Web Store listing

Everything the Chrome Web Store asks for when you publish Listen Together:
copy each block into the field with the same name in the
[developer console](https://chrome.google.com/webstore/devconsole).
See [releasing.md](releasing.md) for the account and the automatic uploads.

## Package

Upload `ltextension-<version>-chrome.zip` from `npm run zip` (or from the GitHub Release).

## Store listing tab

**Description**

```
Listen to music together with friends, in sync, even when you use different services.

• Start a jam and share the link. Friends join with one click.
• Mixed jams: one person can listen on Spotify while another listens on YouTube Music. The extension finds the same song on each service.
• Play, pause, skip and seek stay in sync for everyone.
• A shared queue: everyone can add songs, also from Spotify's or YouTube Music's own menus.
• The host decides who may control the music.
• Works in the open.spotify.com and music.youtube.com tabs you already use. A free Spotify account works too.

Private by design: no account, no server, no tracking. Browsers connect directly to each other (peer-to-peer), and the secret key of a jam only exists in its link.
```

**Category:** Entertainment
**Language:** English

**Graphic assets**

- Store icon (128×128): `apps/extension/public/icon/128.png`
- Small promo tile (440×280): render `store/promo-small.svg`
  (`rsvg-convert store/promo-small.svg -o promo-small.png`)
- Screenshots (1280×800 or 640×400, at least 1): the jam panel in an
  open.spotify.com or music.youtube.com tab, with no personal data in view.

**Official URL / Homepage:** `https://github.com/everythingyouneed-dev/listen-together`
**Support URL:** `https://github.com/everythingyouneed-dev/listen-together/issues`

## Privacy tab

**Single purpose**

```
Listen to music in sync with friends on Spotify and YouTube Music: the extension keeps everyone's player on the same song and position and shares one queue.
```

**Permission justifications**

| Permission | Justification |
|---|---|
| `storage` | Saves the user's display name, settings and (optionally) their Spotify login on the device. |
| `identity` | Optional: lets the user log in to their own Spotify developer app (chrome.identity.launchWebAuthFlow) to control Spotify on other devices. |
| `offscreen` | Manifest V3 service workers cannot use WebRTC. An offscreen document holds the peer-to-peer connection of the jam while it runs. |
| Host permissions | `music.youtube.com` and `open.spotify.com`: read what is playing and control the player in the user's own tab, and show the jam panel there. `api.spotify.com`: search songs and control Spotify playback. `accounts.spotify.com`: the optional Spotify login. Content scripts on `klaasvm.github.io/listen-together` (the join page of versions before 0.1.5 hands the jam link to the extension; the new join page on `everythingyouneed.dev` uses `externally_connectable`) and `developer.spotify.com` (fills in the form when the user creates their Spotify app). |

**Remote code:** No, I am not using remote code. (All code ships in the package.)

**Data usage:** tick

- Personally identifiable information (the display name the user chooses, shown to the other members of their jam)
- Authentication information (the optional Spotify login token, kept on the device and only sent to Spotify)
- Website content (the song that plays and the queue, shared with the members of the jam)

and certify all three statements (not sold, not used for unrelated purposes, not used for creditworthiness).

**Privacy policy URL:** `https://everythingyouneed-dev.github.io/listen-together/privacy.html`
(source: [pages/privacy.html](../pages/privacy.html))

## Distribution tab

Public, all regions. Mark it as free of in-app purchases.

## After the first version

- Every later release goes through `.github/workflows/release.yml` once the
  `CHROME_*` secrets are set (see [releasing.md](releasing.md)).
- The store gives the extension a new, fixed ID. If you use the optional
  Spotify developer app, add the store version's redirect URI
  (`https://<extension-id>.chromiumapp.org/spotify`, shown in the extension's settings) to that app.
