import { Capacitor } from '@capacitor/core';
import type { Native } from './types';
import { webNative } from './web';

export type * from './types';

let current: Native | null = null;

/** Picks the platform implementation. Call once, before anything uses `native()`. */
export async function loadNative(): Promise<Native> {
  if (window.ltElectron) {
    const { electronNative } = await import('./electron');
    current = await electronNative(window.ltElectron);
  } else if (Capacitor.isNativePlatform()) {
    const { androidNative } = await import('./android');
    current = await androidNative();
  } else current = webNative();
  return current;
}

export function native(): Native {
  if (!current) throw new Error('native not loaded');
  return current;
}
