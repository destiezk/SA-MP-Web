/**
 * Gateway access-control unit tests (pure functions, no sockets):
 * allowlist parsing, blocked ranges, post-resolve target evaluation,
 * origin policy, token comparison, client address, session limiter.
 *
 * Negatives first: every "must be refused" table precedes the happy paths.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AccessConfigError,
  SessionLimiter,
  clientAddress,
  evaluateTarget,
  extractTokenCandidates,
  isBlockedIPv4,
  isLoopbackHost,
  limiterKey,
  normalizeIp,
  originAllowed,
  parseAllowTargets,
  parseAllowedOrigins,
  parseIPv4,
  tokenMatches,
  type LookupFn,
  type TargetPolicy,
} from './access.js';

function throwsConfig(spec: string): void {
  assert.throws(() => parseAllowTargets(spec), AccessConfigError, `must reject ${JSON.stringify(spec)}`);
}

describe('parseIPv4 accepts only canonical dotted-quad', () => {
  test('rejects decimal / octal / hex / short / padded forms', () => {
    for (const s of [
      '', '1', '2130706433', '0x7f000001', '0x7f.0.0.1', '0177.0.0.1', '010.0.0.1', '127.1', '127.0.1', '1.2.3',
      '1.2.3.4.5', '256.0.0.1', '1.2.3.256', '-1.0.0.1', '1.2.3.4 ', ' 1.2.3.4', '1..3.4', '1.2.3.', '+1.2.3.4', '1.2.3.0x4',
      '00.0.0.1', '1e2.0.0.1',
    ]) assert.equal(parseIPv4(s), null, JSON.stringify(s));
  });
  test('accepts canonical', () => {
    assert.equal(parseIPv4('127.0.0.1'), 0x7f000001);
    assert.equal(parseIPv4('0.0.0.0'), 0);
    assert.equal(parseIPv4('255.255.255.255'), 0xffffffff);
    assert.equal(parseIPv4('203.0.113.7'), 0xcb007107);
  });
});

describe('parseAllowTargets (BRIDGE_ALLOW_TARGETS)', () => {
  test('rejects empty / malformed values (fail closed)', () => {
    for (const spec of [
      '', '   ', ',', 'a.example:1,,b.example:2', 'a.example:1,', ',a.example:1',
      '127.0.0.1', 'game.example.com', '*', ':7777', 'game.example.com:', '*:',
    ]) throwsConfig(spec);
  });
  test('rejects bad ports (0, 65536, signs, hex, spaces, floats)', () => {
    for (const p of ['0', '65536', '99999', '-1', '+80', '0x50', '7 7', '77.7', '1e3', '00000000', '123456', 'abc']) {
      throwsConfig(`203.0.113.7:${p}`);
    }
  });
  test('rejects IPv6 and IPv4-mapped forms (the relay sockets are udp4)', () => {
    for (const spec of ['[::1]:7777', '::1:7777', '[::ffff:127.0.0.1]:7777', '::ffff:7f00:1:7777', '[2001:db8::1]:*', 'fe80::1%en0:7777']) {
      throwsConfig(spec);
    }
  });
  test('rejects decimal / octal / hex / short IPv4 spellings in rules', () => {
    for (const host of ['2130706433', '0x7f000001', '0x7f.0.0.1', '0177.0.0.1', '010.0.0.1', '127.1', '1.2.3', '256.0.0.1']) {
      throwsConfig(`${host}:7777`);
    }
  });
  test('rejects malformed CIDR and over-broad prefixes', () => {
    for (const cidr of ['10.0.0.0/33', '10.0.0.0/-1', '10.0.0.0/', '10.0.0.0/8/8', '10.0.0.0/08', '10.0.0.0/x', '10.0.0/8', '10.0.0.0/0', '0.0.0.0/0', '10.0.0.0/7', '/8', '10.0.0.0/8.5']) {
      throwsConfig(`${cidr}:7777`);
    }
  });
  test('rejects bad host names and wildcards other than a bare *', () => {
    for (const host of ['*.example.com', 'ex ample.com', '-bad.com', 'bad-.com', 'host_name', 'a..b', '.example.com', 'exa*mple.com', '**', 'a'.repeat(64) + '.com', 'x'.repeat(254)]) {
      throwsConfig(`${host}:7777`);
    }
  });
  test('rejects a host whose last label is numeric (it must be a canonical IPv4)', () => {
    throwsConfig('game.0x7f:7777');
    throwsConfig('game.123:7777');
  });
  test('reports every bad entry in one error', () => {
    try {
      parseAllowTargets('good.example:7777,bad,203.0.113.7:0');
      assert.fail('expected throw');
    } catch (err) {
      assert.ok(err instanceof AccessConfigError);
      assert.match(err.message, /"bad"/);
      assert.match(err.message, /203\.0\.113\.7:0/);
    }
  });
  test('accepts the documented forms', () => {
    const rules = parseAllowTargets(
      ' game.example.com:7777 , 203.0.113.7:7777,203.0.113.8:* , *:7778,10.0.0.0/8:7777, EXAMPLE.org.:7779 ,*:*',
    );
    assert.equal(rules.length, 7);
    assert.deepEqual(rules[0].host, { kind: 'name', name: 'game.example.com' });
    assert.equal(rules[0].port, 7777);
    assert.deepEqual(rules[1].host, { kind: 'cidr', base: 0xcb007107, bits: 32 });
    assert.equal(rules[2].port, '*');
    assert.deepEqual(rules[3].host, { kind: 'any' });
    assert.deepEqual(rules[4].host, { kind: 'cidr', base: 0x0a000000, bits: 8 });
    assert.deepEqual(rules[5].host, { kind: 'name', name: 'example.org' }, 'case + trailing dot normalized');
    assert.deepEqual(rules[6].host, { kind: 'any' });
    assert.equal(rules[6].port, '*');
  });
  test('masks the CIDR base (10.1.2.3/8 == 10.0.0.0/8)', () => {
    const [r] = parseAllowTargets('10.1.2.3/8:7777');
    assert.deepEqual(r.host, { kind: 'cidr', base: 0x0a000000, bits: 8 });
  });
});

describe('isBlockedIPv4 (loopback / link-local / private / reserved)', () => {
  const blocked = [
    '0.0.0.0', '0.255.255.255', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.254',
    '169.254.169.254', '169.254.0.1', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.168.0.1', '192.168.255.255',
    '198.18.0.1', '198.19.255.255', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
  ];
  const open = [
    '1.1.1.1', '8.8.8.8', '9.255.255.255', '11.0.0.1', '100.63.255.255', '100.128.0.1', '126.255.255.255', '128.0.0.1',
    '169.253.255.255', '169.255.0.1', '172.15.255.255', '172.32.0.1', '192.0.1.1', '192.167.255.255', '192.169.0.1',
    '198.17.255.255', '198.20.0.1', '203.0.113.7', '223.255.255.255',
  ];
  test('blocked set', () => {
    for (const ip of blocked) assert.equal(isBlockedIPv4(parseIPv4(ip)!), true, ip);
  });
  test('boundary neighbours stay open', () => {
    for (const ip of open) assert.equal(isBlockedIPv4(parseIPv4(ip)!), false, ip);
  });
});

describe('normalizeIp / isLoopbackHost / limiterKey (IPv6 + IPv4-mapped)', () => {
  test('IPv4-mapped IPv6 collapses to the embedded IPv4 (both spellings)', () => {
    assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1');
    assert.equal(normalizeIp('::FFFF:7f00:1'), '127.0.0.1');
    assert.equal(normalizeIp('0:0:0:0:0:ffff:0a00:0001'), '10.0.0.1');
    assert.equal(normalizeIp('::ffff:8.8.8.8'), '8.8.8.8');
    assert.equal(normalizeIp('8.8.8.8'), '8.8.8.8');
  });
  test('everything else is not a usable IPv4', () => {
    for (const s of ['::1', '::', '2001:db8::1', 'fe80::1', '::127.0.0.1', '64:ff9b::7f00:1', '::ffff:0:7f00:1', 'garbage', '', '127.1', '2130706433']) {
      assert.equal(normalizeIp(s), null, JSON.stringify(s));
    }
  });
  test('isLoopbackHost', () => {
    for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', '::1', '[::1]']) assert.equal(isLoopbackHost(h), true, h);
    for (const h of ['0.0.0.0', '::', '10.0.0.5', '192.168.1.2', 'example.com', '', '128.0.0.1', '127.0.0.1.evil.com']) assert.equal(isLoopbackHost(h), false, h);
  });
  test('limiterKey: IPv4-mapped folds to IPv4; IPv6 buckets by /64', () => {
    assert.equal(limiterKey('::ffff:203.0.113.7'), '203.0.113.7');
    assert.equal(limiterKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), limiterKey('2001:db8:1:2::1'));
    assert.notEqual(limiterKey('2001:db8:1:2::1'), limiterKey('2001:db8:1:3::1'));
    assert.equal(limiterKey('203.0.113.7'), '203.0.113.7');
  });
});

describe('evaluateTarget with internal blocking OFF (the default): nothing is blocked, only the allowlist applies', () => {
  const never: LookupFn = async () => {
    throw new Error('lookup must not be called');
  };
  const open: TargetPolicy = { allow: null, blockInternal: false };
  test('no allowlist + no blocking: every valid target is accepted (loopback, LAN, link-local, public)', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.10', '169.254.169.254', '172.16.5.5', '100.64.1.1', '203.0.113.7']) {
      assert.deepEqual(await evaluateTarget({ host: ip, port: 7777 }, open, never), { ok: true, address: ip }, ip);
    }
    const lookup: LookupFn = async () => ['192.168.1.5'];
    assert.deepEqual(await evaluateTarget({ host: 'lan.example', port: 7777 }, open, lookup), { ok: true, address: '192.168.1.5' });
  });
  test('allowlist without blocking: listed private targets pass by any rule kind, unlisted are still refused', async () => {
    const p: TargetPolicy = { allow: parseAllowTargets('*:7777,lan.example:7778,127.0.0.1:9000'), blockInternal: false };
    const lookup: LookupFn = async () => ['192.168.1.5'];
    assert.equal((await evaluateTarget({ host: '10.0.0.1', port: 7777 }, p, never)).ok, true, '*:port covers private space when blocking is off');
    assert.equal((await evaluateTarget({ host: 'lan.example', port: 7778 }, p, lookup)).ok, true);
    assert.equal((await evaluateTarget({ host: '127.0.0.1', port: 9000 }, p, never)).ok, true);
    assert.equal((await evaluateTarget({ host: '10.0.0.1', port: 7779 }, p, never)).ok, false);
    assert.equal((await evaluateTarget({ host: 'other.example', port: 7778 }, p, lookup)).ok, false);
  });
});

describe('evaluateTarget with internal blocking ON (BRIDGE_BLOCK_PRIVATE_TARGETS=1): policy is applied AFTER name resolution', () => {
  const never: LookupFn = async () => {
    throw new Error('lookup must not be called');
  };
  const fixed = (map: Record<string, string[]>): LookupFn => async (host) => {
    const hit = map[host];
    if (hit === undefined) throw new Error(`ENOTFOUND ${host}`);
    return hit;
  };
  const noList: TargetPolicy = { allow: null, blockInternal: true };
  const listed = (spec: string): TargetPolicy => ({ allow: parseAllowTargets(spec), blockInternal: true });

  test('internal ranges are refused without an allowlist (blockInternal)', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.16.5.5', '192.168.0.10', '0.0.0.0', '100.64.1.1', '224.0.0.251', '255.255.255.255']) {
      const v = await evaluateTarget({ host: ip, port: 7777 }, noList, never);
      assert.equal(v.ok, false, ip);
    }
  });
  test('a public IPv4 literal passes and is returned as the connect address', async () => {
    const v = await evaluateTarget({ host: '203.0.113.7', port: 7777 }, noList, never);
    assert.deepEqual(v, { ok: true, address: '203.0.113.7' });
  });
  test('numeric spellings of loopback never reach DNS and are refused', async () => {
    for (const host of ['2130706433', '0x7f000001', '0x7f.0.0.1', '0177.0.0.1', '127.1', '1.2.3', '0']) {
      const v = await evaluateTarget({ host, port: 7777 }, noList, never);
      assert.equal(v.ok, false, host);
      assert.equal((v as { kind: string }).kind, 'denied', host);
    }
  });
  test('DNS rebinding: a hostname that resolves to an internal address is refused', async () => {
    const lookup = fixed({ 'evil.example': ['127.0.0.1'], 'metadata.example': ['169.254.169.254'], 'lan.example': ['192.168.1.5'] });
    for (const host of ['evil.example', 'metadata.example', 'lan.example']) {
      assert.equal((await evaluateTarget({ host, port: 7777 }, noList, lookup)).ok, false, host);
      // even an explicit hostname rule must not unlock private space
      assert.equal((await evaluateTarget({ host, port: 7777 }, listed(`${host}:7777`), lookup)).ok, false, `${host} via name rule`);
      // nor a wildcard host rule
      assert.equal((await evaluateTarget({ host, port: 7777 }, listed('*:7777'), lookup)).ok, false, `${host} via *`);
    }
  });
  test('a multi-A answer is refused when ANY record is internal', async () => {
    const lookup = fixed({ 'mixed.example': ['8.8.8.8', '10.0.0.9'] });
    assert.equal((await evaluateTarget({ host: 'mixed.example', port: 7777 }, noList, lookup)).ok, false);
  });
  test('IPv6 / IPv4-mapped answers: unsupported -> refused, mapped loopback -> refused, mapped public -> its IPv4', async () => {
    const lookup = fixed({
      'six.example': ['::1'],
      'mapped-lo.example': ['::ffff:127.0.0.1'],
      'mapped-hex.example': ['::ffff:7f00:1'],
      'mapped-pub.example': ['::ffff:8.8.8.8'],
    });
    assert.equal((await evaluateTarget({ host: 'six.example', port: 1 }, noList, lookup)).ok, false);
    assert.equal((await evaluateTarget({ host: 'mapped-lo.example', port: 1 }, noList, lookup)).ok, false);
    assert.equal((await evaluateTarget({ host: 'mapped-hex.example', port: 1 }, noList, lookup)).ok, false);
    assert.deepEqual(await evaluateTarget({ host: 'mapped-pub.example', port: 1 }, noList, lookup), { ok: true, address: '8.8.8.8' });
  });
  test('unresolvable / empty answers are "unresolvable", not "allowed"', async () => {
    const v1 = await evaluateTarget({ host: 'nxdomain.example', port: 7777 }, noList, fixed({}));
    assert.equal(v1.ok, false);
    assert.equal((v1 as { kind: string }).kind, 'unresolvable');
    const v2 = await evaluateTarget({ host: 'empty.example', port: 7777 }, noList, fixed({ 'empty.example': [] }));
    assert.equal(v2.ok, false);
    assert.equal((v2 as { kind: string }).kind, 'unresolvable');
  });
  test('allowlist: anything not listed is refused (port and host both matter)', async () => {
    const p = listed('203.0.113.7:7777,game.example:7777,198.51.100.0/24:7000');
    const lookup = fixed({ 'game.example': ['203.0.113.50'], 'other.example': ['203.0.113.50'] });
    assert.equal((await evaluateTarget({ host: '203.0.113.7', port: 7778 }, p, lookup)).ok, false, 'wrong port');
    assert.equal((await evaluateTarget({ host: '203.0.113.8', port: 7777 }, p, lookup)).ok, false, 'wrong host');
    assert.equal((await evaluateTarget({ host: 'other.example', port: 7777 }, p, lookup)).ok, false, 'unlisted name');
    assert.equal((await evaluateTarget({ host: 'game.example', port: 7778 }, p, lookup)).ok, false, 'listed name, wrong port');
    assert.equal((await evaluateTarget({ host: '198.51.101.1', port: 7000 }, p, lookup)).ok, false, 'outside CIDR');
    assert.equal((await evaluateTarget({ host: '198.51.100.9', port: 7001 }, p, lookup)).ok, false, 'inside CIDR, wrong port');
  });
  test('an empty allowlist denies everything', async () => {
    const p: TargetPolicy = { allow: [], blockInternal: true };
    assert.equal((await evaluateTarget({ host: '203.0.113.7', port: 7777 }, p, never)).ok, false);
  });
  test('allowlist: listed targets pass; the connect address is the RESOLVED IP', async () => {
    const p = listed('203.0.113.7:7777,game.example:7777,198.51.100.0/24:7000,203.0.113.9:*,*:7790');
    const lookup = fixed({ 'game.example': ['203.0.113.50'], 'any.example': ['203.0.113.60'] });
    assert.deepEqual(await evaluateTarget({ host: '203.0.113.7', port: 7777 }, p, lookup), { ok: true, address: '203.0.113.7' });
    assert.deepEqual(await evaluateTarget({ host: 'GAME.example', port: 7777 }, p, lookup), { ok: true, address: '203.0.113.50' });
    assert.deepEqual(await evaluateTarget({ host: 'game.example.', port: 7777 }, p, lookup), { ok: true, address: '203.0.113.50' });
    assert.equal((await evaluateTarget({ host: '198.51.100.200', port: 7000 }, p, lookup)).ok, true);
    assert.equal((await evaluateTarget({ host: '203.0.113.9', port: 1 }, p, lookup)).ok, true, 'host:*');
    assert.equal((await evaluateTarget({ host: 'any.example', port: 7790 }, p, lookup)).ok, true, '*:port');
  });
  test('an IP/CIDR rule explicitly unlocks internal space; wildcards and names do not', async () => {
    const p = listed('10.0.0.0/8:7777,127.0.0.1:9000');
    assert.equal((await evaluateTarget({ host: '10.2.3.4', port: 7777 }, p, never)).ok, true);
    assert.equal((await evaluateTarget({ host: '10.2.3.4', port: 7778 }, p, never)).ok, false);
    assert.equal((await evaluateTarget({ host: '11.2.3.4', port: 7777 }, p, never)).ok, false);
    assert.equal((await evaluateTarget({ host: '127.0.0.1', port: 9000 }, p, never)).ok, true);
    assert.equal((await evaluateTarget({ host: '127.0.0.2', port: 9000 }, p, never)).ok, false);
    const star = listed('*:*');
    assert.equal((await evaluateTarget({ host: '192.168.0.1', port: 7777 }, star, never)).ok, false, '*:* still blocks internal');
    assert.equal((await evaluateTarget({ host: '203.0.113.7', port: 7777 }, star, never)).ok, true);
  });
  test('a hostname resolving to a CIDR-allowed internal IP is allowed (operator opted in)', async () => {
    const p = listed('10.0.0.0/8:7777');
    const v = await evaluateTarget({ host: 'internal.example', port: 7777 }, p, fixed({ 'internal.example': ['10.9.9.9'] }));
    assert.deepEqual(v, { ok: true, address: '10.9.9.9' });
  });
  test('denial reasons never echo the resolved address (no internal-DNS oracle)', async () => {
    const v = await evaluateTarget({ host: 'lan.example', port: 7777 }, noList, fixed({ 'lan.example': ['192.168.1.5'] }));
    assert.equal(v.ok, false);
    assert.ok(!(v as { reason: string }).reason.includes('192.168'));
  });
});

describe('origin policy (BRIDGE_ALLOWED_ORIGINS)', () => {
  test('rejects bad config: empty, wildcard in public mode, paths, bad schemes, null', () => {
    for (const spec of ['', '  ', ',', 'https://a.example,,https://b.example']) {
      assert.throws(() => parseAllowedOrigins(spec, { publicMode: false }), AccessConfigError, JSON.stringify(spec));
    }
    assert.throws(() => parseAllowedOrigins('*', { publicMode: true }), AccessConfigError);
    assert.throws(() => parseAllowedOrigins('https://a.example,*', { publicMode: true }), AccessConfigError);
    for (const spec of ['a.example', 'ftp://a.example', 'https://a.example/path', 'https://a.example/?x=1', 'https://user@a.example', 'null', 'https://*.example.com', 'https://a.example#frag']) {
      assert.throws(() => parseAllowedOrigins(spec, { publicMode: false }), AccessConfigError, spec);
    }
  });
  test('wildcard is allowed outside public mode', () => {
    const p = parseAllowedOrigins('*', { publicMode: false });
    assert.equal(originAllowed(p, 'https://anything.example'), true);
    assert.equal(originAllowed(p, undefined), true);
  });
  test('exact origin match only; missing Origin refused unless allowMissing', () => {
    const p = parseAllowedOrigins('https://play.example.com, http://localhost:5173,HTTPS://Other.example:443', { publicMode: true });
    assert.equal(originAllowed(p, 'https://play.example.com'), true);
    assert.equal(originAllowed(p, 'http://localhost:5173'), true);
    assert.equal(originAllowed(p, 'https://other.example'), true, 'default port + case normalized');
    for (const o of [
      'https://play.example.com.evil.example', 'https://evil.example/https://play.example.com', 'http://play.example.com', 'https://play.example.com:8443',
      'https://play.example.com/', 'https://play.example.com/x', 'null', '', 'garbage', 'https://sub.play.example.com', 'http://localhost:5174', 'http://localhost',
    ]) assert.equal(originAllowed(p, o), false, JSON.stringify(o));
    assert.equal(originAllowed(p, undefined), false, 'missing Origin');
    const lax = parseAllowedOrigins('https://play.example.com', { publicMode: true, allowMissing: true });
    assert.equal(originAllowed(lax, undefined), true);
    assert.equal(originAllowed(lax, 'https://evil.example'), false);
  });
});

describe('access token (BRIDGE_ACCESS_TOKEN)', () => {
  test('tokenMatches: wrong / empty / prefix / longer / missing are refused', () => {
    const secret = 'correct-horse-battery-staple';
    for (const bad of ['', 'x', 'correct-horse', secret + 'x', secret.toUpperCase(), ' ' + secret, 'a'.repeat(5000)]) {
      assert.equal(tokenMatches(secret, [bad]), false, JSON.stringify(bad.slice(0, 20)));
    }
    assert.equal(tokenMatches(secret, []), false);
    assert.equal(tokenMatches(secret, [null as unknown as string]), false);
    assert.equal(tokenMatches(secret, ['nope', secret]), true, 'any candidate may match');
    assert.equal(tokenMatches(secret, [secret]), true);
  });
  test('extractTokenCandidates: ?token= and Sec-WebSocket-Protocol bridge-token.*', () => {
    const u = (s: string) => new URL(s, 'http://x.invalid');
    assert.deepEqual(extractTokenCandidates(u('/?target=1.2.3.4:7777'), undefined), []);
    assert.deepEqual(extractTokenCandidates(u('/?token=abc&target=1.2.3.4:7777'), undefined), ['abc']);
    assert.deepEqual(extractTokenCandidates(u('/?token=a%20b'), undefined), ['a b']);
    assert.deepEqual(extractTokenCandidates(u('/'), 'samp-bridge, bridge-token.xyz'), ['xyz']);
    assert.deepEqual(extractTokenCandidates(u('/?token=q'), 'bridge-token.xyz'), ['q', 'xyz']);
    assert.deepEqual(extractTokenCandidates(u('/'), 'samp-bridge'), []);
    assert.deepEqual(extractTokenCandidates(u('/?token='), undefined), [''], 'empty token still a candidate (and never matches)');
  });
});

describe('clientAddress', () => {
  test('X-Forwarded-For is ignored unless trustProxy', () => {
    assert.equal(clientAddress('203.0.113.1', '198.51.100.9', false), '203.0.113.1');
  });
  test('trustProxy: the LAST entry (the one the proxy appended) wins; garbage falls back', () => {
    assert.equal(clientAddress('127.0.0.1', '6.6.6.6, 198.51.100.9', true), '198.51.100.9');
    assert.equal(clientAddress('127.0.0.1', ['1.1.1.1', '198.51.100.9'], true), '198.51.100.9');
    assert.equal(clientAddress('127.0.0.1', 'not-an-ip', true), '127.0.0.1');
    assert.equal(clientAddress('127.0.0.1', undefined, true), '127.0.0.1');
    assert.equal(clientAddress('127.0.0.1', '::ffff:198.51.100.9', true), '198.51.100.9');
  });
  test('IPv4-mapped socket address is normalized; missing address is "unknown"', () => {
    assert.equal(clientAddress('::ffff:203.0.113.1', undefined, false), '203.0.113.1');
    assert.equal(clientAddress(undefined, undefined, false), 'unknown');
  });
});

describe('SessionLimiter', () => {
  test('unlimited by default (back-compat)', () => {
    const l = new SessionLimiter({});
    for (let i = 0; i < 1000; i++) {
      assert.equal(l.checkRate('a'), true);
      assert.equal(l.acquire('a').ok, true);
    }
  });
  test('per-IP cap, total cap, release frees the slot (release is idempotent)', () => {
    const l = new SessionLimiter({ maxPerIp: 2, maxTotal: 3 });
    const a1 = l.acquire('a');
    const a2 = l.acquire('a');
    assert.ok(a1.ok && a2.ok);
    const a3 = l.acquire('a');
    assert.deepEqual(a3.ok ? null : a3.reason, 'per-ip');
    const b1 = l.acquire('b');
    assert.ok(b1.ok);
    const c1 = l.acquire('c');
    assert.deepEqual(c1.ok ? null : c1.reason, 'total');
    a1.ok && a1.release();
    a1.ok && a1.release(); // double release must not under-count
    assert.equal(l.counts().total, 2, 'double release counted once');
    assert.equal(l.counts().perIp.get('a'), 1);
    assert.equal(l.acquire('a').ok, true, 'freed per-IP slot reusable');
    assert.equal(l.acquire('a').ok, false, 'back at both caps');
    assert.equal(l.counts().total, 3);
  });
  test('rate limit: sliding window per key, counts attempts, recovers after the window', () => {
    let now = 1_000;
    const l = new SessionLimiter({ rateMax: 3, rateWindowMs: 10_000, now: () => now });
    assert.equal(l.checkRate('a'), true);
    assert.equal(l.checkRate('a'), true);
    assert.equal(l.checkRate('a'), true);
    assert.equal(l.checkRate('a'), false, '4th inside the window');
    assert.equal(l.checkRate('b'), true, 'other key unaffected');
    now += 9_999;
    assert.equal(l.checkRate('a'), false, 'rejected attempts do not extend the window forever but still inside it');
    now += 2;
    assert.equal(l.checkRate('a'), true, 'window slid past the first attempts');
  });
  test('rate table is pruned (no unbounded growth)', () => {
    let now = 0;
    const l = new SessionLimiter({ rateMax: 5, rateWindowMs: 1_000, now: () => now });
    for (let i = 0; i < 2000; i++) l.checkRate(`k${i}`);
    now += 5_000;
    l.checkRate('fresh');
    assert.ok(l.counts().rateKeys <= 2, `rateKeys=${l.counts().rateKeys}`);
  });
});
