import { networkInterfaces } from 'node:os';

/** This computer's address on the local network, skipping VPN and container interfaces. */
export function lanAddress(): string {
  const found = Object.entries(networkInterfaces())
    .filter(([name]) => !/^(lo|docker|br-|veth|virbr|tailscale|tun|wg)/.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .find((a) => a.family === 'IPv4' && !a.internal);
  return found?.address ?? '';
}
