import { browser } from 'wxt/browser';
import { isCatalog, SONGS_URL, type Catalog, type Taste } from '@lt/core';

/** What swiping remembers: only on this device. */
export interface SwipeState { taste: Taste; seen: string[] }
const KEY = 'swipe';
const SEEN_MAX = 6000;

export async function loadSwipe(): Promise<SwipeState> {
  const v = (await browser.storage.local.get(KEY))[KEY] as SwipeState | undefined;
  return { taste: v?.taste ?? {}, seen: v?.seen ?? [] };
}
export const saveSwipe = (s: SwipeState) => browser.storage.local.set({ [KEY]: { taste: s.taste, seen: s.seen.slice(-SEEN_MAX) } });

let catalog: Promise<Catalog> | null = null;
/** The songs come from Wikidata (CC0), in one file on our own website. */
export function loadCatalog(): Promise<Catalog> {
  catalog ??= fetch(SONGS_URL, { credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((c: unknown) => { if (!isCatalog(c)) throw new Error('songs'); return c; });
  catalog.catch(() => { catalog = null; });
  return catalog;
}
