import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { airdropHandler, airdropStatus, UNIT, type System } from '../server/airdrop';

const KEY = 'a'.repeat(32);
let unit = '';
let ready = false;
let calls: string[][] = [];
let server: Server;
let port: number;
let folder: string;

const system: System = {
  systemctl: async (args) => (calls.push(args), args[0] === 'show' ? unit : ''),
  ready: () => ready,
  now: () => 100e6,
};
const show = (load: string, active: string, result = 'success') =>
  `LoadState=${load}\nActiveState=${active}\nResult=${result}\nActiveEnterTimestampMonotonic=${40e6}\n`;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bitstream-'));
  server = createServer(airdropHandler(folder, KEY, system));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  server.close();
  await rm(folder, { recursive: true, force: true });
});
beforeEach(() => {
  calls = [];
  ready = false;
  unit = show('loaded', 'inactive');
});

const ask = (method: string, path: string, host = `localhost:${port}`) =>
  new Promise<number>((resolve) =>
    request({ port, host: '127.0.0.1', method, path, headers: { host } }, (r) => resolve(r.statusCode!)).end(),
  );

describe('AirDrop controls', () => {
  it('reads the state of the service', async () => {
    const state = async (text: string) => ((unit = text), (await airdropStatus(system)).state);
    expect(await state(show('not-found', 'inactive'))).toBe('missing');
    expect(await state('')).toBe('missing');
    expect(await state(show('loaded', 'inactive'))).toBe('off');
    expect(await state(show('loaded', 'active'))).toBe('starting');
    expect(await state(show('loaded', 'deactivating'))).toBe('stopping');
    expect(await state(show('loaded', 'failed', 'timeout'))).toBe('off');
    expect(await state(show('loaded', 'failed', 'exit-code'))).toBe('failed');
    ready = true;
    unit = show('loaded', 'active');
    expect(await airdropStatus(system)).toEqual({ state: 'on', secondsLeft: 120 });
  });

  it('starts and stops only its own service', async () => {
    expect(await ask('POST', `/start?key=${KEY}`)).toBe(202);
    expect(await ask('POST', `/stop?key=${KEY}`)).toBe(202);
    expect(calls).toEqual([
      ['start', '--no-block', UNIT],
      ['stop', '--no-block', UNIT],
    ]);
  });

  it('refuses without the key, from another name, or by GET', async () => {
    expect(await ask('POST', '/start')).toBe(403);
    expect(await ask('POST', `/start?key=${'b'.repeat(32)}`)).toBe(403);
    expect(await ask('POST', `/start?key=${KEY}`, '192.168.1.5:4173')).toBe(403);
    expect(await ask('GET', `/start?key=${KEY}`)).toBe(404);
    expect(calls).toEqual([]);
  });

  it('passes on who is asking and records the answer', async () => {
    const waiting = { id: '12', sender: 'Phone', files: [{ name: 'a.jpg', size: 5 }] };
    await mkdir(join(folder, '.airdrop'), { recursive: true });
    await writeFile(join(folder, '.airdrop', 'request.json'), JSON.stringify(waiting));
    ready = true;
    unit = show('loaded', 'active');
    const status = await new Promise<string>((resolve) =>
      request({ port, host: '127.0.0.1', path: `/status?key=${KEY}`, headers: { host: `localhost:${port}` } }, (r) => {
        let body = '';
        r.on('data', (chunk) => (body += chunk)).on('end', () => resolve(body));
      }).end(),
    );
    expect(JSON.parse(status).ask).toEqual(waiting);
    expect(await ask('POST', `/answer?id=99&accept=1&key=${KEY}`)).toBe(409);
    expect(await ask('POST', `/answer?id=12&accept=1&key=${KEY}`)).toBe(204);
    expect(await readFile(join(folder, '.airdrop', 'answer'), 'utf8')).toBe('12 accept');
  });
});

describe('Telling devices that the computer is leaving', () => {
  it('counts down from a start, and ends with the session or a stop', async () => {
    const handler = airdropHandler(folder, KEY, system);
    const own = createServer(handler);
    await new Promise<void>((resolve) => own.listen(0, '127.0.0.1', resolve));
    const at = (own.address() as { port: number }).port;
    const post = (path: string) =>
      new Promise<number>((resolve) =>
        request({ port: at, host: '127.0.0.1', method: 'POST', path: `${path}?key=${KEY}`, headers: { host: `localhost:${at}` } }, (r) => resolve(r.statusCode!)).end(),
      );
    expect(await handler.away()).toBe(0);
    expect(await post('/start')).toBe(202);
    unit = show('loaded', 'active');
    expect(await handler.away()).toBe(180);
    unit = show('loaded', 'inactive');
    expect(await handler.away()).toBe(0);
    await post('/start');
    await post('/stop');
    expect(await handler.away()).toBe(0);
    own.close();
  });
});
