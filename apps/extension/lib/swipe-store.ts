import { browser } from 'wxt/browser';
import { cleanSwipe, readCatalog, readSongs, SONGS_URL, type Catalog, type Choices, type Song, type SwipeState } from '@lt/core';

/** What swiping remembers: only on this device, and in EYN Pass when someone connected that (apps/app/src/pass-swipe.ts). */
export const SWIPE_KEY = 'swipe2';

export async function loadSwipe(): Promise<SwipeState> {
  return cleanSwipe((await browser.storage.local.get(SWIPE_KEY))[SWIPE_KEY]);
}
export const saveSwipe = (s: SwipeState) => browser.storage.local.set({ [SWIPE_KEY]: s });
export const choicesOf = (s: SwipeState): Choices => Object.entries(s.seen).map(([id, yes]) => [id, yes === 1]);

let made = '';
let catalog: Promise<Catalog> | null = null;
const get = async (file: string, cache: RequestCache = 'default') => {
  const r = await fetch(SONGS_URL + file, { credentials: 'omit', cache });
  if (!r.ok) throw new Error(String(r.status));
  return r;
};
/** The songs come from Wikidata (CC0), in a few files on our own website. */
export function loadCatalog(): Promise<Catalog> {
  catalog ??= get('music.json', 'no-cache').then((r) => r.json()).then(async (main: { made?: unknown }) => {
    // The list is renewed now and then. The other files are asked for with its moment, so they always belong together.
    made = encodeURIComponent(String(main.made ?? ''));
    const c = readCatalog(main, await (await get(`music.bin?v=${made}`)).arrayBuffer());
    if (!c) throw new Error('songs');
    return c;
  });
  catalog.catch(() => { catalog = null; });
  return catalog;
}
/** The long tail, after the first card is there. */
export const loadMore = (): Promise<Song[]> => get(`music-more.json?v=${made}`).then((r) => r.json()).then(readSongs, () => []);
