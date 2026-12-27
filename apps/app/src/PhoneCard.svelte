<script lang="ts">
  /** Let the jam play in the YouTube Music app that is already on this phone. In Settings, and in the YouTube Music tab. Android only. */
  import { onMount } from 'svelte';
  import { native } from './native';
  import type { MusicSetup, MusicState } from './native/types';
  import { phoneState, playerEvents, usedApp, usePhoneApp } from './players';
  import { at } from './i18n';

  const m = native().music;
  let s = $state<MusicSetup | null>(null);
  let used = $state(usedApp());
  let plays = $state<MusicState | null>(phoneState());
  let picking = $state(false);
  let refused = $state(false);
  let asked = false;
  const app = $derived(s?.apps.find((a) => a.id === used));

  async function look() {
    if (!m) return;
    s = await m.setup();
    // Back from the screen of Android.
    if (asked) { asked = false; refused = !s.allowed; if (s.allowed) await next(); }
  }
  onMount(() => {
    void look();
    const wake = () => { if (document.visibilityState === 'visible') setTimeout(() => void look(), 300); };
    const on = (id: string) => { used = id; void look(); };
    document.addEventListener('visibilitychange', wake);
    playerEvents.onPhone.add(on);
    const timer = setInterval(() => (plays = phoneState()), 1000);
    return () => { document.removeEventListener('visibilitychange', wake); playerEvents.onPhone.delete(on); clearInterval(timer); };
  });
  async function next() {
    if (!m || !s) return;
    if (!s.allowed) { asked = true; m.ask('access'); return; }
    if (s.apps.length === 1) return choose(s.apps[0]!.id);
    picking = true;
  }
  async function choose(id: string) { picking = refused = false; await usePhoneApp(id); }
</script>

{#if m && s}
  <div class="card col">
    <h2>{at('phTitle')}</h2>
    {#if used && s.allowed}
      <div class="row">
        {#if app?.icon}<img src={app.icon} alt="" width="40" height="40" style="border-radius:10px" />{/if}
        <span class="grow"><strong>{app?.name ?? used}</strong><br /><span class="small muted">{plays?.title ? `${plays.title} · ${plays.artist}` : at('phQuiet')}</span></span>
      </div>
      <button class="primary" onclick={() => m.show()}>{at('phOpen')}</button>
      {#if !s.over}
        <p class="small muted" style="margin:0">{at('phOverHint')}</p>
        <button onclick={() => m.ask('over')}>{at('phOver')}</button>
      {/if}
      {#if s.apps.length > 1}<button onclick={() => (picking = !picking)}>{at('phOther')}</button>{/if}
      <button class="ghost" onclick={() => choose('')}>{at('phOff')}</button>
    {:else}
      <p class="small muted" style="margin:0">{at('phHint')}</p>
      {#if !s.apps.length}<span class="small">{at('phNone')}</span>
      {:else}
        {#if !s.allowed}<p class="small muted" style="margin:0">{at('phAccess')}</p>{/if}
        {#if !picking}<button class="primary" onclick={next}>{at(s.allowed ? 'phUse' : 'phAllow')}</button>{/if}
        {#if refused}
          <p class="small" style="margin:0" role="status">{at('phRefused')}</p>
          <button onclick={() => m.ask('info')}>{at('phInfo')}</button>
        {/if}
        {#if used}<button class="ghost" onclick={() => choose('')}>{at('phOff')}</button>{/if}
      {/if}
    {/if}
    {#if picking}
      <strong class="small">{at('phPick')}</strong>
      {#each s.apps as a (a.id)}
        <button class="row" style="justify-content:flex-start;gap:12px;text-align:left" aria-pressed={a.id === used} onclick={() => choose(a.id)}>
          {#if a.icon}<img src={a.icon} alt="" width="32" height="32" style="border-radius:8px" />{/if}<span>{a.name}<br /><span class="small muted" style="overflow-wrap:anywhere">{a.id}</span></span>
        </button>
      {/each}
    {/if}
  </div>
{/if}
