<script lang="ts">
  /** A link asks to join a jam: see 'ask' in lib/engine-host.ts. */
  import type { EngineView, Platform } from '@lt/core';
  import { toEngine } from '@/lib/rpc';
  import { t } from '@/lib/i18n';

  let { view, site = null, onAnswer }: { view: EngineView; site?: Platform | null; onAnswer: () => void } = $props();
  let busy = $state(false);
  const inJam = $derived(view.phase !== 'idle' && view.phase !== 'ended');

  async function answer(yes: boolean) {
    busy = true;
    await toEngine({ type: 'answer', yes, ...(site ? { platform: site } : {}) });
    busy = false;
    onAnswer();
  }
</script>

<div class="card col" role="alertdialog" aria-labelledby="lt-ask" aria-describedby="lt-ask-text">
  <strong id="lt-ask" style="font-size:16px">{t('askTitle')}</strong>
  <p id="lt-ask-text" class="muted" style="margin:0">{t('askText')}{inJam ? ` ${t('askLeaves')}` : ''}</p>
  <div class="row">
    <button class="grow" disabled={busy} onclick={() => answer(false)}>{t('askNo')}</button>
    <button class="grow primary" disabled={busy} onclick={() => answer(true)}>{t('joinJam')}</button>
  </div>
</div>
