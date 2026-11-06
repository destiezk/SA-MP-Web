/**
 * Unit tests for the connect-ws query header (offline, scripted transport):
 * the legacy "SAMP" query header carries the literal target IP, so a hostname
 * target used to emit 0.0.0.0 (galaxy run 1: `SAMP 00 00 00 00 ...`).  The
 * query path now resolves the host to an IPv4 literal first — the same fix
 * raknet/query.ts already has.  Negative first: a silent path still rejects,
 * and an unresolvable name keeps the documented zero-IP fallback.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { queryInfoOverDatagrams } from './connect-ws.js';
import type { WebSocketTransport } from '../raknet/websocket-transport.js';

/** Minimal scripted stand-in for WebSocketTransport: records sends, replies once. */
function scriptedTransport(reply: Uint8Array | null): { transport: WebSocketTransport; sent: Uint8Array[] } {
  const sent: Uint8Array[] = [];
  let listener: ((bytes: Uint8Array) => void) | null = null;
  const transport = {
    onReceive(cb: (bytes: Uint8Array) => void) {
      listener = cb;
      return cb;
    },
    send(bytes: Uint8Array) {
      sent.push(bytes);
      const cb = listener;
      if (reply !== null && cb !== null) cb(reply);
    },
  };
  return { transport: transport as unknown as WebSocketTransport, sent };
}

/** A valid "SAMP" info response: 1/32 players, hostname/mode/language "t"/"g"/"l". */
function infoResponse(ip: [number, number, number, number], port: number): Uint8Array {
  const str = (s: string): number[] => [s.length, 0, 0, 0, ...[...s].map((c) => c.charCodeAt(0))];
  return new Uint8Array([
    0x53, 0x41, 0x4d, 0x50, ...ip,
    port & 0xff, (port >> 8) & 0xff, 0x69, // opcode 'i'
    0, // passworded
    1, 0, // players
    32, 0, // maxPlayers
    ...str('t'), ...str('g'), ...str('l'),
  ]);
}

describe('connect-ws query header: hostname targets must not emit 0.0.0.0', () => {
  test('silent path still rejects after the attempt budget (negative)', async () => {
    const { transport } = scriptedTransport(null);
    await assert.rejects(
      queryInfoOverDatagrams(transport, '127.0.0.1', 7777, { timeoutMs: 60, attempts: 3 }),
      /timed out/,
    );
  });

  test('IPv4 literal target is emitted verbatim in the header', async () => {
    const { transport, sent } = scriptedTransport(infoResponse([127, 0, 0, 1], 7777));
    const info = await queryInfoOverDatagrams(transport, '127.0.0.1', 7777);
    assert.equal(sent.length, 1);
    assert.deepEqual(
      [...sent[0]],
      [0x53, 0x41, 0x4d, 0x50, 127, 0, 0, 1, 0x61, 0x1e, 0x69], // port 7777 LE
      'SAMP magic + literal IP octets + port LE + opcode i',
    );
    assert.equal(info.players, 1);
    assert.equal(info.maxPlayers, 32);
  });

  test('hostname target resolves before the header is built (no 0.0.0.0)', async () => {
    const { transport, sent } = scriptedTransport(infoResponse([127, 0, 0, 1], 7777));
    const info = await queryInfoOverDatagrams(transport, 'localhost', 7777);
    assert.deepEqual(
      [...sent[0].slice(4, 8)],
      [127, 0, 0, 1],
      `header carries the resolved IPv4 (got ${[...sent[0].slice(4, 8)]})`,
    );
    assert.notDeepEqual([...sent[0].slice(4, 8)], [0, 0, 0, 0]);
    assert.equal(info.hostname, 't', 'the parsed response still decodes');
  });

  test('unresolvable hostname keeps the documented zero-IP fallback', async () => {
    const { transport, sent } = scriptedTransport(infoResponse([127, 0, 0, 1], 7777));
    // a space is invalid in a hostname: getaddrinfo fails without DNS traffic
    await queryInfoOverDatagrams(transport, 'definitely not a host', 7777);
    assert.deepEqual([...sent[0].slice(4, 8)], [0, 0, 0, 0], 'failed lookup keeps the zero-IP header');
  });
});
