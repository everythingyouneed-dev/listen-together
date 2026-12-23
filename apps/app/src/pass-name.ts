import { saveSettings } from '@/lib/settings';
import { pass } from './pass';

const KEY = 'lt-pass-name';

/**
 * Takes over the name of EYN Pass when it changed there. A name that was typed
 * in this app stays until then.
 */
export async function syncPassName(always = false): Promise<void> {
  const s = await pass.status();
  if (!s.connected || !s.name || (!always && localStorage.getItem(KEY) === s.name)) return;
  localStorage.setItem(KEY, s.name);
  await saveSettings({ name: s.name });
}
