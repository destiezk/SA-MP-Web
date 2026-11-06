import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeTransportUrl, createSignalRoom } from './bridge-url.js';

test('bridge URLs reject non-WebSocket schemes', () => {
  assert.throws(() => bridgeTransportUrl('https://bridge.test/relay', 'websocket', 'host:7777'), /ws:\/\//);
});

test('bridge URLs preserve proxy path and query while switching datagram mode', () => {
  const ws = new URL(bridgeTransportUrl('wss://bridge.test/relay?keep=1&signal=old#fragment', 'websocket', 'server.test:7777'));
  assert.equal(ws.pathname, '/relay');
  assert.equal(ws.searchParams.get('keep'), '1');
  assert.equal(ws.searchParams.get('target'), 'server.test:7777');
  assert.equal(ws.searchParams.has('signal'), false);
  assert.equal(ws.hash, '');
  const rtc = new URL(bridgeTransportUrl(ws.href, 'webrtc', 'room-unique'));
  assert.equal(rtc.pathname, '/relay');
  assert.equal(rtc.searchParams.get('keep'), '1');
  assert.equal(rtc.searchParams.get('signal'), 'room-unique');
  assert.equal(rtc.searchParams.has('target'), false);
  assert.equal(new URL(bridgeTransportUrl('ws://localhost:8765/', 'websocket', '127.0.0.1:7777')).pathname, '/');
});

test('signal rooms fail with an actionable error when no secure random source exists', () => {
  assert.throws(() => createSignalRoom({}), /supported browser or an HTTPS origin/);
});

test('signal rooms use UUIDs when available and secure random bytes on LAN origins without randomUUID', () => {
  assert.equal(createSignalRoom({ randomUUID: () => 'unique-uuid' }), 'samp-unique-uuid');
  let calls = 0;
  const random = { getRandomValues: (bytes: Uint8Array): Uint8Array => {
    assert.equal(bytes.length, 16);
    bytes[0] = ++calls;
    return bytes;
  } };
  const first = createSignalRoom(random);
  const second = createSignalRoom(random);
  assert.match(first, /^samp-[0-9a-f]{32}$/);
  assert.match(second, /^samp-[0-9a-f]{32}$/);
  assert.notEqual(first, second);
  assert.ok(first.length <= 64);
});
