/**
 * The desktop side of sharing the Spotify connection with the browser extension on the same computer: a small server on
 * 127.0.0.1. The extension's side is lib/app-link.ts.
 *
 * Every program and every extension on this computer can reach that address, so an address or a header proves nothing. The
 * extension makes a key and asks to be linked (POST /lt/pair). The person says yes in a window of the app, and only from then
 * on that key opens /lt/spotify. We keep a hash of it.
 *
 *   POST /lt/pair      { key, code }   202: asking. 409: another question is open. 429: just refused
 *   GET  /lt/spotify                   200: the connection. 401: not linked. 409: still asking
 *   POST /lt/spotify   the connection of the extension
 */
import { createHash } from 'node:crypto';
import http from 'node:http';

export const LINK_PORT = 43821;
/** Origins of browser extensions (Chrome/Edge, Firefox). Web pages can never send these. */
const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i;
/** After a no, we do not ask again for a moment. */
const REFUSED_MS = 30_000;
const MOST_KEYS = 10;
const MOST_CHARS = 64 * 1024;

export interface LinkDeps {
  /** Asks the app page for its Spotify connection ('get') or hands it the extension's ('put'). Undefined: no answer. */
  share(op: 'get' | 'put', body?: unknown): Promise<unknown>;
  /** Asks the person. The extension shows the same code. */
  confirm(code: string): Promise<boolean>;
  /** Hashes of the keys that were allowed, oldest first. */
  keys: { read(): string[]; write(hashes: string[]): void };
}

const hashOf = (key: string) => createHash('sha256').update(key).digest('hex');
const isKey = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);

export function createLinkServer(deps: LinkDeps, port = LINK_PORT): http.Server {
  let asking: string | null = null;
  let refusedAt = -Infinity;

  async function pair(hash: string, code: string) {
    asking = hash;
    try {
      if (await deps.confirm(code)) deps.keys.write([...deps.keys.read().filter((h) => h !== hash), hash].slice(-MOST_KEYS));
      else refusedAt = Date.now();
    } catch {
      refusedAt = Date.now();
    } finally {
      asking = null;
    }
  }

  return http.createServer((req, res) => {
    const origin = req.headers.origin;
    const fromExtension = !origin || EXTENSION_ORIGIN.test(origin);
    const cors: Record<string, string> = origin && fromExtension ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
    const path = (req.url ?? '').split('?')[0];
    const end = (status: number, body?: unknown) => {
      res.writeHead(status, body === undefined ? cors : { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const read = (then: (body: unknown) => void) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => {
        raw += chunk;
        if (raw.length > MOST_CHARS) req.destroy();
      });
      req.on('end', () => {
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          return end(400);
        }
        then(body);
      });
    };

    if (path === '/spotify') return end(204); // the login redirect, should a window ever load it
    if ((path !== '/lt/spotify' && path !== '/lt/pair') || req.headers.host !== `127.0.0.1:${port}` || !fromExtension) return end(404);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'Content-Type, X-Listen-Together',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }
    // A web page cannot add this header without a CORS preflight, which it does not get above.
    const header = req.headers['x-listen-together'];
    if (typeof header !== 'string' || !header) return end(403);

    if (path === '/lt/pair') {
      if (req.method !== 'POST') return end(405);
      return read((body) => {
        const { key, code } = (body ?? {}) as { key?: unknown; code?: unknown };
        if (!isKey(key) || typeof code !== 'string' || !/^\d{4}$/.test(code)) return end(400);
        if (asking) return end(409);
        if (Date.now() - refusedAt < REFUSED_MS) return end(429);
        void pair(hashOf(key), code);
        end(202);
      });
    }

    const hash = isKey(header) ? hashOf(header) : '';
    if (!hash || !deps.keys.read().includes(hash)) return end(hash && hash === asking ? 409 : 401);
    if (req.method === 'GET') return void deps.share('get').then((share) => (share === undefined ? end(503) : end(200, share)));
    if (req.method !== 'POST') return end(405);
    read((body) => void deps.share('put', body).then((applied) => (applied === undefined ? end(503) : end(200, { applied: applied === true }))));
  });
}
