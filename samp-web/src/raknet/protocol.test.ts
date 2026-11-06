import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AckRangeList,
  BitReader,
  BitWriter,
  MessageId,
  OrderingChannel,
  Reliability,
  authResponseFor,
  buildAuthKeyResponse,
  buildNewIncomingConnection,
  buildOpenConnectionRequest,
  deobfuscateDatagram,
  encodeAckDatagram,
  encodeDatagram,
  encodeRpcPayload,
  obfuscateDatagram,
  parseAuthKeyChallenge,
  parseConnectionRequestAccepted,
  parseDatagram,
  parseOpenConnectionCookie,
  parseRpcPayload,
  planSplit,
  splitHeaderBytes,
  type RaknetMessage,
} from './protocol.js';
import { SAMP_AUTH_TABLE, SAMP_DATAGRAM_KEY, SAMP_DATAGRAM_KEY_INV } from './tables.js';

// ---------------------------------------------------------------------------
// bit stream primitives
// ---------------------------------------------------------------------------

test('BitWriter/BitReader roundtrip: bits, u16, u32', () => {
  const w = new BitWriter();
  w.writeBit(true);
  w.writeBit(false);
  w.writeBit(true);
  w.writeUint16(0xcafe);
  w.writeUint32(0x01020304);
  w.writeValueBits(0b101, 3);
  const bytes = w.toBytes();

  const r = new BitReader(bytes);
  assert.equal(r.readBit(), true);
  assert.equal(r.readBit(), false);
  assert.equal(r.readBit(), true);
  assert.equal(r.readUint16(), 0xcafe);
  assert.equal(r.readUint32(), 0x01020304);
  assert.equal(r.readValueBits(3), 0b101);
});

test('single bits fill bytes MSB->LSB (fork Write0/Write1 mirror)', () => {
  // Write1: data[b] |= 0x80 >> (pos & 7) — the fork's 1-bit fields land at
  // physical position 7-(pos&7), i.e. consecutive bools fill each byte from
  // its TOP.  Verified against fork-generated wire bytes.
  const w = new BitWriter();
  w.writeBit(true);
  w.writeBit(false);
  w.writeBit(true);
  const b = w.toBytes();
  assert.equal(b[0], 0b1010_0000);
});

test('sub-byte fields are right-aligned blocks ending at the bool position', () => {
  // WriteBits(v, n, true): the n value bits (LSB-first) end at physical
  // position 7-(pos&7).  writeValueBits(0b1001, 4) at offset 0 -> bits at
  // physical 4..7: v0@4, v3@7 -> 0b1001_0000.
  const w = new BitWriter();
  w.writeValueBits(0b1001, 4);
  assert.equal(w.toBytes()[0], 0b1001_0000);
});

test('compressed u16 roundtrip over interesting values', () => {
  const values = [0, 1, 7, 15, 16, 0x34, 0xff, 0x100, 0x1234, 0x8000, 0xffff - 1, 0xffff];
  for (const v of values) {
    const w = new BitWriter();
    w.writeCompressedUint(v, 16);
    w.writeBit(true); // sentinel after the compressed field
    const r = new BitReader(w.toBytes());
    assert.equal(r.readCompressedUint(16), v, `u16 ${v}`);
    assert.equal(r.readBit(), true);
  }
});

test('compressed u16 encoding matches fork layout (BitStream.cpp)', () => {
  // 0x0007 -> high byte zero ('1'), low nibble zero ('1') + 4 bits -> 6 bits
  let w = new BitWriter();
  w.writeCompressedUint(0x0007, 16);
  assert.equal(w.bitLength, 6);
  let r = new BitReader(w.toBytes());
  assert.equal(r.readBit(), true); // high byte == 0
  assert.equal(r.readBit(), true); // low nibble == 0
  assert.equal(r.readValueBits(4), 7);

  // 0x0034 -> '1' (high byte 0), '0' (low nibble nonzero) + 8 bits -> 10 bits
  w = new BitWriter();
  w.writeCompressedUint(0x0034, 16);
  assert.equal(w.bitLength, 10);
  r = new BitReader(w.toBytes());
  assert.equal(r.readBit(), true);
  assert.equal(r.readBit(), false);
  assert.equal(r.readValueBits(8), 0x34);

  // 0x1234 -> '0' + 16 raw bits (little-endian byte order) -> 17 bits
  w = new BitWriter();
  w.writeCompressedUint(0x1234, 16);
  assert.equal(w.bitLength, 17);
  r = new BitReader(w.toBytes());
  assert.equal(r.readBit(), false);
  assert.equal(r.readValueBits(8), 0x34); // low byte first
  assert.equal(r.readValueBits(8), 0x12);
});

test('compressed u32 roundtrip (splitPacketIndex/Count widths)', () => {
  const values = [0, 1, 2, 3, 15, 255, 256, 65535, 65536, 0x12345678, 0xffffffff];
  for (const v of values) {
    const w = new BitWriter();
    w.writeCompressedUint(v, 32);
    const r = new BitReader(w.toBytes());
    assert.equal(r.readCompressedUint(32), v, `u32 ${v}`);
  }
});

test('byte alignment pads with zero bits', () => {
  const w = new BitWriter();
  w.writeBit(true);
  w.alignToByte();
  w.writeAlignedBytes(new Uint8Array([0xab, 0xcd]));
  const b = w.toBytes();
  assert.deepEqual([...b], [0x80, 0xab, 0xcd]);
});

// ---------------------------------------------------------------------------
// GOLDEN BYTES — captured from the fork itself / the live open.mp 1.5.8 server.
// These pin the exact bit placement the server's ReliabilityLayer expects;
// if these fail, the connected phase breaks against real servers.
// ---------------------------------------------------------------------------

test('golden: ID_CONNECTION_REQUEST datagram matches fork wire bytes', () => {
  // fork ReliabilityLayer output, msg#0 RELIABLE payload [0x0B], verified
  // accepted by the live server (answered with ACK + ID_AUTH_KEY)
  const bytes = encodeDatagram([
    { messageNumber: 0, reliability: Reliability.RELIABLE, data: new Uint8Array([0x0b]) },
  ]);
  assert.deepEqual([...bytes], [0x00, 0x00, 0x43, 0x80, 0x0b]);
});

test('golden: RELIABLE_ORDERED message matches fork bitstream trace', () => {
  // fork BitStream step trace: msgNum=0, rel=RELIABLE_ORDERED(9), channel=2,
  // index=7, dataBitLength=56, payload 1E 7F 00 00 01 1E 61
  const bytes = encodeDatagram([
    {
      messageNumber: 0,
      reliability: Reliability.RELIABLE_ORDERED,
      orderingChannel: 2,
      orderingIndex: 7,
      data: new Uint8Array([0x1e, 0x7f, 0x00, 0x00, 0x01, 0x1e, 0x61]),
    },
  ]);
  assert.deepEqual([...bytes], [0x00, 0x00, 0x48, 0x81, 0xc0, 0x11, 0xc0, 0x1e, 0x7f, 0x00, 0x00, 0x01, 0x1e, 0x61]);
});

test('golden: standalone ACK datagram for range [0,0] matches the live server', () => {
  // captured from the live open.mp 1.5.8 server acknowledging message 0
  const l = new AckRangeList();
  l.insert(0);
  assert.deepEqual([...encodeAckDatagram(l)], [0xe3, 0x00, 0x00]);
});

test('golden: parse the live server ID_AUTH_KEY challenge datagram', () => {
  const bytes = new Uint8Array([
    0x00, 0x00, 0x42, 0x90, 0x0c, 0x10, 0x34, 0x37, 0x35, 0x31, 0x34, 0x46, 0x33, 0x42, 0x36,
    0x30, 0x34, 0x34, 0x31, 0x42, 0x42, 0x00,
  ]);
  const d = parseDatagram(bytes);
  assert.equal(d.ackRanges, null);
  assert.equal(d.messages.length, 1);
  const m = d.messages[0];
  assert.equal(m.messageNumber, 0);
  assert.equal(m.reliability, Reliability.RELIABLE);
  assert.equal(String.fromCharCode(...m.data.subarray(0, 2)), '\x0c\x10');
  const challenge = parseAuthKeyChallenge(m.data)!;
  assert.equal(challenge.send, '47514F3B60441BB');
});

test('golden: parse live server datagram with 1-byte static data + keepalive', () => {
  // [hasAcks=0][UNRELIABLE ping 5B][RELIABLE '29' static-data 1B][RELIABLE '17' 1B]
  const bytes = new Uint8Array([
    0x01, 0x00, 0x32, 0x28, 0x06, 0x4d, 0xf2, 0x31, 0x00, 0x03, 0x00, 0x87, 0x00, 0x29, 0x04,
    0x00, 0x87, 0x00, 0x17,
  ]);
  const d = parseDatagram(bytes);
  assert.deepEqual(
    d.messages.map((m) => [m.messageNumber, m.reliability, ...m.data]),
    [
      [2, Reliability.UNRELIABLE, 0x06, 0x4d, 0xf2, 0x31, 0x00],
      [3, Reliability.RELIABLE, 0x29],
      [4, Reliability.RELIABLE, 0x17],
    ],
  );
});

test('message data lengths may be non-byte multiples (RPC bodies)', () => {
  // live capture: a RELIABLE_ORDERED ch2 message whose dataBitLength is 60
  const bytes = new Uint8Array([0x03, 0x00, 0x48, 0x80, 0x00, 0x11, 0xe0, 0x14, 0x3c, 0xe2, 0x08, 0xc2, 0x55, 0x90, 0x00]);
  const d = parseDatagram(bytes);
  assert.equal(d.messages.length, 1);
  assert.equal(d.messages[0].data.length, 8); // ceil(60/8)
  assert.equal(d.messages[0].data[0], 0x14);
});

test('golden: RPC envelope encode + parse (RakPeer.cpp HandleRPCPacket format)', () => {
  const body = new Uint8Array([0xd9, 0x0f, 0x00, 0x00]);
  const env = encodeRpcPayload(25, body);
  assert.equal(env[0], 0x14); // ID_RPC
  assert.equal(env[1], 25); // rpcId
  // server-visible parse: rpcId + WriteCompressed u32 bitCount + raw body bits
  const parsed = parseRpcPayload(env.subarray(1))!;
  assert.equal(parsed.rpcId, 25);
  assert.deepEqual([...parsed.body], [...body]);

  // live capture: PlayerInit (139) envelope header — bitCount 2155 (not a
  // byte multiple!) must parse with a 270-byte body
  const live = new Uint8Array([0x8b, 0xcd, 0x61, 0x0c, 0x00, 0x00, 0x90, 0x86, 0x00, 0x00, 0x8c, 0x42, 0x00, 0x20]);
  const r = new BitReader(live);
  assert.equal(r.readValueBits(8), 139);
  assert.equal(r.readCompressedUint(32), 2155);
});

test('RPC body tails preserve ReadBits(..., false) alignment for every partial byte', () => {
  for (let tailBits = 1; tailBits < 8; tailBits++) {
    const w = new BitWriter();
    w.writeValueBits(84, 8);
    w.writeCompressedUint(8 + tailBits, 32);
    w.writeValueBits(0x35, 8);
    const tail = (1 << tailBits) - 1;
    w.writeValueBits(tail, tailBits);
    assert.deepEqual(parseRpcPayload(w.toBytes()), {
      rpcId: 84,
      body: new Uint8Array([0x35, tail << (8 - tailBits)]),
    });
  }
});

test('RPC parser rejects a declared partial body longer than the available payload', () => {
  const w = new BitWriter();
  w.writeValueBits(84, 8);
  w.writeCompressedUint(31, 32);
  w.writeValueBits(0x35, 8);
  assert.equal(parseRpcPayload(w.toBytes()), null);
});

// ---------------------------------------------------------------------------
// message + datagram framing
// ---------------------------------------------------------------------------

function msg(n: Partial<RaknetMessage> & { messageNumber: number }): RaknetMessage {
  return { reliability: Reliability.RELIABLE_ORDERED, data: new Uint8Array([1, 2, 3]), ...n } as RaknetMessage;
}

test('message header roundtrip: plain reliable', () => {
  const m = msg({ messageNumber: 42, reliability: Reliability.RELIABLE, data: new Uint8Array([11, 0xaa]) });
  const bytes = encodeDatagram([m]);
  const d = parseDatagram(bytes);
  assert.equal(d.ackRanges, null);
  assert.equal(d.messages.length, 1);
  const out = d.messages[0];
  assert.equal(out.messageNumber, 42);
  assert.equal(out.reliability, Reliability.RELIABLE);
  assert.equal(out.split, undefined);
  assert.deepEqual([...out.data], [11, 0xaa]);
});

test('message header roundtrip: ordered with channel + index', () => {
  const m = msg({
    messageNumber: 7,
    reliability: Reliability.RELIABLE_ORDERED,
    orderingChannel: OrderingChannel.SyncRPC,
    orderingIndex: 513,
    data: new Uint8Array(4).fill(0xee),
  });
  const d = parseDatagram(encodeDatagram([m]));
  const out = d.messages[0];
  assert.equal(out.reliability, Reliability.RELIABLE_ORDERED);
  assert.equal(out.orderingChannel, OrderingChannel.SyncRPC);
  assert.equal(out.orderingIndex, 513);
  assert.deepEqual([...out.data], [0xee, 0xee, 0xee, 0xee]);
});

test('message header roundtrip: split fields (u32 compressed index/count)', () => {
  const m = msg({
    messageNumber: 9,
    reliability: Reliability.RELIABLE_ORDERED,
    orderingChannel: 1,
    orderingIndex: 2,
    split: { id: 0xbeef, index: 300, count: 65536 },
    data: new Uint8Array([9, 9]),
  });
  const d = parseDatagram(encodeDatagram([m]));
  const out = d.messages[0];
  assert.deepEqual(out.split, { id: 0xbeef, index: 300, count: 65536 });
});

test('datagram with multiple messages back-to-back (no separators)', () => {
  const ms = [
    msg({ messageNumber: 1, reliability: Reliability.UNRELIABLE, data: new Uint8Array([200, 1, 2, 3, 4, 5]) }),
    msg({ messageNumber: 2, reliability: Reliability.RELIABLE, data: new Uint8Array([201]) }),
    msg({
      messageNumber: 3,
      reliability: Reliability.UNRELIABLE_SEQUENCED,
      orderingChannel: OrderingChannel.SyncPacket,
      orderingIndex: 900,
      data: new Uint8Array([202, 7]),
    }),
  ];
  const d = parseDatagram(encodeDatagram(ms));
  assert.equal(d.messages.length, 3);
  assert.deepEqual(
    d.messages.map((m) => [m.messageNumber, m.reliability, ...m.data]),
    [
      [1, Reliability.UNRELIABLE, 200, 1, 2, 3, 4, 5],
      [2, Reliability.RELIABLE, 201],
      [3, Reliability.UNRELIABLE_SEQUENCED, 202, 7],
    ],
  );
  assert.equal(d.messages[2].orderingIndex, 900);
});

test('datagram leading bit is 0 (hasAcks=false) when no acks', () => {
  const bytes = encodeDatagram([msg({ messageNumber: 0, reliability: Reliability.UNRELIABLE, data: new Uint8Array([1]) })]);
  // the hasAcks bool is the FIRST bit -> physical position 7 of byte 0
  assert.equal(bytes[0] & 0x80, 0);
  // and set when acks ride along
  const l = new AckRangeList();
  l.insert(1);
  const withAcks = encodeDatagram([msg({ messageNumber: 0, reliability: Reliability.UNRELIABLE, data: new Uint8Array([1]) })], l);
  assert.notEqual(withAcks[0] & 0x80, 0);
});

// ---------------------------------------------------------------------------
// ACK ranges
// ---------------------------------------------------------------------------

test('AckRangeList coalesces and dedupes', () => {
  const l = new AckRangeList();
  for (const n of [0, 1, 2, 5, 6, 2, 1, 10, 4]) l.insert(n);
  assert.deepEqual(l.entries(), [
    { min: 0, max: 2 },
    { min: 4, max: 6 },
    { min: 10, max: 10 },
  ]);
});

test('AckRangeList serialize/deserialize roundtrip (singles + ranges)', () => {
  const l = new AckRangeList();
  for (const n of [3, 4, 5, 9, 100, 101]) l.insert(n);
  const w = new BitWriter();
  const written = l.serialize(w, 0xffff);
  assert.equal(written, 3);
  const r = new BitReader(w.toBytes());
  const ranges = AckRangeList.deserialize(r);
  assert.deepEqual(ranges, [
    { min: 3, max: 5 },
    { min: 9, max: 9 },
    { min: 100, max: 101 },
  ]);
  // serialized ranges were consumed
  assert.equal(l.size, 0);
});

test('ack-only datagram parses back with no messages', () => {
  const l = new AckRangeList();
  l.insert(7);
  l.insert(8);
  const d = parseDatagram(encodeAckDatagram(l));
  assert.deepEqual(d.ackRanges, [{ min: 7, max: 8 }]);
  assert.equal(d.messages.length, 0);
});

test('datagram with acks + messages roundtrips together', () => {
  const l = new AckRangeList();
  l.insert(1);
  const m = msg({ messageNumber: 50, reliability: Reliability.RELIABLE, data: new Uint8Array([0x0b]) });
  const d = parseDatagram(encodeDatagram([m], l));
  assert.deepEqual(d.ackRanges, [{ min: 1, max: 1 }]);
  assert.equal(d.messages[0].messageNumber, 50);
});

// ---------------------------------------------------------------------------
// split planning
// ---------------------------------------------------------------------------

test('planSplit matches fork math (ReliabilityLayer::SplitPacket)', () => {
  // no split needed
  assert.equal(planSplit(100, 1472, splitHeaderBytes()), null);
  const plan = planSplit(3000, 1472, 18)!;
  const maxBlock = 1472 - 18;
  assert.equal(plan.partBytes, maxBlock);
  assert.equal(plan.count, Math.floor((3000 - 1) / maxBlock) + 1);
  // every part except the last is full; last carries the remainder
  const last = 3000 - (plan.count - 1) * maxBlock;
  assert.ok(last > 0 && last <= maxBlock);
});

// ---------------------------------------------------------------------------
// SA-MP datagram obfuscation (SAMPRakNet::Decrypt inverse)
// ---------------------------------------------------------------------------

test('obfuscate/deobfuscate roundtrip with odd/even mask positions', () => {
  const plain = new Uint8Array(64);
  for (let i = 0; i < plain.length; i++) plain[i] = (i * 37 + 11) & 0xff;
  for (const port of [7777, 7778, 12345, 1]) {
    const wire = obfuscateDatagram(plain, port);
    assert.equal(wire.length, plain.length + 1);
    const back = deobfuscateDatagram(wire, port);
    assert.ok(back);
    assert.deepEqual([...back!], [...plain]);
  }
});

test('deobfuscate detects checksum corruption (server drops these)', () => {
  const plain = new Uint8Array([24, 0x69, 0x69]);
  const wire = obfuscateDatagram(plain, 7777);
  assert.ok(deobfuscateDatagram(wire, 7777));
  wire[0] ^= 0xff;
  assert.equal(deobfuscateDatagram(wire, 7777), null);
});

test('obfuscation tables are inverse permutations', () => {
  for (let i = 0; i < 256; i++) {
    assert.equal(SAMP_DATAGRAM_KEY[SAMP_DATAGRAM_KEY_INV[i]], i);
  }
});

// ---------------------------------------------------------------------------
// handshake payloads
// ---------------------------------------------------------------------------

test('ID_OPEN_CONNECTION_REQUEST applies SAMP_PETARDED xor', () => {
  assert.deepEqual([...buildOpenConnectionRequest(0)], [MessageId.ID_OPEN_CONNECTION_REQUEST, 0x69, 0x69]);
  // cookie 0xabcd -> 0xabcd ^ 0x6969 = 0xc2a4 -> LE bytes a4 c2
  assert.deepEqual([...buildOpenConnectionRequest(0xabcd)], [24, 0xa4, 0xc2]);
});

test('ID_OPEN_CONNECTION_COOKIE parse', () => {
  assert.equal(parseOpenConnectionCookie(new Uint8Array([26, 0x34, 0x12])), 0x1234);
  assert.equal(parseOpenConnectionCookie(new Uint8Array([25, 0])), null);
});

test('ID_CONNECTION_REQUEST_ACCEPTED parse (13 bytes LE)', () => {
  const payload = new Uint8Array(13);
  const dv = new DataView(payload.buffer);
  payload[0] = MessageId.ID_CONNECTION_REQUEST_ACCEPTED;
  dv.setUint32(1, 0x0100007f, true);
  dv.setUint16(5, 4321, true);
  dv.setUint16(7, 5, true);
  dv.setUint32(9, 0xdeadbeef, true);
  const info = parseConnectionRequestAccepted(payload)!;
  assert.equal(info.externalIp, 0x0100007f);
  assert.equal(info.externalPort, 4321);
  assert.equal(info.playerIndex, 5);
  assert.equal(info.token, 0xdeadbeef);
});

test('ID_NEW_INCOMING_CONNECTION build (7 bytes)', () => {
  const out = buildNewIncomingConnection(0x0100007f, 7777);
  assert.deepEqual([...out], [30, 0x7f, 0x00, 0x00, 0x01, 0x61, 0x1e]); // 7777 = 0x1E61 LE
});

test('ID_AUTH_KEY challenge parse + response build + table lookup', () => {
  const entry = SAMP_AUTH_TABLE[0];
  const challenge = new Uint8Array(2 + entry.send.length + 1);
  challenge[0] = MessageId.ID_AUTH_KEY;
  challenge[1] = entry.send.length + 1;
  for (let i = 0; i < entry.send.length; i++) challenge[2 + i] = entry.send.charCodeAt(i);
  challenge[challenge.length - 1] = 0; // server includes the NUL
  const parsed = parseAuthKeyChallenge(challenge)!;
  assert.equal(parsed.send, entry.send);
  assert.equal(authResponseFor(parsed.send), entry.recv);
  assert.equal(authResponseFor('NOPE'), null);

  const resp = buildAuthKeyResponse(entry.recv);
  assert.equal(resp[0], MessageId.ID_AUTH_KEY);
  assert.equal(resp[1], 40);
  assert.equal(resp.length, 42);
});

test('auth table is complete (512 unique challenges = R1+R2 sections, 40-char responses)', () => {
  // 256 (0.3.7-R1 — the open.mp fork table) + 256 (0.3.7-R2 — vanilla R2/R5 servers
  // pick from here; the M6 public-server blocker). Source: RakSAMP samp_auth.cpp
  // AuthKeyTable[512][2][128]; our previous 256 entries appear verbatim inside it.
  assert.equal(SAMP_AUTH_TABLE.length, 512);
  const seen = new Set<string>();
  const seenRecv = new Set<string>();
  for (const e of SAMP_AUTH_TABLE) {
    assert.equal(e.recv.length, 40);
    assert.ok(/^[0-9A-F]+$/.test(e.send));
    assert.ok(/^[0-9A-F]+$/.test(e.recv));
    assert.ok(!seen.has(e.send), `duplicate challenge ${e.send}`);
    assert.ok(!seenRecv.has(e.recv), `duplicate response ${e.recv}`);
    seen.add(e.send);
    seenRecv.add(e.recv);
  }
  // Golden vectors straight from the vanilla extraction (first of each section).
  assert.equal(SAMP_AUTH_TABLE[0]!.send, '6C407EC29DE59E2');
  assert.equal(SAMP_AUTH_TABLE[0]!.recv, 'D9412F235647BAA582089C6F66817F8B8811C057');
  const r2 = SAMP_AUTH_TABLE[256]!;
  assert.notEqual(r2.send, SAMP_AUTH_TABLE[0]!.send);
  assert.equal(authResponseFor(r2.send), r2.recv);
});

// ---------------------------------------------------------------------------
// documented constants (guard against accidental renumbering)
// ---------------------------------------------------------------------------

test('legacy enum values match the fork', () => {
  assert.equal(MessageId.ID_OPEN_CONNECTION_REQUEST, 24);
  assert.equal(MessageId.ID_OPEN_CONNECTION_REPLY, 25);
  assert.equal(MessageId.ID_OPEN_CONNECTION_COOKIE, 26);
  assert.equal(MessageId.ID_CONNECTION_REQUEST, 11);
  assert.equal(MessageId.ID_AUTH_KEY, 12);
  assert.equal(MessageId.ID_NEW_INCOMING_CONNECTION, 30);
  assert.equal(MessageId.ID_CONNECTION_REQUEST_ACCEPTED, 34);
  assert.equal(MessageId.ID_USER_PACKET_ENUM, 94);
  assert.equal(Reliability.UNRELIABLE, 6); // SA-MP +6 shift
  assert.equal(Reliability.RELIABLE_ORDERED, 9);
  assert.equal(OrderingChannel.SyncRPC, 2);
  assert.equal(OrderingChannel.SyncPacket, 1);
});
