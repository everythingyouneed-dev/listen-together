<script lang="ts">
  /**
   * The Spotify tab. Spotify plays in the user's own Spotify app, not in this
   * app: this shows how it is connected, a button to start the Spotify app,
   * and the Spotify settings (the extension's SettingsView).
   */
  import { onMount } from 'svelte';
  import type { Settings } from '@/lib/messages';
  import { loadSettings } from '@/lib/settings';
  import SettingsView from '@/lib/ui/SettingsView.svelte';
  import { native } from './native';
  import { at } from './i18n';

  /** local: the Spotify app on this computer is running and controlled directly (Linux). */
  let { local }: { local: boolean } = $props();
  const n = native();
  let settings = $state<Settings | null>(null);

  onMount(() => {
    void loadSettings().then((s) => (settings = s));
  });
</script>

<div class="sp-panel">
  <div class="card col">
    <div class="row">
      <div class="sp-logo">♫</div>
      <div class="grow">
        <div style="font-weight:700">Spotify</div>
        <div class="small muted">{at('spAppHint')}</div>
      </div>
    </div>
    {#if n.os === 'linux'}
      <div class="row small">
        <span class="dot" style="background:{local ? 'var(--ok)' : 'var(--muted)'}"></span>
        <span class="grow">{local ? at('spLocalOn') : at('spLocalOff')}</span>
      </div>
    {/if}
    <button class="primary" onclick={() => n.openSpotifyApp()}>{at('openSpotifyApp')}</button>
  </div>
  {#if settings}
    <div class="sp-settings">
      <SettingsView bind:settings onBack={() => {}} />
    </div>
  {/if}
</div>
