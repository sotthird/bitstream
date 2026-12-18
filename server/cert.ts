/**
 * An optional certificate authority of this computer's own. Trusted once on the phone, it ends
 * the browser's warning. It is limited by name constraints to this computer's kind of address
 * (localhost, .local and private network addresses), so its key cannot vouch for a web site.
 * Run `npm run cert` to make it, and `npm run cert -- remove` to delete it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFolder } from './paths.ts';

export const authorityFolder = (): string => join(configFolder(), 'ca');

const PERMITTED = [
  'DNS:localhost', 'DNS:local',
  'IP:127.0.0.0/255.0.0.0', 'IP:10.0.0.0/255.0.0.0', 'IP:172.16.0.0/255.240.0.0', 'IP:192.168.0.0/255.255.0.0',
].map((name) => `permitted;${name}`).join(',');

const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const KEY_TYPE = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
const openssl = (args: string[]) => void execFileSync('openssl', args, { stdio: 'pipe' });

export function createAuthority(folder = authorityFolder()): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  openssl([
    'req', '-x509', ...KEY_TYPE, '-days', '3650', '-keyout', join(folder, 'ca.key'), '-out', join(folder, 'ca.crt'),
    '-subj', `/CN=Bitstream on ${hostname().replace(/[^\w.-]/g, '').slice(0, 40)}`,
    '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
    '-addext', `nameConstraints=critical,${PERMITTED}`,
  ]);
}

/**
 * A fresh certificate for this computer's address, signed by the authority. Null when there is
 * no authority, or the address is not one it may vouch for.
 */
export function issueCertificate(lan: string, folder = authorityFolder()): { key: Buffer; cert: Buffer; ca: Buffer } | null {
  if (!existsSync(join(folder, 'ca.key')) || (lan && !isPrivate(lan))) return null;
  const work = mkdtempSync(join(tmpdir(), 'bitstream-cert-'));
  try {
    const names = ['DNS:localhost', 'IP:127.0.0.1', ...(lan ? [`IP:${lan}`] : [])];
    writeFileSync(join(work, 'ext'), `subjectAltName=${names}\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n`);
    openssl(['req', '-new', ...KEY_TYPE, '-keyout', join(work, 'key'), '-out', join(work, 'csr'), '-subj', '/CN=localhost']);
    // Apple refuses a server certificate that lasts much over a year.
    openssl(['x509', '-req', '-in', join(work, 'csr'), '-CA', join(folder, 'ca.crt'), '-CAkey', join(folder, 'ca.key'),
      '-set_serial', `0x${Date.now().toString(16)}`, '-days', '397', '-extfile', join(work, 'ext'), '-out', join(work, 'crt')]);
    return { key: readFileSync(join(work, 'key')), cert: readFileSync(join(work, 'crt')), ca: readFileSync(join(folder, 'ca.crt')) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The certificate used without an authority. The browser warns about it once; it is kept, so
 * that it does not warn again at every start, and made anew when the address changes.
 */
export function selfSigned(lan: string, folder = join(configFolder(), 'self')): { key: Buffer; cert: Buffer } {
  const [key, cert, made] = [join(folder, 'key'), join(folder, 'crt'), join(folder, 'for')];
  const names = `DNS:localhost,IP:127.0.0.1${lan ? `,IP:${lan}` : ''}`;
  const fresh = existsSync(made) && readFileSync(made, 'utf8') === names && Date.now() - statSync(made).mtimeMs < 300 * 86_400_000;
  if (!fresh) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    openssl(['req', '-x509', ...KEY_TYPE, '-days', '397', '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
      '-addext', `subjectAltName=${names}`, '-addext', 'extendedKeyUsage=serverAuth']);
    writeFileSync(made, names);
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/** What `npm run cert` does: makes the authority, or with "remove" deletes it. */
export function command(argument?: string): void {
  const folder = authorityFolder();
  if (argument === 'remove') {
    rmSync(folder, { recursive: true, force: true });
    console.log('Removed. On the iPhone, also remove the profile in Settings → General → VPN & Device Management.');
  } else {
    if (existsSync(join(folder, 'ca.key'))) console.log(`A certificate authority is already in ${folder}`);
    else createAuthority(folder), console.log(`Made a certificate authority in ${folder}. Keep ca.key private.`);
    console.log(`
To trust it on the iPhone, once:
  1. Start Bitstream, and on the iPhone open https://<this computer>:4173/bitstream-ca.crt in Safari.
  2. Settings → Profile Downloaded → Install.
  3. Settings → General → About → Certificate Trust Settings → turn it on.`);
  }
}
