import { Capacitor, registerPlugin } from '@capacitor/core';

/* Talks to the EYN Pass app. Copied from client/web in the eyn-pass repo: change it there. */
export type Want = 'profile' | 'stats' | 'save' | 'restore';
export interface PassStatus { installed: boolean; connected: boolean; profile?: boolean; stats?: boolean; save?: boolean; restore?: boolean; name: string; img: string }
export interface Login { pub: string; sig: string }
interface Plugin {
  status(): Promise<Omit<PassStatus, 'name' | 'img'> & { me?: string }>;
  connect(o: { request: string }): Promise<{ result: string }>;
  save(o: { key: string; label: string; text: string }): Promise<void>;
  load(o: { key: string }): Promise<{ text: string }>;
  stats(o: { stats: string }): Promise<void>;
  open(): Promise<void>;
}
const plugin = registerPlugin<Plugin>('EynPass');
const none: PassStatus = { installed: false, connected: false, name: '', img: '' };

export const pass = {
  async status(): Promise<PassStatus> {
    if (!Capacitor.isNativePlatform()) return none;
    try {
      const { me, ...s } = await plugin.status(), who = JSON.parse(me || '{}');
      return { ...s, name: String(who.name ?? '').slice(0, 24), img: /^data:image\/(webp|png|jpeg);base64,[\w+/=]+$/.test(who.img ?? '') ? who.img : '' };
    } catch { return none; }
  },
  /** Opens the Pass and asks. null = the person said no. */
  async connect(want: Want[], login?: { aud: string; nonce: string }): Promise<{ name: string; login: Login | null } | null> {
    const { result } = await plugin.connect({ request: JSON.stringify({ want, ...login }) });
    if (!result) return null;
    const r = JSON.parse(result);
    return { name: String(r.me?.name ?? '').slice(0, 24), login: typeof r.pub === 'string' && typeof r.sig === 'string' ? { pub: r.pub, sig: r.sig } : null };
  },
  save: (data: unknown, label = '', key = 'main'): Promise<void> => plugin.save({ key, label, text: JSON.stringify(data) }),
  load: async <T = unknown>(key = 'main'): Promise<T> => JSON.parse((await plugin.load({ key })).text) as T,
  stats: (list: { id: string; label: string; value: string | number }[]): Promise<void> => plugin.stats({ stats: JSON.stringify(list) }),
  open: (): Promise<void> => plugin.open(),
};
