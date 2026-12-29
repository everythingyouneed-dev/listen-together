import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { GOOGLE_DOMAINS, hostAllowed } from '../src/hosts';
import { createLinkServer } from '../src/link-server';

describe('sites in the player', () => {
  it('YouTube and Google, and nobody who only looks like them', () => {
    for (const ok of ['https://music.youtube.com/watch?v=x', 'https://accounts.google.com/signin', 'https://accounts.google.be/x', 'https://consent.google.co.uk/', 'https://www.google.com.au/', 'https://fonts.gstatic.com/a']) expect(hostAllowed(ok), ok).toBe(true);
    for (const bad of ['https://google.evil.com/', 'https://accounts.google.evil.com/', 'https://google.com.evil.com/', 'https://evilgoogle.com/', 'https://google.co.evil/', 'http://accounts.google.com/', 'file://youtube.com/share', 'https://youtube.com.evil.com/', 'https://music.youtube.com@evil.com/', 'javascript:1', '']) expect(hostAllowed(bad), bad).toBe(false);
  });
  it('Android has the same list', () => {
    const java = readFileSync(new URL('../../android/android/app/src/main/java/dev/everythingyouneed/listentogether/LtNativePlugin.java', import.meta.url), 'utf8');
    const list = /String GOOGLE_DOMAINS =([\s\S]*?);/.exec(java)![1]!;
    expect([...list.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('')).toBe(GOOGLE_DOMAINS);
  });
});

describe('the link with the extension', () => {
  let server: http.Server | undefined;
  afterEach(() => void server?.close());
  const KEY = 'k'.repeat(43), EXT = 'chrome-extension://abcdef';

  async function start(answer: (code: string) => Promise<boolean>) {
    let hashes: string[] = [], share: unknown = { clientId: 'c', token: { access: 'A', refresh: 'R' }, at: 1 };
    // The Host header names the port, so it has to be known first.
    const free = await new Promise<number>((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)); }); });
    server = createLinkServer({ share: async (op, body) => (op === 'get' ? share : ((share = body), true)), confirm: answer, keys: { read: () => hashes, write: (h) => (hashes = h) } }, free);
    await new Promise<void>((r) => server!.listen(free, '127.0.0.1', r));
    const ask = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
      new Promise<{ status: number; body: string; cors?: string }>((resolve, reject) => {
        const q = http.request({ host: '127.0.0.1', port: free, path, method, headers }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode!, body: d, cors: res.headers['access-control-allow-origin'] })); });
        q.on('error', reject); q.end(body === undefined ? undefined : JSON.stringify(body));
      });
    return { ask, keys: () => hashes, unlink: () => (hashes = []) };
  }
  const tick = () => new Promise((r) => setTimeout(r, 20));

  it('nobody gets the Spotify connection without a yes in the app', async () => {
    const { ask } = await start(async () => true);
    for (const h of [{}, { 'X-Listen-Together': '1' }, { 'X-Listen-Together': '1', Origin: EXT }, { 'X-Listen-Together': KEY, Origin: EXT }, { 'X-Listen-Together': KEY }] as Record<string, string>[])
      for (const m of ['GET', 'POST']) { const r = await ask(m, '/lt/spotify', h, m === 'POST' ? {} : undefined); expect([401, 403]).toContain(r.status); expect(r.body).toBe(''); }
  });
  it('web pages get nothing at all, also not with a good key', async () => {
    const { ask } = await start(async () => true);
    await ask('POST', '/lt/pair', { 'X-Listen-Together': KEY }, { key: KEY, code: '1234' }); await tick();
    for (const Origin of ['https://evil.example', 'null', 'http://127.0.0.1:43821']) { expect(await ask('GET', '/lt/spotify', { Origin, 'X-Listen-Together': KEY })).toEqual({ status: 404, body: '', cors: undefined }); expect((await ask('OPTIONS', '/lt/pair', { Origin })).cors).toBeUndefined(); }
    expect((await ask('GET', '/lt/spotify', { Host: 'evil.example:80', 'X-Listen-Together': KEY })).status).toBe(404);
  });
  it('after a yes that one key works, until it is unlinked', async () => {
    let shown = '', yes!: (v: boolean) => void;
    const { ask, keys, unlink } = await start((code) => { shown = code; return new Promise((r) => (yes = r)); });
    const h = { Origin: EXT, 'X-Listen-Together': KEY };
    expect((await ask('POST', '/lt/pair', h, { key: KEY, code: '4821' })).status).toBe(202); expect(shown).toBe('4821');
    expect((await ask('GET', '/lt/spotify', h)).status).toBe(409);
    // Another one that asks at the same time does not come along.
    expect((await ask('POST', '/lt/pair', h, { key: 'x'.repeat(43), code: '1111' })).status).toBe(409);
    yes(true); await tick();
    expect(JSON.parse((await ask('GET', '/lt/spotify', h)).body).token.refresh).toBe('R');
    expect((await ask('POST', '/lt/spotify', h, { clientId: 'd', token: null, at: 2 })).body).toBe('{"applied":true}');
    expect((await ask('GET', '/lt/spotify', { ...h, 'X-Listen-Together': 'x'.repeat(43) })).status).toBe(401);
    expect(keys().join()).not.toContain(KEY);
    unlink(); expect((await ask('GET', '/lt/spotify', h)).status).toBe(401);
  });
  it('after a no it stays quiet for a moment', async () => {
    let asked = 0; const { ask, keys } = await start(async () => { asked++; return false; });
    await ask('POST', '/lt/pair', { 'X-Listen-Together': KEY }, { key: KEY, code: '1234' }); await tick();
    expect((await ask('POST', '/lt/pair', { 'X-Listen-Together': KEY }, { key: KEY, code: '1234' })).status).toBe(429); expect(asked).toBe(1); expect(keys()).toEqual([]);
    for (const bad of [null, {}, { key: 'short', code: '1234' }, { key: KEY, code: 'abcd' }]) expect((await ask('POST', '/lt/pair', { 'X-Listen-Together': KEY }, bad)).status).toBe(400);
  });
});
