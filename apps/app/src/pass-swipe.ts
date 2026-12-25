import { cleanSwipe, mergeSwipe, sameSwipe, swipeEmpty } from '@lt/core';
import { loadSwipe, saveSwipe, SWIPE_KEY } from '@/lib/swipe-store';
import { pass } from './pass';
import { browser } from './shim/browser';

/**
 * Keeps what someone swiped in EYN Pass. The Pass puts it together with the swipe page of the website (`tellSwipe` in its
 * store) and writes the result in the same place, so we take that back at the start and when the app comes to the front.
 */
const NAME = 'swipe';
let timer = 0;
let last = '';

async function sync(): Promise<void> {
  const s = await pass.status();
  if (!s.connected || !s.save) return;
  let mine = await loadSwipe();
  if (s.restore) {
    const there = await pass.load(NAME).catch(() => null);
    if (there) {
      const theirs = cleanSwipe(there), both = mergeSwipe(theirs, mine);
      if (!sameSwipe(both, mine)) await saveSwipe((mine = both));
      if (sameSwipe(both, theirs)) { last = JSON.stringify(both); return; }
    }
  }
  const text = JSON.stringify(mine), songs = mine.lists.reduce((n, l) => n + l.songs.length, 0);
  if (text === last || swipeEmpty(mine)) return;
  await pass.save(mine, `Swiped: ${songs} ${songs === 1 ? 'song' : 'songs'} kept`, NAME);
  last = text;
}
export function keepSwipe(): void {
  const soon = (ms: number) => { clearTimeout(timer); timer = window.setTimeout(() => void sync().catch(() => { /* next time */ }), ms); };
  browser.storage.onChanged.addListener((changes: Record<string, unknown>) => { if (SWIPE_KEY in changes) soon(4000); });
  document.addEventListener('visibilitychange', () => soon(document.hidden ? 100 : 800));
  soon(1000);
}
