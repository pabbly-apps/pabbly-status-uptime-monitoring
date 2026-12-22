import dns from 'dns/promises';
import net from 'net';

/**
 * Outbound request guard.
 *
 * Every outbound target in this product comes from an admin-supplied field
 * (apis.url, system_settings.webhook_url, google_chat_webhook_url,
 * ha_base_url). Validating that string when it is saved is not enough: the
 * request happens minutes to days later, DNS can change in between, and a
 * redirect can point anywhere. So the check belongs here, immediately before
 * each connection, and again on every redirect hop.
 *
 * Redirects are still followed. They are re-validated rather than refused, so
 * a monitor pointing at a host that legitimately redirects keeps working.
 *
 * No external dependencies, so deploying this needs no npm install.
 */

const MAX_REDIRECTS = 5;
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

const ipv4ToInt = (ip) =>
  ip.split('.').reduce((acc, octet) => (acc << 8 >>> 0) + Number(octet), 0) >>> 0;

// start, prefix length, label
const BLOCKED_V4 = [
  ['0.0.0.0', 8, 'this-network'],
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'carrier-grade NAT'],
  ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local / cloud metadata'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'IETF protocol assignments'],
  ['192.0.2.0', 24, 'documentation'],
  ['192.88.99.0', 24, '6to4 relay anycast'],
  ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'benchmarking'],
  ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'],
  ['224.0.0.0', 4, 'multicast'],
  ['240.0.0.0', 4, 'reserved'],
];

const isBlockedV4 = (ip) => {
  const value = ipv4ToInt(ip);
  for (const [start, bits, label] of BLOCKED_V4) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((value & mask) === (ipv4ToInt(start) & mask)) return label;
  }
  return null;
};

const isBlockedV6 = (ip) => {
  const addr = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];

  // IPv4-mapped addresses must be judged on the embedded v4 address. They have
  // two textual forms and the URL parser rewrites the first into the second:
  //   ::ffff:127.0.0.1  ->  ::ffff:7f00:1
  // so both have to be handled or the hex form walks straight through.
  const dotted = addr.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted && net.isIPv4(dotted[1])) {
    const v4 = isBlockedV4(dotted[1]);
    if (v4) return `${v4} (IPv4-mapped)`;
  }

  const hex = addr.match(/^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    const mapped = [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
    if (net.isIPv4(mapped)) {
      const v4 = isBlockedV4(mapped);
      if (v4) return `${v4} (IPv4-mapped)`;
    }
  }

  if (addr === '::1') return 'loopback';
  if (addr === '::' || addr === '::0') return 'unspecified';
  if (/^f[cd]/.test(addr)) return 'unique local';           // fc00::/7
  if (/^fe[89ab]/.test(addr)) return 'link-local';          // fe80::/10
  if (/^ff/.test(addr)) return 'multicast';                 // ff00::/8
  if (addr.startsWith('2002:')) return '6to4';
  if (addr.startsWith('64:ff9b:')) return 'NAT64';
  return null;
};

const blockedReason = (ip) => {
  if (net.isIPv4(ip)) return isBlockedV4(ip);
  if (net.isIPv6(ip)) return isBlockedV6(ip);
  return 'unrecognised address form';
};

export class BlockedTargetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BlockedTargetError';
    this.blocked = true;
  }
}

/**
 * Throws BlockedTargetError unless every address the hostname resolves to is
 * publicly routable. Fails closed: a parse failure, a DNS failure or an
 * unexpected error all reject.
 */
export const assertPublicTarget = async (urlString) => {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new BlockedTargetError('Target is not a valid URL');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new BlockedTargetError(`Protocol ${parsed.protocol} is not allowed`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');

  // A literal address needs no lookup.
  if (net.isIP(host)) {
    const reason = blockedReason(host);
    if (reason) throw new BlockedTargetError(`Target resolves to a ${reason} address`);
    return parsed;
  }

  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new BlockedTargetError(`Could not resolve ${host}`);
  }

  if (!addresses.length) throw new BlockedTargetError(`Could not resolve ${host}`);

  // Every answer must be acceptable. One bad record is enough to refuse,
  // which also covers a rebinding record that returns both.
  for (const { address } of addresses) {
    const reason = blockedReason(address);
    if (reason) throw new BlockedTargetError(`Target resolves to a ${reason} address`);
  }

  return parsed;
};

/**
 * fetch() that validates the target before connecting and re-validates every
 * redirect hop. Same signature as fetch; `redirect` is managed internally.
 *
 * Note the residual gap this cannot close on its own: the address is checked,
 * then connected to a moment later, so a DNS record that changes in between is
 * still theoretically possible. Closing that fully needs a pinned-IP connector.
 * This removes every bypass that does not require winning that race.
 */
export const safeFetch = async (urlString, options = {}) => {
  let current = urlString;
  let headers = options.headers;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicTarget(current);

    const response = await fetch(current, { ...options, headers, redirect: 'manual' });

    const isRedirect = response.status >= 300 && response.status < 400;
    const location = response.headers.get('location');
    if (!isRedirect || !location) return response;

    if (hop === MAX_REDIRECTS) {
      throw new BlockedTargetError(`Too many redirects (over ${MAX_REDIRECTS})`);
    }

    const next = new URL(location, current);

    // As fetch itself does: credentials meant for one origin stay there.
    if (next.origin !== new URL(current).origin) {
      headers = new Headers(headers);
      ['authorization', 'cookie', 'proxy-authorization'].forEach((name) => headers.delete(name));
    }

    current = next.toString();
  }

  throw new BlockedTargetError('Redirect handling failed');
};
