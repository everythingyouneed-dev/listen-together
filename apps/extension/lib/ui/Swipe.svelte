<script lang="ts">
  /** Swipe on songs, alone or in a jam (then everyone hears a part). What you keep goes in the queue and in your list. */
  import { onMount } from 'svelte';
  import { artistsOf, genresOf, setSong, songTrack, Taster, type Catalog, type EngineView, type Pick, type SwipeState } from '@lt/core';
  import { toEngine } from '@/lib/rpc';
  import { t } from '@/lib/i18n';
  import { choicesOf, loadCatalog, loadMore, loadSwipe, saveSwipe } from '@/lib/swipe-store';

  let { view, onClose }: { view: EngineView; onClose: () => void } = $props();

  const PARTS = [0.34, 0.58, 0.76, 0.16];
  let catalog = $state.raw<Catalog | null>(null);
  let memory: SwipeState;
  let taster: Taster | null = null;
  let card = $state.raw<Pick | null>(null);
  let before = $state.raw<{ pick: Pick; yes: boolean; added: boolean }[]>([]);
  let kept = $state(0);
  let error = $state('');
  let dx = $state(0);
  let from = $state<number | null>(null);
  let gone = $state(0);
  let part = 0;
  let box = $state<HTMLElement>();
  let choosing = $state(false);
  let list = $state.raw<[string, string, string][]>([]);
  const readList = () => { list = (memory.lists.find((l) => l.id === memory.into)?.songs ?? []).slice(0, 200); };
  let picks = $state<string[]>([]);

  const track = $derived(catalog && card ? songTrack(catalog, card.song) : null);
  const tags = $derived(catalog && card ? [...(card.song[3] ? [String(card.song[3])] : []), ...genresOf(catalog, card.song)] : []);
  const alone = $derived((view.state?.members.length ?? 1) < 2);
  const genres = $derived(catalog ? catalog.genres.slice(0, 18) : []);

  onMount(() => {
    box?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    void (async () => {
      try {
        [catalog, memory] = await Promise.all([loadCatalog(), loadSwipe()]);
        readList();
        if (Object.keys(memory.seen).length) begin();
        else choosing = true;
      } catch {
        error = t('swipeFailed');
      }
    })();
  });

  function begin() {
    if (!catalog) return;
    for (const g of picks) memory.taste[`g:${g}`] = [3, 3];
    choosing = false;
    // Genres only count until we know better.
    const known = Object.keys(memory.seen).length > 60 ? [] : Object.entries(memory.taste).filter(([k, [a, b]]) => k.startsWith('g:') && a >= 3 && a >= b / 2).map(([k]) => k.slice(2));
    taster = new Taster(catalog, choicesOf(memory), known);
    next();
    void loadMore().then((songs) => taster?.add(songs));
  }
  /** Most lengths are known, so the first thing you hear is around the chorus. */
  const at = (k: number, seconds: number) => Math.round((seconds || 200) * 1000 * PARTS[k]!);
  function next(again?: Pick) {
    if (!catalog || !taster) return;
    let c = again ?? taster.pick();
    if (!c) { taster.seen.clear(); c = taster.pick(); }
    card = c;
    part = 0;
    dx = 0;
    gone = 0;
    if (c) void toEngine({ type: 'dispatch', action: { type: 'playNow', track: songTrack(catalog, c.song), positionMs: at(0, c.song[5]), playing: true } });
  }
  function choose(yes: boolean) {
    if (!catalog || !card || !track || !taster || gone) return;
    const { song } = card, had = memory.lists.find((l) => l.id === memory.into)!.songs.some((x) => x[0] === song[2]);
    taster.learn(song, yes);
    memory.seen[song[2]] = yes ? 1 : 0;
    if (yes) {
      kept++;
      if (!had) setSong(memory, memory.into, [song[2], song[0], artistsOf(catalog, song).join(', ')], true);
      void toEngine({ type: 'dispatch', action: { type: 'queueAdd', track } });
    }
    readList();
    before = [...before.slice(-20), { pick: card, yes, added: yes && !had }];
    void saveSwipe(memory);
    gone = yes ? 1 : -1;
    setTimeout(() => next(), 190);
  }
  function undo() {
    const b = before.at(-1);
    if (!b || !taster) return;
    before = before.slice(0, -1);
    taster.learn(b.pick.song, b.yes, -1);
    delete memory.seen[b.pick.song[2]];
    if (b.yes) {
      kept--;
      if (b.added) setSong(memory, memory.into, [b.pick.song[2], '', ''], false);
      const q = view.state?.queue.findLast((x) => x.track.ids.ytmusic === b.pick.song[2]);
      if (q) void toEngine({ type: 'dispatch', action: { type: 'queueRemove', itemId: q.id } });
    }
    readList();
    void saveSwipe(memory);
    next(b.pick);
  }
  function other() {
    part = (part + 1) % PARTS.length;
    const long = view.state?.playback.track?.durationMs || (card?.song[5] ?? 0) * 1000;
    void toEngine({ type: 'dispatch', action: { type: 'seek', positionMs: at(part, long / 1000) } });
  }
  const again = ([id, title, artist]: [string, string, string]) =>
    void toEngine({ type: 'dispatch', action: { type: 'queueAdd', track: { key: `yt:${id}`, title, artists: [artist], durationMs: 0, artwork: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, ids: { ytmusic: id } } } });
  function forget(s: [string, string, string]) { setSong(memory, memory.into, s, false); readList(); void saveSwipe(memory); }
  /** Stop: play what was kept, or go on with this song. */
  function done() {
    if (kept) void toEngine({ type: 'dispatch', action: { type: 'next' } });
    else if (view.solo) return void toEngine({ type: 'leave' });
    onClose();
  }
  function drop() {
    if (from === null) return;
    from = null;
    if (Math.abs(dx) > 80) choose(dx > 0);
    else dx = 0;
  }
  function key(e: KeyboardEvent) {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
    if (e.key === 'ArrowLeft') choose(false);
    else if (e.key === 'ArrowRight') choose(true);
    else if (e.key === 'ArrowUp') other();
    else if (e.key === 'ArrowDown') undo();
    else return;
    e.preventDefault();
  }
</script>

<svelte:window onkeydown={key} />

<div class="card col swipe" bind:this={box}>
  <div class="row"><strong class="grow title">{t('swipe')}</strong><button onclick={done}>{kept ? t('swipePlay').replace('{n}', String(kept)) : t('swipeDone')}</button></div>
  {#if error}
    <div class="small" style="color:var(--bad)">{error}</div>
  {:else if choosing}
    <p class="lead">{t('swipeGenres')}</p>
    <div class="chips">{#each genres as g (g)}<button aria-pressed={picks.includes(g)} class:on={picks.includes(g)} onclick={() => (picks = picks.includes(g) ? picks.filter((x) => x !== g) : [...picks, g])}>{g}</button>{/each}</div>
    <button class="primary big" onclick={begin}>{t('swipeBegin')}</button>
  {:else if track && card}
    {#key card}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="swipe-card"
        style="transform:translateX({gone ? gone * 130 + '%' : dx + 'px'}) rotate({gone ? gone * 14 : dx / 24}deg);transition:{from === null ? 'transform .2s ease-out' : 'none'}"
        onpointerdown={(e) => { from = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); }}
        onpointermove={(e) => { if (from !== null) dx = e.clientX - from; }}
        onpointerup={drop}
        onpointercancel={() => { dx = 0; from = null; }}
      >
        <img src={`https://i.ytimg.com/vi/${card.song[2]}/hqdefault.jpg`} alt="" draggable="false" />
        <div class="swipe-text">
          <strong>{track.title}</strong>
          <span>{track.artists.join(', ')}</span>
          {#if tags.length}<div class="tags">{#each tags as x (x)}<i>{x}</i>{/each}</div>{/if}
          <em>{card.like ? t('swipeLike').replace('{x}', card.like) : t('swipeNew')}</em>
        </div>
        <span class="swipe-mark" class:yes={dx > 0} style="opacity:{Math.min(1, Math.abs(dx) / 80)}"><svg viewBox="0 0 24 24" aria-hidden="true">{#if dx > 0}<path d="M12 20.500C5 15.500 3 12 3 8.700A4.700 4.700 0 0 1 12 6.500a4.700 4.700 0 0 1 9 2.200c0 3.300-2 6.800-9 11.800Z" fill="currentColor" stroke="none" />{:else}<path d="M6 6l12 12M18 6 6 18" />{/if}</svg></span>
      </div>
    {/key}
    <div class="swipe-keys">
      <button class="side" aria-label={t('swipeUndo')} title={t('swipeUndo')} disabled={!before.length} onclick={undo}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6 4 11l5 5M4 11h10a6 6 0 0 1 0 12h-1" transform="translate(0 -2)" /></svg></button>
      <button class="no" aria-label={t('swipeNo')} title={t('swipeNo')} onclick={() => choose(false)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
      <button class="yes" aria-label={t('swipeYes')} title={t('swipeYes')} onclick={() => choose(true)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.500C5 15.500 3 12 3 8.700A4.700 4.700 0 0 1 12 6.500a4.700 4.700 0 0 1 9 2.200c0 3.300-2 6.800-9 11.800Z" fill="currentColor" stroke="none" /></svg></button>
      <button class="side" aria-label={t('swipePart')} title={t('swipePart')} onclick={other}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 6 7 6-7 6V6Zm8 0 7 6-7 6V6Z" /></svg></button>
    </div>
    <div class="small muted" style="text-align:center">{alone ? t('swipeHint') : t('swipeAll')}</div>
  {:else}
    <div class="muted" style="text-align:center;padding:40px 16px">{t('swipeLoading')}</div>
  {/if}
  {#if list.length && !choosing}
    <details class="swipe-list">
      <summary>{t('swipeKept')} · {list.length}</summary>
      {#each list as s (s[0])}
        <div class="row"><img src={`https://i.ytimg.com/vi/${s[0]}/mqdefault.jpg`} alt="" loading="lazy" /><span class="grow"><b>{s[1]}</b><small>{s[2]}</small></span>
          <button class="ghost" title={t('swipeAdd')} aria-label={`${t('swipeAdd')}: ${s[1]}`} onclick={() => again(s)}>＋</button><button class="ghost" title={t('swipeForget')} aria-label={`${t('swipeForget')}: ${s[1]}`} onclick={() => forget(s)}>✕</button></div>
      {/each}
    </details>
  {/if}
</div>
