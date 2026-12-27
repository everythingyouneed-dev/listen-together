<script lang="ts">
  /**
   * The app window. Wide (desktop): the jam UI on the left, the player on the
   * right. Narrow (phone): one screen at a time, with tabs at the bottom.
   * The players are native views laid over the `.area` element.
   */
  import { onMount } from 'svelte';
  import { parseLink } from '@lt/core';
  import App from '@/lib/ui/App.svelte';
  import { toBg } from '@/lib/rpc';
  import { native, type PlayerKind } from './native';
  import type { AppUpdate } from './native/types';
  import { HOME, openPlayers, playerEvents, showPlayer, usedApp } from './players';
  import { at } from './i18n';
  import PhoneCard from './PhoneCard.svelte';
  import SpotifyPanel from './SpotifyPanel.svelte';

  const n = native();
  const LAST_KEY = 'lt-shell-player';

  let width = $state(window.innerWidth);
  const wide = $derived(width >= 860);
  /** Narrow: the screen shown. */
  let tab = $state<'jam' | PlayerKind>('jam');
  /** Wide: the player shown next to the jam. */
  let side = $state<PlayerKind>((localStorage.getItem(LAST_KEY) as PlayerKind | null) ?? 'yt');
  let open = $state<PlayerKind[]>([...openPlayers()]);
  let area = $state<HTMLElement>();
  let toast = $state('');
  let update = $state<AppUpdate | null>(null);
  let hiddenUpdate = $state('');
  let jam = $state(false);
  /** The jam plays in the YouTube Music app of the phone. */
  let phone = $state(usedApp());
  let setup = $state(false);
  /** The app stays shut until it is updated, but never in the middle of a jam. */
  const blocked = $derived(!!update?.required && !jam);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  const current = $derived<PlayerKind | null>(wide ? side : tab === 'jam' ? null : tab);
  /** The embedded player on screen. Only YouTube Music is one: Spotify plays in its own app. */
  const shown = $derived<PlayerKind | null>(current === 'yt' && !phone && open.includes('yt') ? 'yt' : null);

  function layout() {
    if (!shown || !area || blocked) return n.setLayout(null, null);
    const r = area.getBoundingClientRect();
    n.setLayout(shown, { x: r.left, y: r.top, width: r.width, height: r.height });
  }

  $effect(() => {
    void shown;
    void wide;
    void area;
    void blocked;
    requestAnimationFrame(layout);
  });

  function select(k: 'jam' | PlayerKind) {
    if (k !== 'jam') {
      side = k;
      localStorage.setItem(LAST_KEY, k);
    }
    tab = k;
  }

  function openHere(k: PlayerKind) {
    select(k);
    void showPlayer(k);
  }

  function back() {
    if (blocked) n.minimize();
    else if (!wide && tab !== 'jam') {
      if (!shown) { tab = 'jam'; return; }
      void n.playerBack(tab).then((went) => {
        if (!went) tab = 'jam';
      });
    } else n.minimize(); // keep the jam running in the background
  }

  onMount(() => {
    const onOpen = (s: ReadonlySet<PlayerKind>) => (open = [...s]);
    const onShow = (k: PlayerKind) => select(k);
    const onPhone = (app: string) => { phone = app; setup = false; };
    const onJam = (active: boolean) => (jam = active);
    const onToast = (text: string) => {
      toast = text;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toast = ''), 2500);
    };
    playerEvents.onOpen.add(onOpen);
    playerEvents.onShow.add(onShow);
    playerEvents.onToast.add(onToast);
    playerEvents.onJam.add(onJam);
    playerEvents.onPhone.add(onPhone);

    const ro = new ResizeObserver(() => layout());
    if (area) ro.observe(area);
    window.addEventListener('resize', layout);

    n.onUpdate?.((u) => (update = u));
    n.onBack(back);
    n.onDeepLink((url) => {
      const secret = parseLink(url);
      if (!secret || blocked) return;
      select('jam');
      void toBg({ type: 'join', secret });
    });

    return () => {
      playerEvents.onOpen.delete(onOpen);
      playerEvents.onShow.delete(onShow);
      playerEvents.onToast.delete(onToast);
      playerEvents.onJam.delete(onJam);
      playerEvents.onPhone.delete(onPhone);
      ro.disconnect();
      window.removeEventListener('resize', layout);
    };
  });

  const color: Record<PlayerKind, string> = { yt: '#FF0033', sp: '#1DB954' };

  const updateText = (u: AppUpdate) => {
    if (u.state === 'downloading') return at('updDownloading') + (u.progress ? ` ${Math.round(u.progress * 100)}%` : '');
    if (u.state === 'ready') return at('updReady').replace('{v}', u.version);
    if (u.state === 'failed') return at('updFailed');
    return at('updAvailable').replace('{v}', u.version);
  };
  const updateButton = (u: AppUpdate) =>
    u.state === 'ready' ? at('updRestart') : u.state === 'failed' ? at('updRetry') : at('updInstall');
  const label = (k: PlayerKind) => (k === 'yt' ? at('ytmusic') : at('spotify'));
</script>

<svelte:window bind:innerWidth={width} />

<div class="shell" class:wide>
  <aside class="jam" class:hidden={!wide && tab !== 'jam'}>
    {#if update && hiddenUpdate !== update.version}
      <div class="update">
        <span class="grow small">{updateText(update)}</span>
        {#if update.state !== 'downloading'}
          <button class="primary" onclick={() => n.installUpdate?.()}>{updateButton(update)}</button>
          <button class="ghost" title="✕" onclick={() => (hiddenUpdate = update!.version)}>✕</button>
        {/if}
      </div>
    {/if}
    <App />
  </aside>

  <section class="players" class:hidden={!wide && tab === 'jam'}>
    {#if wide}
      <div class="bar">
        {#each ['yt', 'sp'] as const as k}
          <button class:on={side === k} onclick={() => (k === 'sp' || open.includes(k) ? select(k) : openHere(k))}>
            <span class="dot" style="background:{color[k]}"></span>
            {label(k)}
          </button>
        {/each}
        <span class="grow"></span>
        {#if shown}
          <button class="ghost" title={at('back')} onclick={() => n.playerBack(shown!)}>←</button>
          <button class="ghost" title={at('home')} onclick={() => showPlayer(shown!, HOME[shown!])}>⌂</button>
        {/if}
      </div>
    {/if}
    <div class="area" class:scroll={current === 'sp' || (current === 'yt' && !!(phone || setup) && !shown)} bind:this={area}>
      {#if current === 'sp'}
        <SpotifyPanel local={open.includes('sp')} />
      {:else if current === 'yt' && !shown && (phone || setup)}
        <div class="sp-panel"><PhoneCard /></div>
      {:else if !shown && current}
        <div class="placeholder">
          <div class="logo-big" style="background:{color[current]}">▶</div>
          <strong>{label(current)}</strong>
          {#if n.hasPlayers}
            <span class="small muted">{at('ytHint')}</span>
            <button class="primary" onclick={() => openHere(current!)}>{at('open')} {label(current)}</button>
            {#if n.music && current === 'yt'}<button class="ghost" onclick={() => (setup = true)}>{at('phPlaceholder')}</button>{/if}
          {:else}
            <span class="small muted">{at('noPlayers')}</span>
          {/if}
        </div>
      {/if}
    </div>
  </section>

  {#if !wide}
    <nav class="tabs">
      <button class:on={tab === 'jam'} onclick={() => select('jam')}><span class="ic">♪</span>{at('jam')}</button>
      {#each ['yt', 'sp'] as const as k}
        <button class:on={tab === k} onclick={() => select(k)}>
          <span class="ic" style="color:{tab === k ? color[k] : 'inherit'}">{k === 'yt' ? '▶' : '♫'}</span>
          {label(k)}
        </button>
      {/each}
    </nav>
  {/if}

  {#if blocked && update}
    <div class="must" role="alertdialog" aria-modal="true" aria-labelledby="must">
      <strong id="must">{at('updRequired')}</strong>
      <p class="muted">{at('updRequiredText').replace('{v}', update.version)}</p>
      <button class="primary" onclick={() => n.installUpdate?.()}>{at('updOpen')}</button>
    </div>
  {/if}
  {#if toast}<div class="toast">{toast}</div>{/if}
</div>
