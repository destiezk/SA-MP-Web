/**
 * Startup configuration matrix for the hardened gateway (pure, no sockets).
 * Negatives first: every invalid / unsafe combination must be refused before
 * any listener exists.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AccessConfigError } from './access.js';
import { buildGatewayConfig } from './gateway-config.js';

const noFiles = (p: string): Buffer => {
  throw new Error(`ENOENT ${p}`);
};
const files = (p: string): Buffer => Buffer.from(`PEM:${p}`);

function refuses(env: Record<string, string>, why: string): void {
  assert.throws(() => buildGatewayConfig(env, files), AccessConfigError, why);
}

describe('invalid values refuse to start', () => {
  test('BRIDGE_PORT', () => {
    for (const v of ['abc', '-1', '65536', '1.5', '0x50', '70000', ' 8 8 ']) refuses({ BRIDGE_PORT: v }, `port ${v}`);
  });
  test('BRIDGE_HOST set but empty', () => refuses({ BRIDGE_HOST: '  ' }, 'empty host'));
  test('numeric limits', () => {
    for (const name of ['BRIDGE_MAX_SESSIONS', 'BRIDGE_MAX_SESSIONS_PER_IP', 'BRIDGE_RATE_MAX', 'BRIDGE_RATE_WINDOW_MS']) {
      for (const v of ['x', '-1', '1.5', '1e3']) refuses({ [name]: v }, `${name}=${v}`);
    }
    refuses({ BRIDGE_RATE_WINDOW_MS: '0' }, 'zero window');
  });
  test('booleans', () => {
    for (const name of ['BRIDGE_PUBLIC', 'BRIDGE_BLOCK_PRIVATE_TARGETS', 'BRIDGE_REQUIRE_ALLOWLIST', 'BRIDGE_TRUST_PROXY', 'BRIDGE_ALLOW_MISSING_ORIGIN', 'BRIDGE_DISABLE_WEBRTC']) {
      refuses({ [name]: 'maybe' }, name);
    }
  });
  test('security settings that are set but empty (unset compose variable) fail closed', () => {
    for (const name of ['BRIDGE_ALLOW_TARGETS', 'BRIDGE_ALLOWED_ORIGINS', 'BRIDGE_ACCESS_TOKEN', 'BRIDGE_TLS_CERT', 'BRIDGE_TLS_KEY']) {
      refuses({ [name]: '' }, `${name} empty`);
      refuses({ [name]: '   ' }, `${name} blank`);
    }
  });
  test('bad allowlist / origin entries', () => {
    refuses({ BRIDGE_ALLOW_TARGETS: '203.0.113.7:0' }, 'port 0');
    refuses({ BRIDGE_ALLOW_TARGETS: '203.0.113.7:65536' }, 'port 65536');
    refuses({ BRIDGE_ALLOW_TARGETS: '2130706433:7777' }, 'decimal IP');
    refuses({ BRIDGE_ALLOW_TARGETS: '[::1]:7777' }, 'IPv6');
    refuses({ BRIDGE_ALLOWED_ORIGINS: 'https://a.example/path' }, 'origin with path');
  });
  test('"*" origin is refused in public mode (non-loopback host or BRIDGE_PUBLIC=1)', () => {
    refuses({ BRIDGE_HOST: '0.0.0.0', BRIDGE_ALLOWED_ORIGINS: '*' }, '0.0.0.0');
    refuses({ BRIDGE_PUBLIC: '1', BRIDGE_ALLOWED_ORIGINS: '*' }, 'BRIDGE_PUBLIC');
    assert.doesNotThrow(() => buildGatewayConfig({ BRIDGE_ALLOWED_ORIGINS: '*' }, files), 'loopback dev may use *');
  });
  test('BRIDGE_REQUIRE_ALLOWLIST=1 without an allowlist refuses (loopback or not)', () => {
    refuses({ BRIDGE_REQUIRE_ALLOWLIST: '1' }, 'loopback');
    refuses({ BRIDGE_REQUIRE_ALLOWLIST: 'true', BRIDGE_HOST: '0.0.0.0' }, 'public');
    assert.doesNotThrow(() => buildGatewayConfig({ BRIDGE_REQUIRE_ALLOWLIST: '1', BRIDGE_ALLOW_TARGETS: '203.0.113.7:7777' }, files));
    assert.doesNotThrow(() => buildGatewayConfig({ BRIDGE_REQUIRE_ALLOWLIST: '0' }, files));
  });
  test('TLS: one of cert/key, unreadable files', () => {
    refuses({ BRIDGE_TLS_CERT: '/c.pem' }, 'cert only');
    refuses({ BRIDGE_TLS_KEY: '/k.pem' }, 'key only');
    assert.throws(() => buildGatewayConfig({ BRIDGE_TLS_CERT: '/c.pem', BRIDGE_TLS_KEY: '/k.pem' }, noFiles), AccessConfigError);
  });
});

describe('effective configuration', () => {
  test('defaults: loopback, nothing set -> legacy unrestricted behaviour, no warnings, no limits', () => {
    const c = buildGatewayConfig({}, files);
    assert.equal(c.options.blockInternalTargets, false);
    assert.equal(c.host, '127.0.0.1');
    assert.equal(c.port, 8765);
    assert.equal(c.publicMode, false);
    assert.deepEqual(c.warnings, []);
    assert.equal(c.options.allowTargets, undefined);
    assert.equal(c.options.allowedOrigins, undefined);
    assert.equal(c.options.accessToken, undefined);
    assert.deepEqual(c.options.limits, { maxSessions: undefined, maxSessionsPerIp: undefined, rateMax: undefined, rateWindowMs: undefined });
    assert.equal(c.disableWebrtc, false);
  });
  test('non-loopback bind without allowlist: exactly ONE warning, nothing else changes (no error, no blocking, no limits)', () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.5', 'gw.internal']) {
      const c = buildGatewayConfig({ BRIDGE_HOST: host }, files);
      assert.equal(c.publicMode, true, host);
      assert.equal(c.warnings.length, 1, host);
      assert.match(c.warnings[0], /BRIDGE_ALLOW_TARGETS is not set/);
      assert.equal(c.options.blockInternalTargets, false, host);
      assert.equal(c.options.accessToken, undefined);
      assert.equal(c.options.allowedOrigins, undefined);
      assert.deepEqual(c.options.limits, { maxSessions: undefined, maxSessionsPerIp: undefined, rateMax: undefined, rateWindowMs: undefined });
    }
  });
  test('an allowlist silences that warning', () => {
    const c = buildGatewayConfig({ BRIDGE_HOST: '0.0.0.0', BRIDGE_ALLOW_TARGETS: '203.0.113.7:7777' }, files);
    assert.deepEqual(c.warnings, []);
  });
  test('BRIDGE_BLOCK_PRIVATE_TARGETS=1 is a separate opt-in', () => {
    assert.equal(buildGatewayConfig({ BRIDGE_BLOCK_PRIVATE_TARGETS: '1' }, files).options.blockInternalTargets, true);
    assert.equal(buildGatewayConfig({ BRIDGE_BLOCK_PRIVATE_TARGETS: '0' }, files).options.blockInternalTargets, false);
    assert.equal(buildGatewayConfig({ BRIDGE_ALLOW_TARGETS: '10.0.0.0/8:7777' }, files).options.blockInternalTargets, false, 'an allowlist alone does not block ranges');
  });
  test('BRIDGE_PUBLIC=1 makes a loopback bind public (reverse-proxy deployment)', () => {
    const c = buildGatewayConfig({ BRIDGE_PUBLIC: '1', BRIDGE_TRUST_PROXY: '1' }, files);
    assert.equal(c.publicMode, true);
    assert.equal(c.options.trustProxy, true);
    assert.equal(c.warnings.length, 1);
    assert.match(c.warnings[0], /BRIDGE_ALLOW_TARGETS is not set/);
  });
  test('limits exist only when set (0 = unlimited), also in public mode', () => {
    const none = buildGatewayConfig({ BRIDGE_PUBLIC: '1' }, files).options.limits;
    assert.deepEqual(none, { maxSessions: undefined, maxSessionsPerIp: undefined, rateMax: undefined, rateWindowMs: undefined });
    const c = buildGatewayConfig({ BRIDGE_PUBLIC: '1', BRIDGE_MAX_SESSIONS: '10', BRIDGE_MAX_SESSIONS_PER_IP: '0', BRIDGE_RATE_MAX: '5', BRIDGE_RATE_WINDOW_MS: '1000' }, files);
    assert.deepEqual(c.options.limits, { maxSessions: 10, maxSessionsPerIp: 0, rateMax: 5, rateWindowMs: 1000 });
  });
  test('a fully configured gateway (WebRTC disabled) has no warnings', () => {
    const c = buildGatewayConfig(
      {
        BRIDGE_HOST: '0.0.0.0',
        BRIDGE_ALLOW_TARGETS: 'game.example.com:7777, 203.0.113.0/24:7778',
        BRIDGE_ALLOWED_ORIGINS: 'https://play.example.com',
        BRIDGE_ACCESS_TOKEN: 'a'.repeat(32),
        BRIDGE_TLS_CERT: '/c.pem',
        BRIDGE_TLS_KEY: '/k.pem',
        BRIDGE_DISABLE_WEBRTC: '1',
      },
      files,
    );
    assert.deepEqual(c.warnings, []);
    assert.equal(c.options.allowTargets?.length, 2);
    assert.deepEqual([...c.options.allowedOrigins!.origins], ['https://play.example.com']);
    assert.equal(c.options.tls?.cert.toString(), 'PEM:/c.pem');
    assert.equal(c.disableWebrtc, true);
  });
  test('weak token, *:* and spoofable proxy header each warn (only when those options are set)', () => {
    const c = buildGatewayConfig(
      { BRIDGE_HOST: '0.0.0.0', BRIDGE_ALLOW_TARGETS: '*:*', BRIDGE_ACCESS_TOKEN: 'short', BRIDGE_TRUST_PROXY: '1' },
      files,
    );
    const all = c.warnings.join('\n');
    assert.match(all, /shorter than 16/);
    assert.match(all, /"\*:\*"/);
    assert.match(all, /spoof X-Forwarded-For/);
  });
  test('the token never appears in warnings or summary', () => {
    const secret = 'S3cr3t-T0ken-value-that-must-not-leak';
    const c = buildGatewayConfig({ BRIDGE_HOST: '0.0.0.0', BRIDGE_ACCESS_TOKEN: secret }, files);
    assert.ok(![...c.warnings, ...c.summary].some((l) => l.includes(secret)));
    assert.equal(c.options.accessToken, secret);
  });
});
