# Listen Together protocol (v1)

Every client (extension, and later the Flutter app) must implement this to join the same jams.
The reference implementation is in [packages/core](../packages/core/src).

## 1. Link and keys

```
https://everythingyouneed.dev/tools/listen-together/join/#<secret>
```

Versions before 0.1.5 make links to `https://klaasvm.github.io/listen-together/#<secret>`. Only the part after the `#` counts, so both work everywhere.

- `secret`: 16 random bytes, base64url without padding (22 characters). It lives in the URL fragment, so browsers never send it to a server.
- The keys come from HKDF-SHA256 with input key = `secret` bytes and salt = UTF-8 `listen-together/v1`:
  - `topic` = `"lt1-" + hex(HKDF(info="topic", 16 bytes))`: the public room id
  - `key` = `HKDF(info="key", 32 bytes)`: the AES-GCM-256 key
- From 0.8.1 the secret also says who the host is. The host makes a Nostr key pair and a `proof` (16 random bytes, base64url), and
  `secret` = the first 16 bytes of `SHA-256("listen-together/host|" + pubkey as hex + "|" + proof)`. The link looks the same.

## 2. Signaling over Nostr

- Relays (default): `relay.damus.io`, `nos.lol`, `relay.primal.net`, `relay.nostr.band`, `nostr.mom`, `relay.snort.social`. Connect to all of them and drop duplicates by event id.
- Each client generates a throwaway Nostr keypair for each session. The host uses the one that belongs to the link.
- Subscribe: `["REQ", <sub>, {"kinds":[25050], "#t":[topic], "since": now-900}]`. The same request again every 45 s: a relay that does not answer within 10 s gets a new socket
- Publish: a signed event of kind `25050` (ephemeral) with tags `[["t", topic]]`. The content is `base64url(iv[12] || AES-GCM(key, iv, JSON(message)))`.
- Ignore a message when it fails to decrypt, when it comes from yourself, when `ts` is more than 15 minutes off (clocks of devices differ), or when it has a `to` that is not your peer id.
- **Who sent it.** Everybody in the jam has the room key and sees the ids of the others, so neither proves anything. From 0.8.1
  every client checks the signature of the event (NIP-01), and:
  - the host keeps which key used an id first, and ignores that id from any other key;
  - a guest only accepts an `offer` or `link` of which the `proof` fits the secret and the key that signed it, and from then on only
    that key. A `proof` that does not fit is ignored. Hosts before 0.8.1 send none: a guest takes such an offer only when it has
    been looking for more than 4 s, and then keeps to that key.

Messages:

| type     | fields                           | sent by                                    |
|----------|----------------------------------|--------------------------------------------|
| `hello`  | `from, relay?, ts`               | guest, every 3 s until it is connected     |
| `offer`  | `from, to, sid, sdp, proof?, ts` | host, in reply to `hello`                  |
| `answer` | `from, to, sid, sdp, ts`         | guest, in reply to `offer`                 |
| `link`   | `from, to, sid, proof?, ts`      | host, in reply to a `hello` with `relay`   |
| `data`   | `from, to, sid, n, part, parts, body, ts` | both, see "Without a direct connection" |

ICE is non-trickle: wait until candidate gathering completes, or 250 ms after the first `srflx` candidate (at most 3 s), then send the full SDP. The host sends the same offer again when a `hello` still comes 2.5 s later and there was no answer; the guest then sends the same answer again.
STUN: `stun.l.google.com:19302`, `stun.cloudflare.com:3478`. No TURN.

### Without a direct connection

From 0.8.0. A guest that got an offer but has no open channel 4.5 s later adds `relay: true` to its `hello`. The host answers with `link` and a `sid`, and from then on both send what otherwise goes over the data channel as `data`, over two relays: `body` is a piece (at most 16 000 characters) of a JSON array of messages, `n` counts the arrays, `part` and `parts` the pieces. Arrays are handled in order; one that is missing 1.5 s after a later one is skipped. The guest keeps its relays open. The state is repeated every 15 s and pings go every 9 s, after a few quick ones. An older host ignores `relay`.

## 3. Data channel

- One ordered data channel, labelled `jam`. Every message is one JSON object.
- Topology is a star: the host is connected to every guest.
- The message types (`WireMessage` in [types.ts](../packages/core/src/types.ts)) are:

| t         | direction    | meaning                                                                  |
|-----------|--------------|--------------------------------------------------------------------------|
| `hello`   | guest→host   | `name, platform, version`: the first message after the channel opens     |
| `welcome` | host→guest   | `youId, state`                                                           |
| `state`   | host→all     | the full `JamState`. Sent on every change and every 5 s as a heartbeat   |
| `ping`    | guest→host   | `id, t0` (guest clock)                                                   |
| `pong`    | host→guest   | `id, t0, t1` (host clock)                                                |
| `action`  | guest→host   | an `Action`. The host checks permissions before applying it              |
| `profile` | guest→host   | the guest changed `name` or `platform`                                   |
| `link`    | host→guest   | `secret`: the jam has a new link (see below). Empty: only the host has it |
| `error`   | host→guest   | `message` (for example `not-allowed`)                                    |
| `bye`     | both         | `reason`: `kicked`, `ended` or `left`                                    |

Everything from another member is made again field by field before it is used (`clean.ts`): known fields only, texts cut off, numbers
that are numbers, song ids of `[A-Za-z0-9_-]`, and covers only from the servers of YouTube and Spotify over https. A message of more
than 1 000 000 characters is dropped.

### After a kick

Who was removed still knows the link. So from 0.8.1 the host makes a new one (another secret, topic and key). The old room stays for the
members that are in the jam at that moment, by id and key, and answers nobody else. It closes when none of them has been in the jam for
135 s. The host tells the others the new secret with `link`, but not over the relays: there the one who was removed can still read along
with the old key, so those members get an empty one.

## 4. Synchronisation

- `playback = { track, playing, positionMs, updatedAt }`. Here `updatedAt` is on the **host clock**.
- Expected position: `positionMs + (hostNow - updatedAt)` while playing.
- Clock offset (NTP style): `offset = t1 - (t0 + rtt/2)`. Use the median offset of the samples with the lowest RTT. A sample that differs more from it than both round trips can explain means that a clock jumped: start over. Clients use a clock that does not jump with corrections of the device.
- **The host's player is the reference.** From 0.8.0 the host moves `playback` to what its player really does as soon as two reports agree that it is more than 25 ms off (small steps only when four agree).
- A guest measures how far its player is off from its last reports. Up to 350 ms it plays at most 5% faster or slower until it is right (YouTube Music). Further away, or with a player that has one speed, it jumps, and learns from where it ends up how long that player needs. After three jumps for a song it waits at least 20 s for the next one.
- What a player still plays right after the jam moved to another song is not something the user picked.
- Nothing heard from the host for 9.5 s (25 s over the relays): the guest closes the link and looks for the host again. The host drops a silent guest after 40 s. When the device says that its network changed, both make new relay sockets at once.
- `soundDelay` (a setting, not sent): how much later the sound comes out on this device than its player says.
- When the user changes their own player (and the change was not caused by the client in the last 3.5 s), the client turns it into an action if the user has permission. Otherwise the client snaps the player back.
- **Read-only host** (`state.hostReadOnly = true`, for example Spotify without Premium): the host's player can be watched but not controlled. The host copies whatever its player does into the state (track, play/pause, position). Permissions are locked to "host only", `setPermissions` is refused, and the host does not advance the queue itself. Clients must not offer controls that change the music.

## 5. Tracks and cross-platform matching

- A `Track` carries `ids: { spotify?, ytmusic? }` and a stable `key`.
- A client whose platform id is missing searches for the track and sends `action: resolve {trackKey, platform, id|null}`. `null` adds the platform to `notFound`. A match never replaces an id that is there. From 0.8.1 the host takes it only from itself, from a member that may `skip`, and from the resolver of that platform. Whoever else finds one keeps it for its own player.
- **One resolver per platform.** The host does the lookups if it is on that platform. Otherwise the member on it with the earliest `joinedAt` does them (ties go to the lowest id). The resolver matches the current track and the whole queue ahead of time, one lookup at a time, about 1 s apart. Other members on that platform step in only when the current or next track is still unmatched after 5 s. A failed lookup is retried after 5 s, 10 s, 20 s and so on, at most 60 s apart.
- Matching: first ISRC (Spotify only). After that, a score from normalised title, artist and duration (±3 s). The threshold is 0.7 (see [match.ts](../packages/core/src/match.ts)).
