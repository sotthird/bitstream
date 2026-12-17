/**
 * The Wi-Fi shelf end to end: the Rust program (shelf/, built by npm run build:shelf) behind the
 * server that passes requests on to it (server/shelf.ts). Skipped when it has not been built.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { connect, createServer as createHttp2 } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BINARY, startShelf } from '../server/shelf';

const KEY = 'a'.repeat(32);
const built = existsSync(BINARY);
let folder: string;
let stats: string;
let server: Server;
let port: number;
let shelf: ReturnType<typeof startShelf>;

const url = (path: string, key = KEY) => `http://127.0.0.1:${port}${path}${path.includes('?') ? '&' : '?'}key=${key}`;
const add = (name: string, body: string, size = Buffer.byteLength(body)) =>
  fetch(url(`/files?name=${encodeURIComponent(name)}&size=${size}`), { method: 'POST', body });
const names = async () => ((await (await fetch(url('/files'))).json()) as { name: string }[]).map((f) => f.name).sort();
/** What has been noted about the files that went through, in order. */
const noted = async () => {
  await new Promise((resolve) => setTimeout(resolve, 150));
  const text = await readFile(join(stats, 'transfers.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
};

beforeAll(async () => {
  if (!built) return;
  folder = await mkdtemp(join(tmpdir(), 'bitstream-'));
  stats = await mkdtemp(join(tmpdir(), 'bitstream-stats-'));
  shelf = startShelf({ shared: folder, stats, name: 'Test computer', key: KEY, limit: 1000 });
  server = createServer((req, res) => shelf.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
  await shelf.start(port);
});
afterAll(async () => {
  if (!built) return;
  shelf.stop();
  server.close();
  await rm(folder, { recursive: true, force: true });
  await rm(stats, { recursive: true, force: true });
});

describe.skipIf(!built)('Wi-Fi shelf', () => {
  it('refuses every request without the key', async () => {
    for (const key of ['', 'b'.repeat(32), 'é'.repeat(32)]) {
      expect((await fetch(url('/files', key))).status).toBe(403);
      expect((await fetch(url('/files?name=x', key), { method: 'POST', body: 'x' })).status).toBe(403);
      expect((await fetch(url('/file?name=x', key))).status).toBe(403);
    }
    expect(await readdir(folder)).toEqual([]);
  });

  it('tells the key only to this computer asking by a local name', async () => {
    const ask = (host: string) =>
      new Promise<number>((resolve) => request({ port, host: '127.0.0.1', path: '/key', headers: { host } }, (r) => resolve(r.statusCode!)).end());
    expect(await ask(`localhost:${port}`)).toBe(200);
    expect(await ask('attacker.example')).toBe(403);
  });

  it('does not believe what a device says about who it is', async () => {
    const ask = (headers: Record<string, string>) =>
      new Promise<number>((resolve) => request({ port, host: '127.0.0.1', path: '/key', headers: { host: 'attacker.example', ...headers } }, (r) => resolve(r.statusCode!)).end());
    expect(await ask({ 'x-bitstream-host': 'localhost', 'x-bitstream-remote': '127.0.0.1' })).toBe(403);
    expect(await ask({ 'x-bitstream-secret': 'guess' })).toBe(403);
  });

  it('stores and returns a file, without writing over one of the same name', async () => {
    expect((await add('a b.txt', 'first')).status).toBe(201);
    expect(await (await add('a b.txt', 'second')).json()).toEqual({ name: 'a b (2).txt' });
    expect(await names()).toEqual(['a b (2).txt', 'a b.txt']);
    const reply = await fetch(url(`/file?name=${encodeURIComponent('a b.txt')}`));
    expect(await reply.text()).toBe('first');
    expect(reply.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''a%20b.txt");
    expect(reply.headers.get('content-length')).toBe('5');
  });

  it('leaves nothing behind when a file is too large or breaks off', async () => {
    const before = await readdir(folder);
    expect((await add('big', 'x'.repeat(1001))).status).toBe(413);
    await new Promise<void>((resolve) => {
      const broken = request({ port, host: '127.0.0.1', method: 'POST', path: `/files?name=cut&size=500&key=${KEY}`, headers: { 'content-length': 500 } });
      broken.on('error', () => resolve());
      broken.write('only part', () => setTimeout(() => broken.destroy(new Error('cut')), 50));
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await readdir(folder)).toEqual(before);
  });

  it('refuses a file that arrives empty or short', async () => {
    const before = await readdir(folder);
    expect((await add('empty.mov', '')).status).toBe(400);
    expect((await add('lost.mov', '', 500)).status).toBe(400);
    expect(await readdir(folder)).toEqual(before);
  });

  it('does not reach outside the folder', async () => {
    const outside = join(tmpdir(), `bitstream-secret-${port}`);
    await writeFile(outside, 'secret');
    await symlink(outside, join(folder, 'shortcut'));
    expect(await names()).not.toContain('shortcut');
    for (const name of ['shortcut', `../bitstream-secret-${port}`]) {
      expect((await fetch(url(`/file?name=${encodeURIComponent(name)}`))).status).toBe(404);
    }
    await rm(outside);
  });

  it('records each file that goes through, without its name', async () => {
    const before = (await noted()).length;
    await add('private name.JPG', 'abc');
    await (await fetch(url('/file?name=private%20name.JPG'))).text();
    await add('huge.bin', 'x'.repeat(1001));
    const records = (await noted()).slice(before);
    expect(records.map((r) => [r.direction, r.ok, r.fileKind, r.fileBytes, r.movedBytes, r.route])).toEqual([
      ['upload', true, 'jpg', 3, 3, 'wifi'],
      ['download', true, 'jpg', 3, 3, 'wifi'],
      ['upload', false, 'bin', 1001, 0, 'wifi'],
    ]);
    expect(JSON.stringify(records)).not.toContain('private');
    expect(records[0]!.savedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('records the same over HTTP/2, which the HTTPS server speaks', async () => {
    const before = (await noted()).length;
    const two = createHttp2((req, res) => shelf.handle(req as never, res as never));
    await new Promise<void>((resolve) => two.listen(0, '127.0.0.1', resolve));
    const client = connect(`http://localhost:${(two.address() as { port: number }).port}`);
    const ask = (method: string, path: string, body?: string) =>
      new Promise<void>((resolve) => {
        const stream = client.request({ ':method': method, ':path': `${path}&key=${KEY}`, ...(body && { 'content-length': body.length }) });
        stream.on('end', resolve).resume();
        stream.end(body);
      });
    await ask('POST', '/files?name=two.txt&size=5', 'hello');
    await ask('GET', '/file?name=two.txt');
    const records = (await noted()).slice(before);
    client.close();
    two.close();
    expect(records.map((r) => [r.direction, r.ok, r.movedBytes, r.local])).toEqual([
      ['upload', true, 5, true],
      ['download', true, 5, true],
    ]);
  });

  it('takes several files at once, even with the same name, and keeps every one', async () => {
    const before = (await names()).length;
    const replies = await Promise.all(['one', 'two', 'three', 'four'].map((body) => add('same.bin', body.repeat(50))));
    expect(replies.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const kept = ((await Promise.all(replies.map((r) => r.json()))) as { name: string }[]).map((r) => r.name);
    expect(new Set(kept).size).toBe(4);
    expect((await names()).length).toBe(before + 4);
  });

  it('keeps one slow upload from holding up another', async () => {
    // A is cut off half way and left open; B goes through while it waits.
    const slow = request({ port, host: '127.0.0.1', method: 'POST', path: `/files?name=slow.bin&size=500&key=${KEY}`, headers: { 'content-length': 500 } });
    slow.on('error', () => {});
    slow.write('part');
    const started = Date.now();
    expect((await add('quick.bin', 'quick')).status).toBe(201);
    expect(Date.now() - started).toBeLessThan(1000);
    slow.destroy();
  });
});

describe.skipIf(!built)('Other devices', () => {
  const open = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const post = (path: string, body: unknown) => open(path, { method: 'POST', body: JSON.stringify(body) });
  const ID = 'c'.repeat(32);

  it('lists computers without asking for anything', async () => {
    const reply = await open('/nodes');
    expect(reply.status).toBe(200);
    const { self, others } = (await reply.json()) as { self: { id: string; name: string }; others: unknown[] };
    expect(self.name).toBe('Test computer');
    expect(self.id).toMatch(/^[a-f0-9]{16}$/);
    expect(Array.isArray(others)).toBe(true);
  });

  it('is let in by the person at this computer, then may send what is accepted', async () => {
    // Nothing without a token.
    expect((await open('/files')).status).toBe(403);
    expect((await post('/offers?token=x', { files: [] })).status).toBe(403);
    expect((await post('/connect', { id: 'short', name: 'x' })).status).toBe(400);

    expect(await (await post('/connect', { id: ID, name: 'Phone ABC' })).json()).toEqual({ state: 'pending' });
    // Only this computer, with the key, sees and answers requests.
    expect((await open('/requests')).status).toBe(403);
    expect((await open(`/answer?kind=connect&id=${ID}&accept=1`, { method: 'POST' })).status).toBe(403);
    const waiting = (await (await fetch(url('/requests'))).json()) as { connects: { name: string }[] };
    expect(waiting.connects.map((c) => c.name)).toEqual(['Phone ABC']);
    expect((await fetch(url(`/answer?kind=connect&id=${ID}&accept=1`), { method: 'POST' })).status).toBe(204);

    const { state, token } = (await (await open(`/connect?id=${ID}`)).json()) as { state: string; token: string };
    expect(state).toBe('approved');
    expect((await open(`/files?token=${token}`)).status).toBe(200);

    // Sending: nothing goes in until the offer is accepted, and only what was offered.
    const sendUrl = (offer: string, name = 'hi.txt', size = 5) => `/files?token=${token}&offer=${offer}&name=${name}&size=${size}`;
    const { id: offer } = (await (await post(`/offers?token=${token}`, { files: [{ name: 'hi.txt', size: 5 }] })).json()) as { id: string };
    expect((await open(sendUrl(offer), { method: 'POST', body: 'hello' })).status).toBe(403);
    expect((await fetch(url(`/answer?kind=offer&id=${offer}&accept=1`), { method: 'POST' })).status).toBe(204);
    expect((await open(sendUrl(offer, 'other.txt'), { method: 'POST', body: 'hello' })).status).toBe(403);
    expect((await open(sendUrl('nope'), { method: 'POST', body: 'hello' })).status).toBe(403);
    expect((await open(sendUrl(offer), { method: 'POST', body: 'hello' })).status).toBe(201);
    expect(await names()).toContain('hi.txt');
    // Each accepted file goes once.
    expect((await open(sendUrl(offer), { method: 'POST', body: 'hello' })).status).toBe(403);
  });

  it('can be turned down', async () => {
    const other = 'd'.repeat(32);
    await post('/connect', { id: other, name: 'Nobody' });
    await fetch(url(`/answer?kind=connect&id=${other}&accept=0`), { method: 'POST' });
    expect(await (await open(`/connect?id=${other}`)).json()).toEqual({ state: 'declined' });
  });
});
