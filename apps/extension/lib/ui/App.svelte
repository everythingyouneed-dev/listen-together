<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import type { Platform } from '@lt/core';
  import type { HostView, Settings, UiMessage } from '@/lib/messages';
  import { toBg, toEngine } from '@/lib/rpc';
  import { loadSettings } from '@/lib/settings';
  import { t } from '@/lib/i18n';
  import Ask from './Ask.svelte';
  import Home from './Home.svelte';
  import Jam from './Jam.svelte';
  import SettingsView from './SettingsView.svelte';

  /** embedded: shown inside a music.youtube.com tab, which passes the view in (runtime broadcasts don't reach content scripts). */
  let {
    embedded = false,
    view: outerView = null,
    site = null,
  }: { embedded?: boolean; view?: HostView | null; site?: Platform | null } = $props();
  let ownView = $state<HostView | null>(null);
  const view = $derived(embedded ? outerView : ownView);
  let settings = $state<Settings | null>(null);
  let showSettings = $state(false);
  /** Started from the button on the first screen: the jam opens on the cards. */
  let swipe = $state(false);

  const asking = $derived(view?.asked === 'open');
  /** The window that the background opened for the question closes after the answer. */
  function answered() {
    if (!embedded && location.hash === '#ask') window.close();
  }

  /** Shown at the bottom, so users can see which version they run (e.g. after an update). */
  const version = browser.runtime.getManifest().version;
  const inJam = $derived(!!view && view.phase !== 'idle' && view.phase !== 'ended');

  onMount(() => {
    const onMsg = (msg: unknown) => {
      const m = msg as UiMessage;
      if (m?.to === 'ui' && m.type === 'view') ownView = m.view;
    };
    if (!embedded) browser.runtime.onMessage.addListener(onMsg);
    void (async () => {
      settings = await loadSettings();
      if (embedded) return;
      await toBg({ type: 'ensureEngine' });
      ownView = (await toEngine<HostView>({ type: 'getView' })) ?? null;
    })();
    return () => browser.runtime.onMessage.removeListener(onMsg);
  });
</script>

{#if !settings}
  <div class="card muted">…</div>
{:else if asking && view}
  <Ask {view} {site} onAnswer={answered} />
{:else if showSettings}
  <SettingsView bind:settings onBack={() => (showSettings = false)} />
{:else if inJam && view}
  <Jam {view} {settings} {swipe} onSettings={() => (showSettings = true)} />
{:else}
  <Home bind:settings {view} {site} onSwipe={(on) => (swipe = on)} onSettings={() => (showSettings = true)} />
{/if}

<p class="small muted" style="text-align:center;margin:6px 12px 10px">{t('privacy')} · v{version}</p>
