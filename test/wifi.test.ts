import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { connect, createServer as createHttp2 } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { safeName, wifiHandler, type WifiTransfer } from '../server/wifi';

const KEY = 'a'.repeat(32);
let folder: string;
let server: Server;
let port: number;
const records: WifiTransfer[] = [];

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bitstream-'));
  server = createServer(wifiHandler(folder, KEY, 1000, (t) => records.push(t)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  server.close();
  await rm(folder, { recursive: true, force: true });
});

const url = (path: string, key = KEY) => `http://127.0.0.1:${port}${path}${path.includes('?') ? '&' : '?'}key=${key}`;
const add = (name: string, body: string, size = Buffer.byteLength(body)) =>
  fetch(url(`/files?name=${encodeURIComponent(name)}&size=${size}`), { method: 'POST', body });
const names = async () => ((await (await fetch(url('/files'))).json()) as { name: string }[]).map((f) => f.name).sort();

describe('Wi-Fi shelf', () => {
  it('keeps names inside the folder and short enough', () => {
    expect(safeName('../../etc/passwd')).toBe('__.._etc_passwd');
    expect(safeName('.bashrc')).toBe('_bashrc');
    expect(safeName('')).toBe('file');
    const long = safeName('é'.repeat(300) + '.jpg');
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200);
    expect(long.endsWith('.jpg')).toBe(true);
    expect(safeName(long)).toBe(long);
  });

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

  it('stores and returns a file, without writing over one of the same name', async () => {
    expect((await add('a b.txt', 'first')).status).toBe(201);
    expect(await (await add('a b.txt', 'second')).json()).toEqual({ name: 'a b (2).txt' });
    expect(await names()).toEqual(['a b (2).txt', 'a b.txt']);
    const reply = await fetch(url(`/file?name=${encodeURIComponent('a b.txt')}`));
    expect(await reply.text()).toBe('first');
    expect(reply.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''a%20b.txt");
  });

  it('leaves nothing behind when a file is too large or breaks off', async () => {
    const before = await readdir(folder);
    expect((await add('big', 'x'.repeat(1001))).status).toBe(413);
    await new Promise<void>((resolve) => {
      const broken = request({ port, host: '127.0.0.1', method: 'POST', path: `/files?name=cut&size=500&key=${KEY}`, headers: { 'content-length': 500 } });
      broken.on('error', () => resolve());
      broken.write('only part', () => setTimeout(() => broken.destroy(new Error('cut')), 50));
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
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
    records.length = 0;
    await add('private name.JPG', 'abc');
    await (await fetch(url('/file?name=private%20name.JPG'))).text();
    await add('huge.bin', 'x'.repeat(1001));
    await fetch(url('/files'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(records.map((r) => [r.direction, r.ok, r.fileKind, r.fileBytes, r.movedBytes])).toEqual([
      ['upload', true, 'jpg', 3, 3],
      ['download', true, 'jpg', 3, 3],
      ['upload', false, 'bin', 1001, 0],
    ]);
    expect(JSON.stringify(records)).not.toContain('private');
  });

  it('records the same over HTTP/2, which the HTTPS server speaks', async () => {
    records.length = 0;
    const two = createHttp2(wifiHandler(folder, KEY, 1000, (t) => records.push(t)) as never);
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
    await new Promise((resolve) => setTimeout(resolve, 100));
    client.close();
    two.close();
    expect(records.map((r) => [r.direction, r.ok, r.movedBytes, r.local])).toEqual([
      ['upload', true, 5, true],
      ['download', true, 5, true],
    ]);
  });
});
