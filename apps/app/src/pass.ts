import { Capacitor, registerPlugin } from '@capacitor/core';

/* Talks to the EYN Pass app. Copied from client/web in the eyn-pass repo: change it there. */
export type Want = 'profile' | 'stats' | 'save' | 'restore';
export interface PassStatus { installed: boolean; connected: boolean; profile?: boolean; stats?: boolean; save?: boolean; restore?: boolean; /** This Pass can send invitations to friends. */ invites?: boolean; name: string; img: string }
export interface Login { pub: string; sig: string }
interface Plugin {
  status(): Promise<Omit<PassStatus, 'name' | 'img'> & { me?: string }>;
  connect(o: { request: string }): Promise<{ result: string }>;
  save(o: { key: string; label: string; text: string }): Promise<void>;
  load(o: { key: string }): Promise<{ text: string }>;
  stats(o: { stats: string }): Promise<void>;
  near(): Promise<void>;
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
  /** Tell the Pass that you just met other people, such as in a group. It then looks if friends are online. It does not hear who. */
  near: (): Promise<void> => (Capacitor.isNativePlatform() ? plugin.near().catch(() => {}) : Promise.resolve()),
  open: (): Promise<void> => plugin.open(),
  /**
   * Puts a page on the person's own GitHub. The Pass shows it, asks, and uploads it itself: this app never gets the key.
   * No files = take the page offline. Returns the GitHub name, or null after a no.
   */
  async publish(o: { tool: string; page: string; title: string; files: { path: string; data: string }[] }): Promise<{ owner: string } | null> {
    await plugin.save({ key: 'publish', label: 'Page to publish', text: JSON.stringify(o) });
    const { result } = await plugin.connect({ request: JSON.stringify({ publish: true }) });
    if (!result) return null;
    const r = JSON.parse(result);
    if (typeof r.owner !== 'string') throw new Error(String(r.error || 'Update EYN Pass first'));
    return { owner: r.owner };
  },
  /**
   * Invites friends. The Pass shows them, the person chooses, and it goes from Pass to Pass: this app never learns who they are.
   * Only for apps and links in INVITING (packages/core/src/invitations.ts). Returns how many have it already and how many get it
   * once they are online, or null after a no.
   */
  async invite(o: { title: string; url: string }): Promise<{ sent: number; waiting: number } | null> {
    // An older Pass would take this for a new connection, and forget what this app may do.
    if (!(await plugin.status()).invites) throw new Error('Update EYN Pass first');
    const { result } = await plugin.connect({ request: JSON.stringify({ invite: o }) });
    if (!result) return null;
    const r = JSON.parse(result);
    if (r.error) throw new Error(String(r.error));
    return { sent: Number(r.sent) || 0, waiting: Number(r.waiting) || 0 };
  },
};
