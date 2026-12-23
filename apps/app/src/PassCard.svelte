<script lang="ts">
  /** Settings: use the name of EYN Pass in a jam. Android only. */
  import { onMount } from 'svelte';
  import { native } from './native';
  import { pass, type PassStatus } from './pass';
  import { syncPassName } from './pass-name';
  import { at } from './i18n';

  let s = $state<PassStatus>({ installed: false, connected: false, name: '', img: '' });
  let error = $state('');
  const look = async () => { s = await pass.status(); };
  onMount(() => {
    void look();
    const wake = () => { if (document.visibilityState === 'visible') void look(); };
    document.addEventListener('visibilitychange', wake);
    return () => document.removeEventListener('visibilitychange', wake);
  });
  async function connect() {
    error = '';
    try {
      if (await pass.connect(['profile'])) await syncPassName(true);
      await look();
    } catch (e) { error = (e as Error).message; }
  }
</script>

{#if native().os === 'android'}
  <div class="card col">
    <h2>EYN Pass</h2>
    {#if s.connected}
      <div class="row">{#if s.img}<img src={s.img} alt="" width="40" height="40" style="border-radius:34%" />{/if}<span class="grow">{s.name || at('passOn')}</span></div>
      <button onclick={() => pass.open()}>{at('passOpen')}</button>
    {:else}
      <p class="small muted" style="margin:0">{at('passHint')}</p>
      <button onclick={() => (s.installed ? connect() : pass.open())}>{at(s.installed ? 'passConnect' : 'passGet')}</button>
    {/if}
    {#if error}<span class="small" style="color:var(--bad)">{error}</span>{/if}
  </div>
{/if}
