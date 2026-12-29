<script lang="ts">
  import { onMount } from 'svelte';
  import QRCode from 'qrcode';
  import {
    PERMISSION_KEYS,
    PERMISSION_PRESETS,
    can as canDo,
    positionAt,
    type Action,
    type Allowed,
    type EngineView,
    type Member,
    type PermissionKey,
    type Track,
  } from '@lt/core';
  import type { SearchResult, Settings } from '@/lib/messages';
  import { toBg, toEngine } from '@/lib/rpc';
  import { saveSettings } from '@/lib/settings';
  import { errorText, t } from '@/lib/i18n';
  import Swipe from './Swipe.svelte';

  let { view, settings, onSettings, swipe = false }: { view: EngineView; settings: Settings; onSettings: () => void; /** Opened to swipe: that comes first. */ swipe?: boolean } = $props();

  let now = $state(Date.now());
  let copied = $state(false);
  let showQr = $state(false);
  let qrSvg = $state('');
  let query = $state('');
  let results = $state<Track[]>([]);
  let searching = $state(false);
  let searchError = $state('');
  let dismissedError = $state<string | undefined>(undefined);
  let showPerms = $state(false);
  // svelte-ignore state_referenced_locally
  let swiping = $state(swipe);

  /** Swiping opens YouTube Music by itself. Only when that takes long, the user has to do something. */
  let slow = $state(false);

  const s = $derived(view.state);
  const me = $derived(s?.members.find((m) => m.id === view.myId));
  const isHost = $derived(view.role === 'host');
  // Host without Premium: their own Spotify app is the only remote, so nobody can change the music from here.
  const can = (k: PermissionKey) => !!s && (!s.hostReadOnly || k === 'manageMembers') && canDo(s, view.myId, k);
  const p = $derived(s?.playback);
  const pos = $derived(p ? positionAt(p, now + view.clockOffset) : 0);
  const memberName = (id: string) => (id === view.myId ? t('you') : s?.members.find((m) => m.id === id)?.name ?? '?');

  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 500);
    return () => clearInterval(timer);
  });

  $effect(() => {
    if (showQr && view.link) {
      void QRCode.toString(view.link, { type: 'svg', margin: 1, width: 180 }).then((svg) => (qrSvg = svg));
    }
  });

  const dispatch = (action: Action) => toEngine({ type: 'dispatch', action });

  function fmt(ms: number) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }

  async function copy() {
    if (!view.link) return;
    await navigator.clipboard.writeText(view.link);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  async function search(e: Event) {
    e.preventDefault();
    if (!query.trim()) return;
    searching = true;
    searchError = '';
    const res = await toEngine<SearchResult>({ type: 'search', query: query.trim() });
    searching = false;
    if (!res) searchError = errorText('engine');
    else if (!res.ok) searchError = errorText(res.error);
    else results = res.tracks;
  }

  function seekTo(e: MouseEvent) {
    if (!p?.track || !can('seek')) return;
    const el = e.currentTarget as HTMLElement;
    const ratio = (e.clientX - el.getBoundingClientRect().left) / el.clientWidth;
    void dispatch({ type: 'seek', positionMs: Math.round(ratio * p.track.durationMs) });
  }

  function setPerm(k: PermissionKey, v: Allowed) {
    void dispatch({ type: 'setPermissions', permissions: { [k]: v } });
  }

  const playerHint = $derived.by(() => {
    if (view.player.notFound) return t('st_notFound');
    switch (view.player.status) {
      case 'no-player':
      case 'needs-login': // Web API without a login: a Spotify tab needs no setup at all
        return t(`st_noPlayer_${view.player.platform}`);
      case 'busy':
        return t('st_busy');
      case 'error':
        return t('st_error');
      default:
        return '';
    }
  });

  const loading = $derived(swiping && !slow && !view.player.notFound && (view.phase === 'starting' || view.player.status === 'no-player'));
  const ready = $derived(view.player.status === 'ready');
  $effect(() => {
    if (ready) slow = false;
  });
  $effect(() => {
    if (!loading) return;
    const timer = setTimeout(() => (slow = true), 15_000);
    return () => clearTimeout(timer);
  });

  const platformColor = (m: Member) => (m.platform === 'spotify' ? '#1DB954' : '#FF0033');
  const artists = (tr: Track) => tr.artists.join(', ');
</script>

<!-- header -->
<div class="row" style="padding:12px 12px 0">
  <div class="grow">
    <div style="font-weight:700;font-size:15px" class="ellipsis">{view.solo ? t('solo') : (s?.name ?? 'Listen Together')}</div>
    <div class="small muted row" style="gap:6px">
      <span class="dot" style="background:{view.phase === 'connected' ? 'var(--ok)' : 'var(--warn)'}"></span>
      {#if s && !view.solo}{s.members.length} · {/if}{t(view.player.platform)}
      {#if view.role === 'guest' && view.rtt}· {Math.round(view.rtt)} ms{/if}
    </div>
  </div>
  <button class="ghost" title={t('settings')} onclick={onSettings}><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.200" /><path d="M12 3v2.600M12 18.400V21M3 12h2.600M18.400 12H21M5.600 5.600l1.900 1.900M16.500 16.500l1.900 1.900M5.600 18.400l1.900-1.900M16.500 7.500l1.900-1.900" /></svg></button>
  <button onclick={() => toEngine({ type: 'leave' })}>{view.solo ? t('soloStop') : isHost ? t('endJam') : t('leave')}</button>
</div>

{#if !loading && (view.phase === 'connecting' || view.phase === 'starting')}
  <div class="banner warn col" style="align-items:flex-start">
    <strong>{t('connecting')}</strong>
    <span>{t('connectingHint')} ({view.relays} {t('relays')})</span>
  </div>
{:else if view.phase === 'reconnecting'}
  <div class="banner warn">{t('reconnecting')}</div>
{/if}

{#if playerHint && !loading && view.phase === 'connected'}
  <div class="banner warn">
    <span class="grow">{playerHint}</span>
    {#if view.player.status === 'no-player' && view.player.platform === 'ytmusic'}
      <button class="ghost" onclick={() => toBg({ type: 'openYtMusic', videoId: p?.track?.ids.ytmusic })}>{t('openYt')}</button>
    {:else if view.player.platform === 'spotify' && (view.player.status === 'no-player' || view.player.status === 'needs-login')}
      <button class="ghost" onclick={() => toBg({ type: 'openSpotify', trackId: p?.track?.ids.spotify })}>{t('openSp')}</button>
    {/if}
  </div>
{/if}

{#if s?.hostReadOnly}
  <div class="banner warn">{isHost ? t('roHost') : t('roGuest')}</div>
{/if}
{#if view.player.readOnly && !isHost}
  <div class="banner bad">
    <span class="grow">{t('roSelf')}</span>
    <button class="ghost" onclick={() => saveSettings({ platform: 'ytmusic' })}>{t('useYt')}</button>
  </div>
{/if}

{#if view.error && view.error !== dismissedError}
  <div class="banner bad">
    <span class="grow">{errorText(view.error)}</span>
    <button class="ghost" onclick={() => (dismissedError = view.error)}>✕</button>
  </div>
{/if}

<!-- swipe: you choose what everyone hears, so you need to be allowed to -->
{#if loading}
  <div class="swipe-load" role="status"><i aria-hidden="true"></i><strong>{t('swipeLoad')}</strong></div>
{:else if s && can('queueAdd') && can('skip')}
  {#if swiping && view.phase === 'connected' && !playerHint}<Swipe {view} onClose={() => (swiping = false)} />
  {:else if swiping}<div class="card muted">{t('swipeWait')}</div>
  {:else if view.phase === 'connected' && !playerHint}
    <button class="tile go-swipe" onclick={() => (swiping = true)}><span><strong>{t('swipeTitle')}</strong><small>{t('swipeIntro')}</small></span><b>{t('swipe')}</b></button>
  {/if}
{/if}

{#if !loading && !view.solo && (!swiping || view.phase !== 'connected')}
<details class="card small" style="padding:8px 12px" open={view.phase !== 'connected'}>
  <summary class="muted" style="cursor:pointer">{t('connLog')} ({view.relays} {t('relays')})</summary>
  <pre style="white-space:pre-wrap;margin:6px 0 0;max-height:160px;overflow-y:auto;font-size:10.5px">{view.log.length ? view.log.join('\n') : '…'}</pre>
</details>
{/if}

<!-- invite -->
{#if view.solo && !loading}
  <div class="card row">
    <span class="grow"><strong>{t('homeJam')}</strong><br /><span class="small muted">{t('soloJam')}</span></span>
    <button onclick={() => toEngine({ type: 'host' })}>{t('startJam')}</button>
  </div>
{/if}
{#if view.link}
  <div class="card col">
    <h2>{t('invite')}</h2>
    <div class="row">
      <input class="grow" readonly value={view.link} onfocus={(e) => e.currentTarget.select()} />
      <button class="primary" onclick={copy}>{copied ? t('copied') : t('copy')}</button>
      <button onclick={() => (showQr = !showQr)}>{t('qr')}</button>
    </div>
    {#if view.newLink}<p class="small muted" style="margin:0">{t('newLink')}</p>{/if}
    {#if showQr && qrSvg}
      <div style="background:white;border-radius:10px;padding:8px;width:196px;margin:0 auto">{@html qrSvg}</div>
    {/if}
  </div>
{/if}

{#if s && p}
  <!-- now playing -->
  {#if !swiping || (playerHint && !loading)}<div class="card col">
    {#if p.track}
      <div class="row">
        {#if p.track.artwork}<img class="art big" src={p.track.artwork} alt="" />{:else}<div class="art big"></div>{/if}
        <div class="grow">
          <div style="font-weight:600;font-size:14px" class="ellipsis">{p.track.title}</div>
          <div class="muted ellipsis">{artists(p.track)}</div>
        </div>
      </div>
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="bar" onclick={seekTo} style="cursor:{can('seek') ? 'pointer' : 'default'}">
        <div style="width:{p.track.durationMs ? (pos / p.track.durationMs) * 100 : 0}%"></div>
      </div>
      <div class="row small muted"><span class="grow">{fmt(pos)}</span><span>{fmt(p.track.durationMs)}</span></div>
    {:else}
      <div class="muted" style="text-align:center;padding:8px">{t('nothingPlaying')}</div>
    {/if}
    <div class="row" style="justify-content:center;gap:14px">
      <button class="icon" disabled={!can('skip')} onclick={() => dispatch({ type: 'prev' })}>⏮</button>
      <button class="icon big" disabled={!can('playPause') || !p.track} onclick={() => dispatch({ type: p.playing ? 'pause' : 'play' })}>
        {p.playing ? '⏸' : '▶'}
      </button>
      <button class="icon" disabled={!can('skip')} onclick={() => dispatch({ type: 'next' })}>⏭</button>
    </div>
  </div>{/if}

  <!-- search -->
  {#if can('queueAdd') || can('skip')}
    <div class="card col">
      <form class="row" onsubmit={search}>
        <input class="grow" placeholder={t('searchPlaceholder')} bind:value={query} />
        <button type="submit" disabled={searching}>{searching ? '…' : t('search')}</button>
      </form>
      {#if searchError}<div class="small" style="color:var(--bad)">{searchError}</div>{/if}
      {#if results.length}
        <div class="list">
          {#each results as r (r.key)}
            <div class="item">
              {#if r.artwork}<img class="art" src={r.artwork} alt="" />{:else}<div class="art"></div>{/if}
              <div class="grow">
                <div class="ellipsis">{r.title}</div>
                <div class="small muted ellipsis">{artists(r)} · {fmt(r.durationMs)}</div>
              </div>
              {#if can('skip')}
                <button class="ghost" title={t('playNow')} onclick={() => dispatch({ type: 'playNow', track: r })}>▶</button>
              {/if}
              {#if can('queueAdd')}
                <button class="ghost" title={t('addToQueue')} onclick={() => { void dispatch({ type: 'queueAdd', track: r }); results = results.filter((x) => x !== r); }}>＋</button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <!-- queue -->
  {#if !s.hostReadOnly || s.queue.length}
  <div class="card">
    <h2>{t('queue')} · {s.queue.length}</h2>
    {#if !s.queue.length}
      <div class="small muted">{t('queueEmpty')}</div>
    {:else}
      <div class="list">
        {#each s.queue as q, i (q.id)}
          <div class="item">
            {#if q.track.artwork}<img class="art" src={q.track.artwork} alt="" />{:else}<div class="art"></div>{/if}
            <div class="grow">
              <div class="ellipsis">{q.track.title}</div>
              <div class="small muted ellipsis">{artists(q.track)}{view.solo ? '' : ` · ${t('addedBy')} ${memberName(q.addedBy)}`}</div>
            </div>
            <div class="actions">
              {#if can('queueManage') && i > 0}
                <button class="ghost" onclick={() => dispatch({ type: 'queueMove', itemId: q.id, toIndex: i - 1 })}>↑</button>
              {/if}
              {#if can('queueManage') || q.addedBy === view.myId}
                <button class="ghost" onclick={() => dispatch({ type: 'queueRemove', itemId: q.id })}>✕</button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  <!-- members -->
  {#if !view.solo}
  <div class="card">
    <h2>{t('members')} · {s.members.length}</h2>
    <div class="list">
      {#each s.members as m (m.id)}
        <div class="item">
          <span class="dot" style="background:{platformColor(m)}" title={t(m.platform)}></span>
          <span class="grow ellipsis">{m.name}{m.id === view.myId ? ` (${t('you')})` : ''}</span>
          {#if m.role !== 'guest'}<span class="badge {m.role}">{t(`role_${m.role}`)}</span>{/if}
          {#if m.role !== 'host' && m.id !== view.myId}
            <div class="actions">
              {#if isHost}
                <button class="ghost small" onclick={() => dispatch({ type: 'setRole', memberId: m.id, role: m.role === 'cohost' ? 'guest' : 'cohost' })}>
                  {m.role === 'cohost' ? t('makeGuest') : t('makeCohost')}
                </button>
              {/if}
              {#if can('manageMembers') && (isHost || m.role === 'guest')}
                <button class="ghost small" onclick={() => dispatch({ type: 'kick', memberId: m.id })}>{t('kick')}</button>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </div>
  {/if}

  {/if}

  <!-- permissions (host) -->
  {#if isHost && !view.solo && !s.hostReadOnly}
    <div class="card col">
      <button class="ghost row" style="justify-content:space-between;padding:0" onclick={() => (showPerms = !showPerms)}>
        <h2 style="margin:0">{t('permissions')}</h2><span>{showPerms ? '▾' : '▸'}</span>
      </button>
      {#if showPerms}
        <div class="seg">
          <button onclick={() => dispatch({ type: 'setPermissions', permissions: PERMISSION_PRESETS.listen })}>{t('presetListen')}</button>
          <button onclick={() => dispatch({ type: 'setPermissions', permissions: PERMISSION_PRESETS.shared })}>{t('presetShared')}</button>
          <button onclick={() => dispatch({ type: 'setPermissions', permissions: PERMISSION_PRESETS.together })}>{t('presetTogether')}</button>
        </div>
        {#each PERMISSION_KEYS as k}
          <label class="row">
            <span class="grow">{t(`perm_${k}`)}</span>
            <select style="width:130px" value={s.permissions[k]} onchange={(e) => setPerm(k, e.currentTarget.value as Allowed)}>
              <option value="everyone">{t('everyone')}</option>
              <option value="cohosts">{t('cohosts')}</option>
              <option value="host">{t('hostOnly')}</option>
            </select>
          </label>
        {/each}
      {/if}
    </div>
  {/if}
{/if}
