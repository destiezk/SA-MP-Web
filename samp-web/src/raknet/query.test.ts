/**
 * SA-MP query tests against a fake responder that implements the open.mp
 * Query wire format (query.cpp): 11-byte header echo + opcode payload.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { queryInfo, queryPing, queryPlayers, queryRules, rawQuery, BASE_QUERY_SIZE } from './query.js';

interface Responder {
  port: number;
  requests: Uint8Array[];
  close(): void;
}

function startResponder(reply: (req: Uint8Array) => Uint8Array | null): Promise<Responder> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const requests: Uint8Array[] = [];
    socket.on('message', (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      const req = new Uint8Array(msg);
      requests.push(req);
      const res = reply(req);
      if (res !== null) socket.send(res, rinfo.port, rinfo.address);
    });
    socket.bind(0, '127.0.0.1', () => {
      resolve({
        port: socket.address().port,
        requests,
        close: () => socket.close(),
      });
    });
  });
}

function echoHeader(req: Uint8Array, opcode: number): Uint8Array {
  return req.slice(0, BASE_QUERY_SIZE).map((b, i) => (i === 10 ? opcode : b));
}

function buildInfoPayload(
  passworded: boolean,
  players: number,
  maxPlayers: number,
  hostname: string,
  gamemode: string,
  language: string,
): Uint8Array {
  const enc = new TextEncoder();
  const hs = enc.encode(hostname);
  const gs = enc.encode(gamemode);
  const ls = enc.encode(language);
  const body = new Uint8Array(1 + 2 + 2 + 4 * 3 + hs.length + gs.length + ls.length);
  const dv = new DataView(body.buffer);
  let off = 0;
  body[off++] = passworded ? 1 : 0;
  dv.setUint16(off, players, true);
  off += 2;
  dv.setUint16(off, maxPlayers, true);
  off += 2;
  for (const s of [hs, gs, ls]) {
    dv.setUint32(off, s.length, true);
    off += 4;
    body.set(s, off);
    off += s.length;
  }
  return body;
}

test('queryInfo parses the open.mp info response and sends an 11-byte header', async () => {
  const res = await startResponder((req) => {
    if (req[10] !== 'i'.charCodeAt(0)) return null;
    const head = echoHeader(req, 'i'.charCodeAt(0));
    const body = buildInfoPayload(true, 42, 100, 'Test Server', 'Roleplay', 'English');
    const out = new Uint8Array(head.length + body.length);
    out.set(head);
    out.set(body, head.length);
    return out;
  });
  try {
    const info = await queryInfo('127.0.0.1', res.port, { timeoutMs: 1500 });
    assert.equal(info.passworded, true);
    assert.equal(info.players, 42);
    assert.equal(info.maxPlayers, 100);
    assert.equal(info.hostname, 'Test Server');
    assert.equal(info.gamemode, 'Roleplay');
    assert.equal(info.language, 'English');

    // request header: "SAMP" + dotted IP + port LE (once!) + opcode
    assert.equal(res.requests.length, 1);
    const req = res.requests[0];
    assert.equal(req.length, 11);
    assert.deepEqual([...req.subarray(0, 4)], [0x53, 0x41, 0x4d, 0x50]);
    assert.deepEqual([...req.subarray(4, 8)], [127, 0, 0, 1]);
    assert.equal(req[8] | (req[9] << 8), res.port);
    assert.equal(req[10], 'i'.charCodeAt(0));
  } finally {
    res.close();
  }
});

test('queryPing echoes the 4-byte nonce', async () => {
  const res = await startResponder((req) => {
    if (req[10] !== 'p'.charCodeAt(0) || req.length !== BASE_QUERY_SIZE + 4) return null;
    return req.slice(); // ping responses echo the whole datagram
  });
  try {
    const rtt = await queryPing('127.0.0.1', res.port, { timeoutMs: 1500 });
    assert.ok(rtt >= 0 && rtt < 1000);
    assert.equal(res.requests[0].length, 15);
  } finally {
    res.close();
  }
});

test('queryPlayers and queryRules parse list payloads', async () => {
  const res = await startResponder((req) => {
    const op = String.fromCharCode(req[10]);
    if (op === 'c') {
      const head = echoHeader(req, req[10]);
      const names = [
        ['Player_One', 7],
        ['Player_Two', 1337],
      ] as const;
      const body = new Uint8Array(2 + names.reduce((a, [n]) => a + 1 + n.length + 4, 0));
      const dv = new DataView(body.buffer);
      let off = 0;
      dv.setUint16(off, names.length, true);
      off += 2;
      for (const [n, score] of names) {
        body[off++] = n.length;
        for (let i = 0; i < n.length; i++) body[off++] = n.charCodeAt(i);
        dv.setInt32(off, score, true);
        off += 4;
      }
      const out = new Uint8Array(head.length + body.length);
      out.set(head);
      out.set(body, head.length);
      return out;
    }
    if (op === 'r') {
      const head = echoHeader(req, req[10]);
      const enc = new TextEncoder();
      const rules: Array<[string, string]> = [
        ['version', '0.3.7-R5'],
        ['weather', '10'],
      ];
      const body = new Uint8Array(2 + rules.reduce((a, [k, v]) => a + 1 + k.length + 1 + v.length, 0));
      const dv = new DataView(body.buffer);
      let off = 0;
      dv.setUint16(off, rules.length, true);
      off += 2;
      for (const [k, v] of rules) {
        body[off++] = k.length;
        for (const c of k) body[off++] = c.charCodeAt(0);
        body[off++] = v.length;
        for (const c of v) body[off++] = c.charCodeAt(0);
      }
      const out = new Uint8Array(head.length + body.length);
      out.set(head);
      out.set(body, head.length);
      return out;
    }
    return null;
  });
  try {
    const players = await queryPlayers('127.0.0.1', res.port, { timeoutMs: 1500 });
    assert.equal(players.length, 2);
    assert.deepEqual(players[0], { name: 'Player_One', score: 7 });
    assert.deepEqual(players[1], { name: 'Player_Two', score: 1337 });

    const rules = await queryRules('127.0.0.1', res.port, { timeoutMs: 1500 });
    assert.deepEqual(rules, { version: '0.3.7-R5', weather: '10' });
  } finally {
    res.close();
  }
});

test('rawQuery retries and then rejects on silence', async () => {
  const blackHole = dgram.createSocket('udp4');
  await new Promise<void>((r) => blackHole.bind(0, '127.0.0.1', () => r()));
  const port = blackHole.address().port;
  try {
    await assert.rejects(rawQuery('127.0.0.1', port, 'i', { timeoutMs: 300, attempts: 2 }), /timed out/);
  } finally {
    blackHole.close();
  }
});

test('queryInfo decodes CP1251 RU hostnames (M6: latin1 rendered them as mojibake)', async () => {
  // "Россия RPG" in CP1251: Р D0, о EE, с F1, с F1, и E8, я FF, then ASCII " RPG".
  const host = new Uint8Array([0xd0, 0xee, 0xf1, 0xf1, 0xe8, 0xff, 0x20, 0x52, 0x50, 0x47]);
  const res = await startResponder((req) => {
    if (req[10] !== 'i'.charCodeAt(0)) return null;
    const head = echoHeader(req, 'i'.charCodeAt(0));
    const body = new Uint8Array(1 + 2 + 2 + 4 + host.length + 4 + 1 + 4 + 2);
    const dv = new DataView(body.buffer);
    let off = 0;
    body[off++] = 0;
    dv.setUint16(off, 5, true);
    off += 2;
    dv.setUint16(off, 50, true);
    off += 2;
    dv.setUint32(off, host.length, true);
    off += 4;
    body.set(host, off);
    off += host.length;
    dv.setUint32(off, 1, true);
    off += 4;
    body[off++] = 0x44; // "D"
    dv.setUint32(off, 2, true);
    off += 4;
    body.set([0x52, 0x55], off); // "RU"
    const out = new Uint8Array(head.length + body.length);
    out.set(head);
    out.set(body, head.length);
    return out;
  });
  try {
    const info = await queryInfo('127.0.0.1', res.port, { timeoutMs: 1500 });
    assert.equal(info.hostname, 'Россия RPG');
    assert.equal(info.gamemode, 'D');
    assert.equal(info.language, 'RU');
  } finally {
    res.close();
  }
});
