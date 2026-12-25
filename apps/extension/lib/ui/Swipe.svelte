<script lang="ts">
  /** Swipe on songs in the jam: everyone hears a part, and what you keep goes in the queue. */
  import { onMount } from 'svelte';
  import { learn, pickSong, songTrack, type Catalog, type EngineView, type Song } from '@lt/core';
  import { toEngine } from '@/lib/rpc';
  import { t } from '@/lib/i18n';
  import { loadCatalog, loadSwipe, saveSwipe, type SwipeState } from '@/lib/swipe-store';

  let { view, onClose }: { view: EngineView; onClose: () => void } = $props();

  const PARTS = [60_000, 110_000, 150_000, 25_000];
  let catalog = $state.raw<Catalog | null>(null);
  let memory: SwipeState = { taste: {}, seen: [] };
  let song = $state.raw<Song | null>(null);
  let kept = $state(0);
  let error = $state('');
  let dx = $state(0);
  let from = $state<number | null>(null);
  let part = 0;
  let turn = 0;
  const recent: number[] = [];

  const track = $derived(catalog && song ? songTrack(catalog, song) : null);
  const alone = $derived((view.state?.members.length ?? 1) < 2);

  let box = $state<HTMLElement>();

  onMount(() => {
    box?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    void (async () => {
      try {
        [catalog, memory] = await Promise.all([loadCatalog(), loadSwipe()]);
        next();
      } catch {
        error = t('swipeFailed');
      }
    })();
  });

  function next() {
    if (!catalog) return;
    let s = pickSong(catalog, memory.taste, new Set(memory.seen), recent, ++turn);
    if (!s) {
      memory.seen = [];
      s = pickSong(catalog, memory.taste, new Set(), recent, turn);
    }
    song = s;
    part = 0;
    dx = 0;
    if (s) void toEngine({ type: 'dispatch', action: { type: 'playNow', track: songTrack(catalog, s), positionMs: PARTS[0], playing: true } });
  }
  function choose(yes: boolean) {
    if (!catalog || !song || !track) return;
    memory = { taste: learn(catalog, memory.taste, song, yes), seen: [...memory.seen, song[2]] };
    void saveSwipe(memory);
    recent.push(...song[1]);
    if (yes) {
      kept++;
      void toEngine({ type: 'dispatch', action: { type: 'queueAdd', track } });
    }
    next();
  }
  function other() {
    part = (part + 1) % PARTS.length;
    const long = view.state?.playback.track?.durationMs ?? 0;
    const at = PARTS[part]!;
    void toEngine({ type: 'dispatch', action: { type: 'seek', positionMs: long > 0 && at > long - 15_000 ? Math.round(long / 3) : at } });
  }
  /** Stop: play what was kept, or go on with this song. */
  function done() {
    if (kept) void toEngine({ type: 'dispatch', action: { type: 'next' } });
    onClose();
  }
  function drop() {
    if (from === null) return;
    from = null;
    if (Math.abs(dx) > 80) choose(dx > 0);
    else dx = 0;
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') choose(false);
    else if (e.key === 'ArrowRight') choose(true);
    else if (e.key === 'ArrowUp') other();
    else return;
    e.preventDefault();
  }
</script>

<svelte:window onkeydown={key} />

<div class="card col" bind:this={box}>
  <div class="row"><h2 class="grow" style="margin:0">{t('swipe')}</h2><button class="ghost" onclick={done}>{t('swipeDone')}</button></div>
  {#if error}
    <div class="small" style="color:var(--bad)">{error}</div>
  {:else if track && song}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="swipe-card"
      style="transform:translateX({dx}px) rotate({dx / 24}deg);transition:{from === null ? 'transform .2s' : 'none'}"
      onpointerdown={(e) => { from = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); }}
      onpointermove={(e) => { if (from !== null) dx = e.clientX - from; }}
      onpointerup={drop}
      onpointercancel={() => { dx = 0; from = null; }}
    >
      <img src={track.artwork} alt="" draggable="false" />
      <strong>{track.title}</strong>
      <span class="muted">{track.artists.join(', ')}{song[3] ? ` · ${song[3]}` : ''}</span>
      <span class="swipe-mark" style="opacity:{Math.min(1, Math.abs(dx) / 80)}">{dx > 0 ? '♥' : '✕'}</span>
    </div>
    <div class="row swipe-keys">
      <button aria-label={t('swipeNo')} title={t('swipeNo')} onclick={() => choose(false)}>✕</button>
      <button class="part" onclick={other}>{t('swipePart')}</button>
      <button class="primary" aria-label={t('swipeYes')} title={t('swipeYes')} onclick={() => choose(true)}>♥</button>
    </div>
    <div class="small muted" style="text-align:center">{kept ? t('swipeKept').replace('{n}', String(kept)) : alone ? t('swipeHint') : t('swipeAll')}</div>
  {:else}
    <div class="muted" style="text-align:center;padding:16px">…</div>
  {/if}
</div>
