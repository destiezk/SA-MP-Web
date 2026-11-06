/**
 * Gateway access control: target allowlist, internal-range blocking, origin
 * allowlist, access token, per-IP/total session caps and a new-session rate
 * limit.  Pure helpers (no sockets) so every rule is unit-testable; server.ts
 * wires them into the WebSocket upgrade path and gateway-config.ts parses the
 * BRIDGE_* environment into them.  Documentation: docs/BRIDGE.md §6.
 *
 * Design rules:
 *   - The target policy is evaluated on the RESOLVED IPv4 address, never on the
 *     string the client sent, and the relay then connects to that exact address
 *     (no second lookup => no DNS-rebinding window).
 *   - Everything here is OPT-IN.  With no allowlist and no internal-range
 *     blocking the gateway relays to any valid target (loopback, LAN, public).
 *   - When internal-range blocking is on (BRIDGE_BLOCK_PRIVATE_TARGETS=1),
 *     loopback / link-local / private / reserved ranges are refused unless an
 *     IP or CIDR allowlist rule names them explicitly.  Hostname rules and the
 *     `*` host wildcard never unlock internal space.
 *   - Configuration errors throw AccessConfigError (fail closed at startup).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import { isIPv6 } from 'node:net';
import type { TargetAddr } from './server.js';

export class AccessConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessConfigError';
  }
}

// ---------------------------------------------------------------------------
// IPv4 / IPv6 helpers
// ---------------------------------------------------------------------------

/** Canonical dotted-quad only (no octal/hex/decimal/short forms, no leading zeros). */
export function parseIPv4(s: string): number | null {
  const m = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(s);
  if (m === null) return null;
  let out = 0;
  for (let i = 1; i <= 4; i++) {
    const octet = Number(m[i]);
    if (octet > 255) return null;
    out = out * 256 + octet;
  }
  return out >>> 0;
}

export function ipv4ToString(n: number): string {
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

function inRange(n: number, base: number, bits: number): boolean {
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((n & mask) >>> 0) === ((base & mask) >>> 0);
}

/** Ranges a public gateway must never reach unless an IP/CIDR rule names them. */
const BLOCKED_RANGES: ReadonlyArray<readonly [base: number, bits: number]> = [
  [0x00000000, 8], // 0.0.0.0/8      "this network"
  [0x0a000000, 8], // 10.0.0.0/8     private
  [0x64400000, 10], // 100.64.0.0/10  CGNAT
  [0x7f000000, 8], // 127.0.0.0/8    loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local (cloud metadata lives here)
  [0xac100000, 12], // 172.16.0.0/12  private
  [0xc0000000, 24], // 192.0.0.0/24   IETF protocol assignments
  [0xc0a80000, 16], // 192.168.0.0/16 private
  [0xc6120000, 15], // 198.18.0.0/15  benchmarking
  [0xe0000000, 4], //  224.0.0.0/4    multicast
  [0xf0000000, 4], //  240.0.0.0/4    reserved + 255.255.255.255 broadcast
];

export function isBlockedIPv4(n: number): boolean {
  return BLOCKED_RANGES.some(([base, bits]) => inRange(n, base, bits));
}

function expandIPv6(input: string): number[] | null {
  let s = input.split('%')[0];
  if (!isIPv6(s)) return null;
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    const v4 = parseIPv4(s.slice(lastColon + 1));
    if (v4 === null) return null;
    s = `${s.slice(0, lastColon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0].split(':');
  const rest = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 1) {
    groups = head;
  } else {
    const fill = 8 - head.length - rest.length;
    if (fill < 0) return null;
    groups = [...head, ...Array<string>(fill).fill('0'), ...rest];
  }
  if (groups.length !== 8) return null;
  const out = groups.map((g) => Number.parseInt(g, 16));
  return out.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? out : null;
}

/**
 * Canonical dotted IPv4 for an address string: plain IPv4 and IPv4-mapped IPv6
 * (`::ffff:a.b.c.d` / `::ffff:xxxx:xxxx`) qualify; every other IPv6 form (and
 * garbage / non-canonical IPv4) returns null.
 */
export function normalizeIp(addr: string): string | null {
  const direct = parseIPv4(addr);
  if (direct !== null) return ipv4ToString(direct);
  const g = expandIPv6(addr);
  if (g === null) return null;
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return ipv4ToString(((g[6] << 16) | g[7]) >>> 0);
  }
  return null;
}

export function isLoopbackHost(host: string): boolean {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h === 'localhost' || h === 'localhost.') return true;
  if (h === '::1') return true;
  const v4 = normalizeIp(h);
  return v4 !== null && inRange(parseIPv4(v4)!, 0x7f000000, 8);
}

/** Rate/limit bucket of a client address: IPv4 as-is, IPv6 by /64. */
export function limiterKey(addr: string): string {
  const v4 = normalizeIp(addr);
  if (v4 !== null) return v4;
  const g = expandIPv6(addr);
  if (g === null) return addr;
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}

// ---------------------------------------------------------------------------
// Target allowlist (BRIDGE_ALLOW_TARGETS)
// ---------------------------------------------------------------------------

export type HostMatcher =
  | { kind: 'any' }
  | { kind: 'name'; name: string }
  | { kind: 'cidr'; base: number; bits: number };

export interface TargetRule {
  host: HostMatcher;
  port: number | '*';
  /** Original text of the entry (trimmed), for diagnostics. */
  text: string;
}

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_LABEL_RE = /^(?:0x[0-9a-f]*|\d+)$/i;

/** Hostnames whose last label is numeric are (ab)used IP spellings (2130706433, 0x7f.1, 127.1). */
function hostLooksNumeric(host: string): boolean {
  const labels = host.split('.');
  return NUMERIC_LABEL_RE.test(labels[labels.length - 1]);
}

function parseRule(raw: string): TargetRule {
  const text = raw.trim();
  if (text === '') throw new Error('empty entry');
  if (text.startsWith('[')) throw new Error('IPv6 is not supported (the relay sockets are udp4)');
  const idx = text.lastIndexOf(':');
  if (idx < 0) throw new Error('missing :port (use :* for any port)');
  const hostPart = text.slice(0, idx);
  const portPart = text.slice(idx + 1);
  if (hostPart.includes(':')) throw new Error('IPv6 / IPv4-mapped literals are not supported');

  let port: number | '*';
  if (portPart === '*') {
    port = '*';
  } else {
    if (!/^[1-9]\d{0,4}$/.test(portPart)) throw new Error(`invalid port "${portPart}" (1-65535 or *)`);
    port = Number(portPart);
    if (port > 65535) throw new Error(`invalid port "${portPart}" (1-65535 or *)`);
  }

  if (hostPart === '') throw new Error('empty host');
  if (hostPart === '*') return { host: { kind: 'any' }, port, text };

  if (hostPart.includes('/')) {
    const parts = hostPart.split('/');
    if (parts.length !== 2) throw new Error('malformed CIDR');
    const base = parseIPv4(parts[0]);
    if (base === null) throw new Error('CIDR base must be a canonical dotted IPv4');
    if (!/^[1-9]\d?$/.test(parts[1])) throw new Error('CIDR prefix must be a number 8-32');
    const bits = Number(parts[1]);
    if (bits < 8 || bits > 32) throw new Error('CIDR prefix must be 8-32 (use *:port for "any public host")');
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    return { host: { kind: 'cidr', base: (base & mask) >>> 0, bits }, port, text };
  }

  const ip = parseIPv4(hostPart);
  if (ip !== null) return { host: { kind: 'cidr', base: ip, bits: 32 }, port, text };

  let name = hostPart.toLowerCase();
  if (name.endsWith('.')) name = name.slice(0, -1);
  if (name === '' || name.length > 253) throw new Error('invalid host name');
  if (hostLooksNumeric(name)) throw new Error('numeric host must be a canonical dotted IPv4 (no decimal/octal/hex/short forms)');
  if (!name.split('.').every((l) => LABEL_RE.test(l))) {
    throw new Error('invalid host name (letters, digits, hyphens; punycode for IDN; wildcards only as a bare *)');
  }
  return { host: { kind: 'name', name }, port, text };
}

/** Parse `host:port,host:*,*:port,10.0.0.0/8:7777,...`; throws AccessConfigError listing every bad entry. */
export function parseAllowTargets(spec: string): TargetRule[] {
  const rules: TargetRule[] = [];
  const errors: string[] = [];
  for (const entry of spec.split(',')) {
    try {
      rules.push(parseRule(entry));
    } catch (err) {
      errors.push(`${JSON.stringify(entry.trim())}: ${(err as Error).message}`);
    }
  }
  if (errors.length > 0) throw new AccessConfigError(`BRIDGE_ALLOW_TARGETS has invalid entries: ${errors.join('; ')}`);
  return rules;
}

// ---------------------------------------------------------------------------
// Target evaluation (after name resolution)
// ---------------------------------------------------------------------------

/** Resolve a hostname to its IPv4 addresses (injectable for tests). */
export type LookupFn = (host: string) => Promise<string[]>;

export function createLookup(timeoutMs = 3000): LookupFn {
  return (host) =>
    new Promise<string[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('dns timeout')), timeoutMs);
      dns.lookup(host, { family: 4, all: true }, (err, addrs) => {
        clearTimeout(timer);
        if (err !== null) reject(err);
        else resolve(addrs.map((a) => a.address));
      });
    });
}

export interface TargetPolicy {
  /** null = no allowlist; [] = deny everything. */
  allow: readonly TargetRule[] | null;
  /** Opt-in: refuse loopback/link-local/private/reserved addresses unless an IP/CIDR rule names them. */
  blockInternal: boolean;
}

export type TargetVerdict =
  | { ok: true; address: string }
  | { ok: false; kind: 'denied' | 'unresolvable'; reason: string };

function portMatches(rule: TargetRule, port: number): boolean {
  return rule.port === '*' || rule.port === port;
}

/**
 * Decide whether the gateway may relay to `target`.  On success `address` is
 * the resolved IPv4 the relay MUST connect to (not the hostname).
 */
export async function evaluateTarget(target: TargetAddr, policy: TargetPolicy, lookup: LookupFn): Promise<TargetVerdict> {
  const denied = (reason: string): TargetVerdict => ({ ok: false, kind: 'denied', reason });
  let host = target.host.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') return denied('empty host');

  const literal = parseIPv4(host);
  if (literal === null && hostLooksNumeric(host)) return denied('non-canonical numeric host');

  let addrs: string[];
  if (literal !== null) {
    addrs = [host];
  } else {
    try {
      addrs = await lookup(host);
    } catch (err) {
      return { ok: false, kind: 'unresolvable', reason: `cannot resolve host (${(err as Error).message})` };
    }
    if (addrs.length === 0) return { ok: false, kind: 'unresolvable', reason: 'host has no IPv4 address' };
  }

  const resolved: number[] = [];
  for (const a of addrs) {
    const norm = normalizeIp(a);
    if (norm === null) return denied('resolved to an unsupported address family');
    resolved.push(parseIPv4(norm)!);
  }

  for (const ip of resolved) {
    const internal = policy.blockInternal && isBlockedIPv4(ip);
    const rules = policy.allow;
    if (rules === null) {
      if (internal) return denied('target resolves to an internal address');
      continue;
    }
    const explicit = rules.some(
      (r) => r.host.kind === 'cidr' && portMatches(r, target.port) && inRange(ip, r.host.base, r.host.bits),
    );
    if (explicit) continue; // an IP/CIDR rule may name internal space on purpose
    if (internal) return denied('target resolves to an internal address');
    const byName = literal === null && rules.some((r) => r.host.kind === 'name' && r.host.name === host && portMatches(r, target.port));
    const byWildcard = rules.some((r) => r.host.kind === 'any' && portMatches(r, target.port));
    if (!byName && !byWildcard) return denied('target not in the allowlist');
  }
  return { ok: true, address: ipv4ToString(resolved[0]) };
}

// ---------------------------------------------------------------------------
// Origin allowlist (BRIDGE_ALLOWED_ORIGINS)
// ---------------------------------------------------------------------------

export interface OriginPolicy {
  any: boolean;
  origins: ReadonlySet<string>;
  allowMissing: boolean;
}

export function parseAllowedOrigins(
  spec: string,
  opts: { publicMode: boolean; allowMissing?: boolean },
): OriginPolicy {
  const origins = new Set<string>();
  const errors: string[] = [];
  let any = false;
  for (const raw of spec.split(',')) {
    const entry = raw.trim();
    if (entry === '') {
      errors.push('empty entry');
      continue;
    }
    if (entry === '*') {
      if (opts.publicMode) errors.push('"*" is not allowed in public mode (list the exact origins of your web pages)');
      else any = true;
      continue;
    }
    try {
      if (entry.includes('*')) throw new Error('wildcards are not supported');
      const url = new URL(entry);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('scheme must be http or https');
      if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') {
        throw new Error('an origin has no path, query, fragment or credentials');
      }
      origins.add(url.origin);
    } catch (err) {
      errors.push(`${JSON.stringify(entry)}: ${(err as Error).message}`);
    }
  }
  if (errors.length > 0) throw new AccessConfigError(`BRIDGE_ALLOWED_ORIGINS is invalid: ${errors.join('; ')}`);
  return { any, origins, allowMissing: opts.allowMissing === true };
}

export function originAllowed(policy: OriginPolicy, header: string | undefined): boolean {
  if (policy.any) return true;
  if (header === undefined) return policy.allowMissing;
  let origin: string;
  try {
    origin = new URL(header).origin;
  } catch {
    return false;
  }
  // a genuine Origin header is already in serialized-origin form; anything
  // else (path, trailing slash, "null") is not a browser talking
  if (origin.toLowerCase() !== header.toLowerCase()) return false;
  return policy.origins.has(origin);
}

// ---------------------------------------------------------------------------
// Access token (BRIDGE_ACCESS_TOKEN)
// ---------------------------------------------------------------------------

export const TOKEN_PROTOCOL_PREFIX = 'bridge-token.';
export const BRIDGE_SUBPROTOCOL = 'samp-bridge';

/** Tokens offered by the client: `?token=` and/or `Sec-WebSocket-Protocol: bridge-token.<token>`. */
export function extractTokenCandidates(url: URL, protocolHeader: string | string[] | undefined): string[] {
  const out: string[] = [];
  const q = url.searchParams.get('token');
  if (q !== null) out.push(q);
  const header = Array.isArray(protocolHeader) ? protocolHeader.join(',') : protocolHeader;
  if (header !== undefined) {
    for (const p of header.split(',')) {
      const proto = p.trim();
      if (proto.startsWith(TOKEN_PROTOCOL_PREFIX)) out.push(proto.slice(TOKEN_PROTOCOL_PREFIX.length));
    }
  }
  return out;
}

function sha256(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

/** Constant-time comparison (digests are fixed length; no early exit over candidates). */
export function tokenMatches(expected: string, candidates: readonly string[]): boolean {
  const want = sha256(expected);
  let ok = false;
  for (const c of candidates) {
    if (typeof c !== 'string') continue;
    if (timingSafeEqual(sha256(c), want)) ok = true;
  }
  return ok;
}

// ---------------------------------------------------------------------------
// Client address
// ---------------------------------------------------------------------------

/**
 * The address limits are keyed on.  Behind a reverse proxy (trustProxy) it is
 * the LAST X-Forwarded-For entry — the one the proxy itself appended; earlier
 * entries are client-controlled.
 */
export function clientAddress(remote: string | undefined, xff: string | string[] | undefined, trustProxy: boolean): string {
  const socketAddr = remote === undefined || remote === '' ? 'unknown' : (normalizeIp(remote) ?? remote);
  if (!trustProxy || xff === undefined) return socketAddr;
  const joined = Array.isArray(xff) ? xff.join(',') : xff;
  const parts = joined.split(',').map((s) => s.trim()).filter((s) => s !== '');
  const last = parts[parts.length - 1];
  if (last === undefined) return socketAddr;
  const norm = normalizeIp(last);
  if (norm !== null) return norm;
  return expandIPv6(last) !== null ? last : socketAddr;
}

// ---------------------------------------------------------------------------
// Session caps + new-session rate limit
// ---------------------------------------------------------------------------

export interface LimiterOptions {
  /** Max concurrent sessions overall (0/undefined = unlimited). */
  maxTotal?: number;
  /** Max concurrent sessions per client key (0/undefined = unlimited). */
  maxPerIp?: number;
  /** Max accepted new sessions per key within rateWindowMs (0/undefined = unlimited). */
  rateMax?: number;
  rateWindowMs?: number;
  now?: () => number;
}

export type AcquireResult =
  | { ok: true; release: () => void }
  | { ok: false; reason: 'per-ip' | 'total' };

export class SessionLimiter {
  private total = 0;
  private readonly perIp = new Map<string, number>();
  private readonly attempts = new Map<string, number[]>();
  private lastPrune = 0;
  private readonly maxTotal: number;
  private readonly maxPerIp: number;
  private readonly rateMax: number;
  private readonly rateWindowMs: number;
  private readonly now: () => number;

  constructor(opts: LimiterOptions) {
    this.maxTotal = opts.maxTotal ?? 0;
    this.maxPerIp = opts.maxPerIp ?? 0;
    this.rateMax = opts.rateMax ?? 0;
    this.rateWindowMs = opts.rateWindowMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  /** Record a new-session attempt; false when the key is over its rate (rejected attempts are not recorded). */
  checkRate(key: string): boolean {
    if (this.rateMax <= 0) return true;
    const now = this.now();
    this.prune(now);
    const cutoff = now - this.rateWindowMs;
    const list = (this.attempts.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length >= this.rateMax) {
      this.attempts.set(key, list);
      return false;
    }
    list.push(now);
    this.attempts.set(key, list);
    return true;
  }

  private prune(now: number): void {
    if (now - this.lastPrune < this.rateWindowMs) return;
    this.lastPrune = now;
    const cutoff = now - this.rateWindowMs;
    for (const [key, list] of this.attempts) {
      if (list.every((t) => t <= cutoff)) this.attempts.delete(key);
    }
  }

  acquire(key: string): AcquireResult {
    if (this.maxTotal > 0 && this.total >= this.maxTotal) return { ok: false, reason: 'total' };
    const n = this.perIp.get(key) ?? 0;
    if (this.maxPerIp > 0 && n >= this.maxPerIp) return { ok: false, reason: 'per-ip' };
    this.total++;
    this.perIp.set(key, n + 1);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.total--;
        const left = (this.perIp.get(key) ?? 1) - 1;
        if (left <= 0) this.perIp.delete(key);
        else this.perIp.set(key, left);
      },
    };
  }

  counts(): { total: number; perIp: ReadonlyMap<string, number>; rateKeys: number } {
    return { total: this.total, perIp: this.perIp, rateKeys: this.attempts.size };
  }
}
