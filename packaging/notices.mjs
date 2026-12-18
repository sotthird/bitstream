// Writes the licences of what a release is built from, to standard output.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const found = new Map();

function add(name, version, license, folder) {
  const texts = readdirSync(folder)
    .filter((file) => /^(licen[cs]e|copying|notice)/i.test(file) && statSync(join(folder, file)).isFile())
    .map((file) => readFileSync(join(folder, file), 'utf8').trim());
  found.set(`${name} ${version}`, `${name} ${version} (${license ?? 'see below'})\n\n${texts.join('\n\n')}`);
}

// What the pages bundle: the dependencies, and theirs.
const wanted = Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies);
for (const name of wanted) {
  const folder = join('node_modules', name);
  const info = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
  add(info.name, info.version, info.license, folder);
  wanted.push(...Object.keys(info.dependencies ?? {}).filter((next) => !wanted.includes(next) && !next.startsWith('@types/')));
}

// The crates in the Wi-Fi server and the two wasm modules.
const builds = [
  ['shelf/Cargo.toml', process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu'],
  ['rust/Cargo.toml', 'wasm32-unknown-unknown'],
  ['rust/png/Cargo.toml', 'wasm32-unknown-unknown'],
];
for (const [manifest, target] of builds) {
  const args = ['metadata', '--format-version', '1', '--locked', '--filter-platform', target, '--manifest-path', manifest];
  const out = execFileSync('cargo', args, { maxBuffer: 1 << 26 });
  for (const crate of JSON.parse(out).packages) {
    if (crate.source) add(crate.name, crate.version, crate.license, dirname(crate.manifest_path));
  }
}

console.log('Bitstream includes the following. Node has its own file, node/LICENSE.');
console.log('zxing-wasm contains zxing-cpp (Apache-2.0, https://github.com/zxing-cpp/zxing-cpp).');
console.log([...found.keys()].sort().map((key) => `\n${'='.repeat(78)}\n${found.get(key)}`).join('\n'));
