import { browser } from 'wxt/browser';
import { cleanSwipe, readCatalog, readSongs, SONGS_URL, type Catalog, type Choices, type Song, type SwipeState } from '@lt/core';

/** What swiping remembers: only on this device, and in EYN Pass when someone connected that (apps/app/src/pass-swipe.ts). */
export const SWIPE_KEY = 'swipe2';

export async function loadSwipe(): Promise<SwipeState> {
  return cleanSwipe((await browser.storage.local.get(SWIPE_KEY))[SWIPE_KEY]);
}
export const saveSwipe = (s: SwipeState) => browser.storage.local.set({ [SWIPE_KEY]: s });
export const choicesOf = (s: SwipeState): Choices => Object.entries(s.seen).map(([id, yes]) => [id, yes === 1]);

let catalog: Promise<Catalog> | null = null;
const get = async (file: string) => {
  const r = await fetch(SONGS_URL + file, { credentials: 'omit' });
  if (!r.ok) throw new Error(String(r.status));
  return r;
};
/** The songs come from MusicBrainz, ListenBrainz and Wikidata (all CC0), in a few files on our own website. */
export function loadCatalog(): Promise<Catalog> {
  catalog ??= Promise.all([get('music.json').then((r) => r.json()), get('music.bin').then((r) => r.arrayBuffer())]).then(([main, vec]) => {
    const c = readCatalog(main, vec);
    if (!c) throw new Error('songs');
    return c;
  });
  catalog.catch(() => { catalog = null; });
  return catalog;
}
/** The long tail, after the first card is there. */
export const loadMore = (): Promise<Song[]> => get('music-more.json').then((r) => r.json()).then(readSongs, () => []);
