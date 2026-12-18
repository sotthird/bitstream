/**
 * Starts and stops the AirDrop receiver service (airdrop/), which saves into shared/.
 * The server runs as the user: it can only ask systemd for that one service. Receiving
 * takes the computer off Wi-Fi, so only this computer, with the key, may ask.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hasKey, isLocal } from './local.ts';

export const UNIT = 'bitstream-airdrop.service';
/** Keep in step with RuntimeMaxSec in airdrop/install.sh. */
export const LIMIT_SECONDS = 180;

/** How long the receiver waits for an answer before it declines. */
const ASK_SECONDS = 35;

/** An iPhone waiting to be let in. */
export interface AirdropAsk {
  id: string;
  sender: string;
  files: { name: string; size: number }[];
}

export interface AirdropStatus {
  ask?: AirdropAsk;
  state: 'missing' | 'off' | 'starting' | 'on' | 'stopping' | 'failed';
  secondsLeft: number;
}

export interface System {
  systemctl: (args: string[]) => Promise<string>;
  /** Whether the AirDrop network interface is up, so an iPhone can find us. */
  ready: () => boolean;
  /** Microseconds on the clock systemd stamps units with. */
  now: () => number;
}

const run = promisify(execFile);
const linux: System = {
  systemctl: async (args) => (await run('systemctl', args, { timeout: 10_000 })).stdout,
  ready: () => existsSync('/sys/class/net/awdl0'),
  now: () => Number(process.hrtime.bigint() / 1000n),
};

export async function airdropStatus(system: System = linux): Promise<AirdropStatus> {
  const text = await system
    .systemctl(['show', UNIT, '--property=LoadState,ActiveState,Result,ActiveEnterTimestampMonotonic'])
    .catch(() => '');
  const unit = new Map(text.split('\n').map((line) => line.split('=', 2) as [string, string]));
  const off = (state: AirdropStatus['state']): AirdropStatus => ({ state, secondsLeft: 0 });
  if (unit.get('LoadState') !== 'loaded') return off('missing');
  const active = unit.get('ActiveState');
  if (active === 'activating') return off('starting');
  if (active === 'deactivating') return off('stopping');
  // Running out of time is how a session normally ends.
  if (active === 'failed') return off(unit.get('Result') === 'timeout' ? 'off' : 'failed');
  if (active !== 'active') return off('off');
  const ran = (system.now() - Number(unit.get('ActiveEnterTimestampMonotonic'))) / 1e6;
  return { state: system.ready() ? 'on' : 'starting', secondsLeft: Math.max(0, Math.round(LIMIT_SECONDS - ran)) };
}

/** The receiver writes its question into the shelf's hidden .airdrop folder (airdrop/NOTICE.md). */
async function pending(folder: string): Promise<AirdropAsk | undefined> {
  const path = join(folder, '.airdrop', 'request.json');
  try {
    // One left behind by a stopped receiver is no longer a question.
    if (Date.now() - (await stat(path)).mtimeMs > ASK_SECONDS * 1000) return undefined;
    return JSON.parse(await readFile(path, 'utf8')) as AirdropAsk;
  } catch {
    return undefined;
  }
}

/**
 * Handles what is under /api/airdrop/: GET status, POST start, POST stop, POST answer?id=&accept=.
 * `away` says how many seconds connected devices should expect this computer to be off Wi-Fi.
 */
export function airdropHandler(folder: string, key: string, system: System = linux, warnMs = 0) {
  /** When the session last started here runs out, or 0. */
  let awayUntil = 0;
  let leaving = false;

  /** Asked by connected devices, which may still be on the network just before it goes. */
  async function away(): Promise<number> {
    const left = Math.round((awayUntil - Date.now()) / 1000);
    if (left <= 0) return 0;
    // A session ends early when its file has arrived.
    if (!leaving && ['off', 'failed', 'missing'].includes((await airdropStatus(system)).state)) awayUntil = 0;
    return awayUntil ? left : 0;
  }

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://unused');
    const route = `${request.method} ${url.pathname}`;
    const reply = (status: number, body?: unknown) => {
      response.statusCode = status;
      response.setHeader('Cache-Control', 'no-store');
      if (body === undefined) return void response.end();
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(body));
    };
    if (!isLocal(request) || !hasKey(url, key)) return reply(403);
    try {
      if (route === 'GET /status') {
        const status = await airdropStatus(system);
        return reply(200, status.state === 'on' ? { ...status, ask: await pending(folder) } : status);
      }
      if (route === 'POST /answer') {
        const id = url.searchParams.get('id');
        if (!id || id !== (await pending(folder))?.id) return reply(409);
        const choice = url.searchParams.get('accept') === '1' ? 'accept' : 'decline';
        await writeFile(join(folder, '.airdrop', 'answer'), `${id} ${choice}`);
        return reply(204);
      }
      if (route === 'POST /start' || route === 'POST /stop') {
        // Without --no-block the answer would wait for Wi-Fi to come back.
        const verb = url.pathname.slice(1);
        if (verb === 'start') {
          awayUntil = Date.now() + warnMs + LIMIT_SECONDS * 1000;
          leaving = true;
          // Time for connected devices to hear of it while the network is still there.
          await new Promise((resolve) => setTimeout(resolve, warnMs));
        }
        try {
          await system.systemctl([verb, '--no-block', UNIT]);
        } catch (error) {
          awayUntil = 0;
          throw error;
        } finally {
          leaving = false;
        }
        if (verb === 'stop') awayUntil = 0;
        return reply(202);
      }
      reply(404);
    } catch {
      reply(500);
    }
  };
  return Object.assign(handle, { away });
}
