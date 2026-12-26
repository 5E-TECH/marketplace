import { isIPv6 } from 'net';

/**
 * Ochiq forma limiti uchun mijoz tarmog‘i: IPv6 da bitta uy yoki telefonga butun /64 beriladi — manzilni almashtirib limitdan
 * o‘tib bo‘lmasin. IPv4 (`::ffff:1.2.3.4` ham) — manzilning o‘zi.
 */
export function clientNetwork(ip: string | undefined): string {
  if (!ip || !isIPv6(ip)) return ip ?? '';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip
    .split('%')[0]
    .split('::')
    .map((part) => (part ? part.split(':') : []));
  const groups = tail
    ? [
        ...head,
        ...Array<string>(8 - head.length - tail.length).fill('0'),
        ...tail,
      ]
    : head;
  return `${groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':')}::/64`;
}
