/**
 * Stands in for `wxt/browser` (see vite.config.ts): the part of the
 * WebExtension API the extension code uses, backed by the app.
 *
 * - runtime messages: an in-page bus. In the extension, popup, background and
 *   engine are separate contexts; in the app they all live in this one page.
 * - storage.local: localStorage.
 * - identity: the platform's login flow (native().authFlow).
 * - tabs: the embedded players (see ../players.ts).
 */
import { native } from '../native';
import { tabs } from '../players';

export interface Sender {
  tab?: { id: number };
}
type Respond = (value: unknown) => void;
type MessageListener = (msg: unknown, sender: Sender, respond: Respond) => unknown;
type ChangeListener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void;

const messageListeners = new Set<MessageListener>();
const changeListeners = new Set<ChangeListener>();

/**
 * Delivers a message to every listener, like runtime.sendMessage. Resolves
 * with the first response, or undefined when no listener answers (a listener
 * answers by calling `respond`, or returns true to say it will do so later).
 */
export function dispatch(msg: unknown, sender: Sender = {}): Promise<unknown> {
  return new Promise((resolve) => {
    let settled = false;
    const respond: Respond = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    // Asynchronously, like the real API: callers never run listeners re-entrantly.
    queueMicrotask(() => {
      let waiting = false;
      for (const l of [...messageListeners]) {
        try {
          if (l(msg, sender, respond) === true) waiting = true;
        } catch (e) {
          console.error(e);
        }
      }
      if (!waiting) respond(undefined);
    });
  });
}

const PREFIX = 'lt:';

function read(key: string): unknown {
  const raw = localStorage.getItem(PREFIX + key);
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function allKeys(): string[] {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
  }
  return out;
}

function notify(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) {
  if (!Object.keys(changes).length) return;
  for (const l of [...changeListeners]) queueMicrotask(() => l(changes, 'local'));
}

const local = {
  async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    if (keys == null) {
      for (const k of allKeys()) out[k] = read(k);
      return out;
    }
    const defaults = typeof keys === 'object' && !Array.isArray(keys) ? keys : {};
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    for (const k of list) {
      const v = read(k);
      if (v !== undefined) out[k] = v;
      else if (k in defaults) out[k] = defaults[k];
    }
    return out;
  },
  async set(items: Record<string, unknown>): Promise<void> {
    const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
    for (const [k, v] of Object.entries(items)) {
      changes[k] = { oldValue: read(k), newValue: v };
      localStorage.setItem(PREFIX + k, JSON.stringify(v));
    }
    notify(changes);
  },
  async remove(keys: string | string[]): Promise<void> {
    const changes: Record<string, { oldValue?: unknown }> = {};
    for (const k of typeof keys === 'string' ? [keys] : keys) {
      const old = read(k);
      if (old === undefined) continue;
      changes[k] = { oldValue: old };
      localStorage.removeItem(PREFIX + k);
    }
    notify(changes);
  },
};

const noopEvent = { addListener() {}, removeListener() {}, hasListener: () => false };

const shim = {
  runtime: {
    sendMessage: (msg: unknown) => dispatch(msg),
    onMessage: {
      addListener: (l: MessageListener) => void messageListeners.add(l),
      removeListener: (l: MessageListener) => void messageListeners.delete(l),
      hasListener: (l: MessageListener) => messageListeners.has(l),
    },
    getManifest: () => ({ name: 'Listen Together', version: native().version, manifest_version: 3 }),
    getURL: (path: string) => new URL(path.replace(/^\//, ''), location.href).href,
    getContexts: async () => [],
    // App updates come from the app store / installer, not from here.
    onUpdateAvailable: noopEvent,
    reload: () => location.reload(),
  },
  storage: {
    local,
    onChanged: {
      addListener: (l: ChangeListener) => void changeListeners.add(l),
      removeListener: (l: ChangeListener) => void changeListeners.delete(l),
      hasListener: (l: ChangeListener) => changeListeners.has(l),
    },
  },
  identity: {
    getRedirectURL: () => native().redirectUri,
    launchWebAuthFlow: async ({ url }: { url: string; interactive?: boolean }) => (await native().authFlow(url)) ?? undefined,
  },
  tabs,
};

export const browser = shim as unknown as typeof import('wxt/browser').browser;
