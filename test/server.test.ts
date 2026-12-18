import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createAuthority, issueCertificate } from '../server/cert';
import { terminalQr } from '../server/terminal-qr';

const folder = mkdtempSync(join(tmpdir(), 'bitstream-ca-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('the local certificate authority', () => {
  const verify = (certificate: Buffer) => {
    writeFileSync(join(folder, 'leaf.crt'), certificate);
    return execFileSync('openssl', ['verify', '-CAfile', join(folder, 'ca.crt'), join(folder, 'leaf.crt')], { stdio: 'pipe' }).toString();
  };

  it('vouches for this computer on a private network, and for nothing public', () => {
    expect(issueCertificate('192.168.1.20', folder)).toBeNull();
    createAuthority(folder);
    expect(verify(issueCertificate('192.168.1.20', folder)!.cert)).toContain('OK');
    expect(issueCertificate('8.8.8.8', folder)).toBeNull();
    // Even signed with its key by hand, a web site's name is refused.
    const at = (name: string) => join(folder, name);
    writeFileSync(at('ext'), 'subjectAltName=DNS:example.com\n');
    execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('k'), '-out', at('r'), '-subj', '/CN=x'], { stdio: 'pipe' });
    execFileSync('openssl', ['x509', '-req', '-in', at('r'), '-CA', at('ca.crt'), '-CAkey', at('ca.key'), '-set_serial', '1', '-days', '1', '-extfile', at('ext'), '-out', at('bad')], { stdio: 'pipe' });
    expect(() => execFileSync('openssl', ['verify', '-CAfile', at('ca.crt'), at('bad')], { stdio: 'pipe' })).toThrow();
  });
});

describe('the code in the terminal', () => {
  it('draws two rows of modules to a line', () => {
    const lines = terminalQr({ size: 2, dark: (row, col) => row === col }).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('  ▀▄  ');
  });
});
