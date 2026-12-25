<script lang="ts">
  import { parseLink, type EngineView, type Platform } from '@lt/core';
  import type { Settings } from '@/lib/messages';
  import { toBg, toEngine } from '@/lib/rpc';
  import { saveSettings } from '@/lib/settings';
  import { t } from '@/lib/i18n';
  // Inline, so it also shows inside music.youtube.com (a relative <img> URL would point at YouTube).
  import logo from '@/assets/icon.svg?raw';

  /** site: shown inside that service's tab, so that is where the user listens. */
  let {
    settings = $bindable(),
    view,
    site = null,
    onSettings,
    onSwipe,
  }: { settings: Settings; view: EngineView | null; site?: Platform | null; onSettings: () => void; onSwipe: (on: boolean) => void } = $props();

  let link = $state('');
  let error = $state('');
  let busy = $state(false);
  let dismissedEnd = $state(false);

  async function update(patch: Partial<Settings>) {
    settings = await saveSettings(patch);
  }

  async function start(swipe = false) {
    busy = true;
    onSwipe(swipe);
    // Swiping needs something to play on: YouTube Music, unless Spotify is what this person uses.
    if (swipe && !site && settings.platform !== 'spotify') await toBg({ type: 'openYtMusic', quiet: true });
    await toEngine({ type: swipe ? 'solo' : 'host', ...(site ? { platform: site } : {}) });
    busy = false;
  }

  async function join() {
    const secret = parseLink(link);
    if (!secret) {
      error = t('invalidLink');
      return;
    }
    error = '';
    busy = true;
    onSwipe(false);
    await toEngine({ type: 'join', secret, ...(site ? { platform: site } : {}) });
    busy = false;
  }
</script>

<div class="row" style="padding:12px 12px 0">
  <span class="logo" aria-hidden="true">{@html logo}</span>
  <div class="grow">
    <div style="font-weight:700;font-size:15px">Listen Together</div>
    <div class="small muted">{t('tagline')}</div>
  </div>
  <button class="ghost" title={t('settings')} onclick={onSettings}><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.200" /><path d="M12 3v2.600M12 18.400V21M3 12h2.600M18.400 12H21M5.600 5.600l1.900 1.900M16.500 16.500l1.900 1.900M5.600 18.400l1.900-1.900M16.500 7.500l1.900-1.900" /></svg></button>
</div>

{#if view?.phase === 'ended' && view.endReason && view.endReason !== 'left' && !dismissedEnd}
  <div class="banner bad">
    <span class="grow">{view.endReason === 'kicked' ? t('kicked') : t('ended')}</span>
    <button class="ghost" onclick={() => (dismissedEnd = true)}>{t('ok')}</button>
  </div>
{/if}

<button class="tile go-swipe hero" disabled={busy} onclick={() => start(true)}>
  <span class="deck" aria-hidden="true"><i></i><i></i><i><svg viewBox="0 0 24 24"><path d="M12 20.500C5 15.500 3 12 3 8.700A4.700 4.700 0 0 1 12 6.500a4.700 4.700 0 0 1 9 2.200c0 3.300-2 6.800-9 11.800Z" fill="currentColor" /></svg></i></span>
  <span><strong>{t('swipe')}</strong><small>{t('swipeIntro')}</small></span>
</button>
<button class="tile go-jam" disabled={busy} onclick={() => start()}>
  <span class="waves" aria-hidden="true">{#each [0, 1, 2, 3, 4, 5, 6] as i (i)}<i style="--i:{i}"></i>{/each}</span>
  <span><strong>{t('homeJam')}</strong><small>{t('homeJamText')}</small></span>
</button>

<div class="card col">
  <form class="col" onsubmit={(e) => { e.preventDefault(); void join(); }}>
    <label for="lt-link"><strong>{t('homeJoin')}</strong></label>
    <div class="row"><input id="lt-link" class="grow" placeholder={t('joinPlaceholder')} bind:value={link} /><button type="submit" class="primary" disabled={busy || !link.trim()}>{t('joinJam')}</button></div>
  </form>
  {#if error}<div class="small" style="color:var(--bad)">{error}</div>{/if}
</div>

<div class="card row">
  <label class="muted" for="lt-name">{t('yourName')}</label>
  <input id="lt-name" class="grow plain" value={settings.name} maxlength="40" onchange={(e) => update({ name: e.currentTarget.value.trim() || settings.name })} />
</div>
<p class="small muted note">{t('autoPlatform')}</p>
