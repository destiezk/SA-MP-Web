/**
 * SA-MP 0.3.7 wire protocol (open.mp's modified RakNet 3.x, "RAKNET_LEGACY").
 *
 * Every constant and framing decision below was taken from the authoritative
 * fork source (github.com/openmultiplayer/RakNet, built with -DRAKNET_LEGACY):
 *  - Include/raknet/PacketEnumerations.h  (legacy message ID numbering)
 *  - Include/raknet/PacketPriority.h      (SA-MP shifts reliability values by +6)
 *  - Include/raknet/InternalPacket.h      (field widths: messageNumber/orderingIndex u16)
 *  - Source/ReliabilityLayer.cpp          (datagram/message framing, ACK ranges, split packets)
 *  - Source/BitStream.cpp                 (LSB-first bit packing, WriteCompressed encoding)
 *  - Source/RakPeer.cpp                   (offline/online handshake messages)
 *  - SAMPRakNet.cpp                       (datagram obfuscation, connection cookie, auth table)
 *
 * See docs/RAKNET_NOTES.md for the full byte-level walkthrough.
 */

import { SAMP_AUTH_TABLE, SAMP_DATAGRAM_KEY, SAMP_DATAGRAM_KEY_INV } from './tables.js';

// ---------------------------------------------------------------------------
// Message IDs (RAKNET_LEGACY numbering, PacketEnumerations.h #if RAKNET_LEGACY)
// ---------------------------------------------------------------------------

export const MessageId = {
  ID_INTERNAL_PING: 6,
  ID_PING: 7,
  ID_PING_OPEN_CONNECTIONS: 8,
  ID_CONNECTED_PONG: 9,
  ID_REQUEST_STATIC_DATA: 10,
  ID_CONNECTION_REQUEST: 11,
  ID_AUTH_KEY: 12,
  ID_DETECT_LOST_CONNECTIONS: 23,
  ID_OPEN_CONNECTION_REQUEST: 24,
  ID_OPEN_CONNECTION_REPLY: 25,
  ID_OPEN_CONNECTION_COOKIE: 26,
  ID_CONNECTION_ATTEMPT_FAILED: 29,
  ID_NEW_INCOMING_CONNECTION: 30,
  ID_NO_FREE_INCOMING_CONNECTIONS: 31,
  ID_DISCONNECTION_NOTIFICATION: 32,
  ID_CONNECTION_LOST: 33,
  ID_CONNECTION_REQUEST_ACCEPTED: 34,
  ID_CONNECTION_BANNED: 36,
  ID_INVALID_PASSWORD: 37,
  ID_PONG: 39,
  ID_TIMESTAMP: 40,
  ID_RECEIVED_STATIC_DATA: 41,
  /** First user-defined ID; SA-MP app packets (200+) live above this. */
  ID_USER_PACKET_ENUM: 94,
} as const;

export type MessageIdValue = (typeof MessageId)[keyof typeof MessageId];

// ---------------------------------------------------------------------------
// Reliability (PacketPriority.h, RAKNET_LEGACY: values shifted by +6)
// ---------------------------------------------------------------------------

export const Reliability = {
  UNRELIABLE: 6,
  UNRELIABLE_SEQUENCED: 7,
  RELIABLE: 8,
  RELIABLE_ORDERED: 9,
  RELIABLE_SEQUENCED: 10,
} as const;

export type ReliabilityValue = (typeof Reliability)[keyof typeof Reliability];

/** Reliabilities that carry ordering channel + index. */
export function usesOrdering(reliability: number): boolean {
  return (
    reliability === Reliability.UNRELIABLE_SEQUENCED ||
    reliability === Reliability.RELIABLE_ORDERED ||
    reliability === Reliability.RELIABLE_SEQUENCED
  );
}

/** Reliabilities the peer must acknowledge (ReliabilityLayer.cpp:484). */
export function isReliable(reliability: number): boolean {
  return (
    reliability === Reliability.RELIABLE ||
    reliability === Reliability.RELIABLE_ORDERED ||
    reliability === Reliability.RELIABLE_SEQUENCED
  );
}

// ---------------------------------------------------------------------------
// Ordering channels (open.mp SDK include/network.hpp enum OrderingChannel)
// ---------------------------------------------------------------------------

export const OrderingChannel = {
  Internal: 0,
  SyncPacket: 1,
  SyncRPC: 2,
  Unordered: 3,
  Reliable: 4,
  DownloadRequest: 5,
} as const;

// ---------------------------------------------------------------------------
// SA-MP connection constants (SAMPRakNet.hpp)
// ---------------------------------------------------------------------------

/** XOR mask ("petarded" cookie) vanilla SA-MP 0.3.7 clients apply to the cookie. */
export const SAMP_PETARDED = 0x6969;
/** XOR mask open.mp clients apply to the cookie. */
export const OMP_PETARDED = 0x6d70;

/** Largest ordering channel index encodable in the 5-bit header field. */
export const MAX_ORDERING_CHANNEL = 31;

// ---------------------------------------------------------------------------
// Bit stream (EXACT port of the fork's BitStream.cpp placement rules)
// ---------------------------------------------------------------------------
// The fork's BitStream is NOT a plain LSB-first bit queue.  Empirically
// verified against the live open.mp server (see docs/RAKNET_NOTES.md §bitstream):
//   * Write(bool)/Write0/Write1 place a single bit at PHYSICAL position
//     (7 - (pos & 7)) of the current byte — i.e. 1-bit fields fill each byte
//     MSB->LSB ("mirrored"), NOT in ascending bit positions.
//   * WriteBits(v, n, rightAligned=true) for n < 8 (reliability 4b, ordering
//     channel 5b, WriteCompressed's low nibble) places the n value bits
//     LSB-first as a block ENDING at physical position 7-(pos&7) — i.e. block
//     start physical position is (8-n-(pos&7)), spilling into the next byte
//     when negative.
//   * Whole-byte fields (Write(u16)/Write(u32), WriteCompressed's multi-byte
//     remainder) are a normal little-endian bit queue continuing across byte
//     boundaries.
//   * ACK ranges are serialized into a SEPARATE temp bitstream (starting at
//     bit offset 0) whose bits are then copied one-by-one into the datagram
//     (BitStream::Write(BitStream*, bits)) — which preserves the logical bit
//     sequence but lands it at different physical positions than writing the
//     fields directly would.
// Both fork peers read with mirrored rules (ReadBit uses 0x80 >> (pos&7)),
// so the whole thing round-trips.  Byte-for-byte fidelity with the fork is
// achieved by porting each primitive literally below.  Golden bytes captured
// from the fork itself (harness against the live server):
//   ID_CONNECTION_REQUEST msg#0 RELIABLE payload 0B  ->  00 00 43 80 0B
//   server ACK of msg#0 (range [0,0])                ->  E3 00 00
//   server ID_AUTH_KEY challenge datagram            ->  00 00 42 90 0C 10 …

/**
 * Growable bit writer, a literal port of the fork's BitStream write path
 * (Write0/Write1/WriteBits/WriteCompressed/AlignWriteToByteBoundary/
 * WriteAlignedBytes/Write(BitStream*)).
 */
export class BitWriter {
  private buf: Uint8Array;
  private bitPos = 0; // logical bits used (fork numberOfBitsUsed)

  constructor(initialBytes = 64) {
    this.buf = new Uint8Array(initialBytes); // zeroed; fork writes garbage but
    // always assigns a byte before OR-ing into it, so zero-init is equivalent
  }

  private ensure(bits: number): void {
    const need = this.bitPos + bits;
    if (need <= this.buf.length * 8) return;
    let cap = this.buf.length * 2 || 16;
    while (cap * 8 < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf);
    this.buf = next;
  }

  /** Fork Write0/Write1: single bit at physical position 7-(pos&7). */
  writeBit(bit: boolean): void {
    this.ensure(1);
    const m = this.bitPos & 7;
    const b = this.bitPos >> 3;
    if (m === 0) {
      this.buf[b] = bit ? 0x80 : 0; // fork assigns (initializes the byte)
    } else if (bit) {
      this.buf[b] |= 0x80 >> m;
    }
    this.bitPos++;
  }

  /**
   * Literal port of BitStream::WriteBits for a value held little-endian in
   * `value` (byte 0 = low byte).  `count` <= 32.  `rightAligned` mirrors the
   * fork's third parameter (true = the sub-byte partial-block semantics).
   */
  writeValueBits(value: number, count: number, rightAligned = true): void {
    const bytes = [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
    this.ensure(count);
    let remaining = count;
    let offset = 0;
    while (remaining > 0) {
      let dataByte = bytes[offset];
      if (remaining < 8 && rightAligned) {
        dataByte = (dataByte << (8 - remaining)) & 0xff; // align bits to the top of the byte
      }
      const m = this.bitPos & 7;
      const b = this.bitPos >> 3;
      if (m === 0) {
        this.buf[b] = dataByte; // fork assigns
      } else {
        this.buf[b] |= dataByte >>> m; // first half
        if (8 - m < 8 && 8 - m < remaining) {
          this.buf[b + 1] = (dataByte << (8 - m)) & 0xff; // second half (fork assigns)
        }
      }
      this.bitPos += remaining >= 8 ? 8 : remaining;
      remaining -= 8;
      offset++;
    }
  }

  /** Fork BitStream::Write(unsigned short): WriteBits(16, rightAligned=true). */
  writeUint16(v: number): void {
    this.writeValueBits(v & 0xffff, 16);
  }

  /** Fork BitStream::Write(unsigned int): WriteBits(32, rightAligned=true). */
  writeUint32(v: number): void {
    this.writeValueBits(v >>> 0, 32);
  }

  /**
   * Fork WriteCompressed for unsigned 16/32-bit values (BitStream.cpp):
   * zero high bytes emit a single 1 bit; the first non-zero byte emits 0 plus
   * the remaining bytes raw (whole bytes, bit-queue order); a lone low byte
   * with zero high nibble emits 1 plus 4 bits (right-aligned block).
   */
  writeCompressedUint(value: number, size: 16 | 32): void {
    const n = size === 16 ? 2 : 4;
    const v = size === 16 ? (value & 0xffff) >>> 0 : value >>> 0;
    const b = [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
    let cur = n - 1;
    while (cur > 0) {
      if (b[cur] === 0) {
        this.writeBit(true);
      } else {
        this.writeBit(false);
        // remaining bytes as one whole-byte little-endian block
        // (2**n, not 1<<n: the mask can be 32 bits wide)
        this.writeValueBits(v & (2 ** ((cur + 1) * 8) - 1), (cur + 1) * 8, false);
        return;
      }
      cur--;
    }
    if ((b[0] & 0xf0) === 0) {
      this.writeBit(true);
      this.writeValueBits(b[0] & 0x0f, 4);
    } else {
      this.writeBit(false);
      this.writeValueBits(b[0], 8);
    }
  }

  /** Fork AlignWriteToByteBoundary. */
  alignToByte(): void {
    if (this.bitPos !== 0) {
      this.ensure(8);
      this.bitPos += 8 - (((this.bitPos - 1) & 7) + 1);
    }
  }

  /** Fork WriteAlignedBytes: align, then append whole bytes. */
  writeAlignedBytes(data: Uint8Array): void {
    this.alignToByte();
    this.ensure(data.length * 8);
    this.buf.set(data, this.bitPos >> 3);
    this.bitPos += data.length * 8;
  }

  /**
   * Fork BitStream::Write(BitStream*, numberOfBits): copy the FIRST
   * `numberOfBits` logical bits of `src` (read from its physical layout with
   * the mirrored rule) bit-by-bit into this writer.  Used by the ACK range
   * serializer exactly like RangeList::Serialize does.
   */
  appendBitStream(src: BitWriter, numberOfBits: number): void {
    this.ensure(numberOfBits);
    for (let i = 0; i < numberOfBits; i++) {
      const m = i & 7;
      const bit = (src.buf[i >> 3] & (0x80 >> m)) !== 0;
      this.writeBit(bit);
    }
  }

  get bitLength(): number {
    return this.bitPos;
  }

  toBytes(): Uint8Array {
    return this.buf.slice(0, Math.ceil(this.bitPos / 8));
  }
}

/**
 * Bit reader over a fixed buffer — literal port of the fork's BitStream read
 * path (ReadBit/ReadBits/ReadCompressed/AlignReadToByteBoundary/
 * ReadAlignedBytes), mirroring BitWriter exactly.
 */
export class BitReader {
  private bitPos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get bitsRemaining(): number {
    return this.buf.length * 8 - this.bitPos;
  }

  /** Fork ReadBit: tests physical bit 7-(pos&7) of the current byte. */
  readBit(): boolean {
    if (this.bitsRemaining < 1) throw new Error('bitstream underflow');
    const bit = this.buf[this.bitPos >> 3] & (0x80 >> (this.bitPos & 7));
    this.bitPos++;
    return bit !== 0;
  }

  /**
   * Literal port of BitStream::ReadBits (alignBitsToRight = true): reads
   * `count` (<= 32) bits and returns them as a little-endian value.
   */
  readValueBits(count: number, alignBitsToRight = true): number {
    if (this.bitsRemaining < count) throw new Error('bitstream underflow');
    const out = [0, 0, 0, 0];
    let remaining = count;
    let offset = 0;
    while (remaining > 0) {
      const m = this.bitPos & 7;
      const b = this.bitPos >> 3;
      // NOTE: C++ unsigned char truncation must be replicated explicitly
      out[offset] = (out[offset] | (this.buf[b] << m)) & 0xff; // first half
      if (m > 0 && remaining > 8 - m) {
        out[offset] = (out[offset] | (this.buf[b + 1] >>> (8 - m))) & 0xff; // second half
      }
      remaining -= 8;
      if (remaining < 0) {
        // partial last group: shift right so the data is right-aligned
        if (alignBitsToRight) out[offset] >>>= -remaining;
        this.bitPos += 8 + remaining;
      } else {
        this.bitPos += 8;
      }
      offset++;
    }
    return (out[0] | (out[1] << 8) | (out[2] << 16) | (out[3] << 24)) >>> 0;
  }

  /** Fork BitStream::Read(unsigned short). */
  readUint16(): number {
    return this.readValueBits(16) & 0xffff;
  }

  /** Fork BitStream::Read(unsigned int). */
  readUint32(): number {
    return this.readValueBits(32) >>> 0;
  }

  /** Fork ReadCompressed for unsigned 16/32-bit values. */
  readCompressedUint(size: 16 | 32): number {
    const n = size === 16 ? 2 : 4;
    let cur = n - 1;
    while (cur > 0) {
      if (this.readBit()) {
        // high byte is zero (byteMatch)
      } else {
        return this.readValueBits((cur + 1) * 8) >>> 0;
      }
      cur--;
    }
    if (this.readBit()) {
      return this.readValueBits(4) & 0x0f;
    }
    return this.readValueBits(8) & 0xff;
  }

  /** Fork AlignReadToByteBoundary. */
  alignToByte(): void {
    if (this.bitPos !== 0) {
      this.bitPos += 8 - (((this.bitPos - 1) & 7) + 1);
    }
  }

  /** Fork ReadAlignedBytes: align, then take `len` whole bytes. */
  readAlignedBytes(len: number): Uint8Array {
    this.alignToByte();
    if (this.bitsRemaining < len * 8) throw new Error('bitstream underflow');
    const out = this.buf.slice(this.bitPos >> 3, (this.bitPos >> 3) + len);
    this.bitPos += len * 8;
    return out;
  }
}

// ---------------------------------------------------------------------------
// Message (internal packet) framing — ReliabilityLayer.cpp
// (WriteToBitStreamFromInternalPacket / CreateInternalPacketFromBitStream)
// ---------------------------------------------------------------------------

export interface RaknetMessage {
  messageNumber: number; // u16, shared counter for ALL messages
  reliability: ReliabilityValue | number; // 4 bits
  orderingChannel?: number; // 5 bits, only when usesOrdering()
  orderingIndex?: number; // u16 raw, only when usesOrdering()
  split?: {
    id: number; // u16 raw
    index: number; // u32 compressed
    count: number; // u32 compressed
  };
  /** Payload bytes (the header's dataBitLength is always data.length * 8). */
  data: Uint8Array;
}

/** Encode one message header (+byte-aligned payload) onto the writer. */
export function writeMessage(w: BitWriter, m: RaknetMessage): void {
  w.writeUint16(m.messageNumber);
  w.writeValueBits(m.reliability & 0x0f, 4); // RAKNET_LEGACY: 4-bit reliability
  if (usesOrdering(m.reliability)) {
    w.writeValueBits((m.orderingChannel ?? 0) & 0x1f, 5); // 5-bit channel
    w.writeUint16(m.orderingIndex ?? 0); // raw u16 index
  }
  if (m.split) {
    w.writeBit(true);
    w.writeUint16(m.split.id);
    w.writeCompressedUint(m.split.index, 32);
    w.writeCompressedUint(m.split.count, 32);
  } else {
    w.writeBit(false);
  }
  w.writeCompressedUint(m.data.length * 8, 16); // dataBitLength in BITS
  w.writeAlignedBytes(m.data);
}

/**
 * Decode the next message from the reader.  Returns null when fewer than a
 * messageNumber's worth of bits remain (the "leftover bits" padding case the
 * fork handles by returning 0) or when the header is invalid.
 */
export function readMessage(r: BitReader): RaknetMessage | null {
  // fork: "if unread bits < sizeof(messageNumber)*8 -> leftover bits"
  if (r.bitsRemaining < 16) return null;
  const messageNumber = r.readUint16();
  const reliability = r.readValueBits(4);
  if (reliability < Reliability.UNRELIABLE || reliability > Reliability.RELIABLE_SEQUENCED) {
    return null;
  }
  let orderingChannel: number | undefined;
  let orderingIndex: number | undefined;
  if (usesOrdering(reliability)) {
    orderingChannel = r.readValueBits(5);
    orderingIndex = r.readUint16();
  }
  let split: RaknetMessage['split'] | undefined;
  if (r.readBit()) {
    const id = r.readUint16();
    const index = r.readCompressedUint(32);
    const count = r.readCompressedUint(32);
    split = { id, index, count };
  }
  const dataBitLength = r.readCompressedUint(16);
  // fork sanity: dataBitLength > 0 && BITS_TO_BYTES(dataBitLength) < MAXIMUM_MTU_SIZE.
  // NOTE: lengths are NOT always byte multiples (RPC bodies are bit counts) —
  // the fork rounds UP and zero-pads the last byte.
  const dataBytes = Math.ceil(dataBitLength / 8);
  if (dataBitLength === 0 || dataBytes >= 1500) return null;
  const data = r.readAlignedBytes(dataBytes);
  const m: RaknetMessage = { messageNumber, reliability, data };
  if (orderingChannel !== undefined) {
    m.orderingChannel = orderingChannel;
    m.orderingIndex = orderingIndex;
  }
  if (split) m.split = split;
  return m;
}

// ---------------------------------------------------------------------------
// ACK ranges (DS_RangeList.h RangeList<MessageNumberType=uint16>)
// ---------------------------------------------------------------------------

export interface AckRange {
  min: number; // inclusive, u16
  max: number; // inclusive, u16
}

/** Coalescing ordered range set over u16 message numbers. */
export class AckRangeList {
  private ranges: AckRange[] = [];

  insert(index: number): void {
    this.insertNormalized(index & 0xffff);
  }

  private insertNormalized(index: number): void {
    // Ranges stay sorted by min and coalesced.  Adjacency deliberately does
    // NOT wrap past 65535: the wire format requires min <= max, so a range
    // like [65535, 0] would be rejected by the peer's Deserialize.
    let pos = 0;
    while (pos < this.ranges.length) {
      const rg = this.ranges[pos];
      if (index < rg.min) break; // rg sorts strictly after index
      if (index <= rg.max) return; // already covered (duplicate)
      if (rg.max + 1 === index) {
        pos++; // rg is the adjacent "prev" candidate; stop just past it
        break;
      }
      pos++; // rg sorts strictly before index and is not adjacent
    }
    const prev = pos > 0 ? this.ranges[pos - 1] : undefined;
    const next = pos < this.ranges.length ? this.ranges[pos] : undefined;
    const joinPrev = prev !== undefined && prev.max + 1 === index;
    const joinNext = next !== undefined && index + 1 === next.min;
    if (joinPrev && joinNext) {
      prev!.max = next!.max;
      this.ranges.splice(pos, 1);
    } else if (joinPrev) {
      prev!.max = index;
    } else if (joinNext) {
      next!.min = index;
    } else {
      this.ranges.splice(pos, 0, { min: index, max: index });
    }
  }

  get size(): number {
    return this.ranges.length;
  }

  entries(): readonly AckRange[] {
    return this.ranges;
  }

  clear(): void {
    this.ranges = [];
  }

  /**
   * Serialize exactly like RangeList::Serialize: the range records go into a
   * SEPARATE temp bitstream (starting at bit 0) whose logical bits are then
   * copied into `w` one by one (BitStream::Write(BitStream*, bits)) — the
   * temp stream's own mirrored layout matters, so this is NOT the same as
   * writing the fields directly into `w`.  Consumed ranges are dropped.
   */
  serialize(w: BitWriter, maxRanges: number): number {
    const count = Math.min(this.ranges.length, maxRanges);
    const temp = new BitWriter(64);
    for (let i = 0; i < count; i++) {
      const rg = this.ranges[i];
      const single = rg.min === rg.max;
      temp.writeBit(single);
      temp.writeUint16(rg.min);
      if (!single) temp.writeUint16(rg.max);
    }
    w.writeCompressedUint(count, 16);
    w.appendBitStream(temp, temp.bitLength);
    this.ranges.splice(0, count);
    return count;
  }

  /** Deserialize exactly like RangeList::Deserialize. Returns false on underflow. */
  static deserialize(r: BitReader): AckRange[] | null {
    const count = r.readCompressedUint(16);
    const out: AckRange[] = [];
    for (let i = 0; i < count; i++) {
      const single = r.readBit();
      const min = r.readUint16();
      if (single) {
        out.push({ min, max: min });
      } else {
        const max = r.readUint16();
        if (max < min) return null;
        out.push({ min, max });
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Datagram framing — ReliabilityLayer::GenerateDatagram / HandleSocketReceive
// ---------------------------------------------------------------------------

export interface Datagram {
  ackRanges: AckRange[] | null; // present iff the leading bit was 1
  messages: RaknetMessage[];
}

/**
 * Serialize one datagram: [1-bit hasAcks][ack stream][message][message]...
 * The hasAcks bit is only emitted when acks are actually appended; when there
 * are no acks it doubles as the leading `false` bit the fork writes before the
 * first message (GenerateDatagram writeFalseToHeader logic).
 */
export function encodeDatagram(messages: readonly RaknetMessage[], acks?: AckRangeList | null): Uint8Array {
  const w = new BitWriter(256);
  if (acks !== null && acks !== undefined && acks.size > 0) {
    w.writeBit(true);
    acks.serialize(w, 0xffff);
  } else {
    w.writeBit(false);
  }
  for (const m of messages) writeMessage(w, m);
  return w.toBytes();
}

/** Encode a standalone ACK datagram (hasAcks=1, no messages). */
export function encodeAckDatagram(acks: AckRangeList): Uint8Array {
  const w = new BitWriter(64);
  w.writeBit(true);
  acks.serialize(w, 0xffff);
  return w.toBytes();
}

/**
 * Parse a datagram.  Throws only on structurally impossible input at the ack
 * level; individual messages that fail to decode terminate the message list
 * (matching the fork, which stops when CreateInternalPacketFromBitStream
 * returns 0).
 */
export function parseDatagram(bytes: Uint8Array): Datagram {
  const r = new BitReader(bytes);
  let ackRanges: AckRange[] | null = null;
  if (r.readBit()) {
    ackRanges = AckRangeList.deserialize(r);
    if (ackRanges === null) throw new Error('malformed ack stream');
  }
  const messages: RaknetMessage[] = [];
  for (;;) {
    let m: RaknetMessage | null;
    try {
      m = readMessage(r);
    } catch {
      m = null;
    }
    if (m === null) break;
    messages.push(m);
  }
  return { ackRanges, messages };
}

// ---------------------------------------------------------------------------
// Split packets — ReliabilityLayer::SplitPacket
// ---------------------------------------------------------------------------

export interface SplitPlan {
  partBytes: number; // bytes of payload per full part
  count: number; // number of parts
}

/**
 * Compute the split plan for a payload of `dataBytes` given the per-datagram
 * byte budget (MTU - UDP header).  All parts except the last carry partBytes.
 */
export function planSplit(dataBytes: number, budget: number, headerBytes: number): SplitPlan | null {
  const maxBlock = budget - headerBytes;
  if (maxBlock <= 0) return null;
  if (dataBytes <= maxBlock) return null; // no split needed
  const count = Math.floor((dataBytes - 1) / maxBlock) + 1;
  return { partBytes: maxBlock, count };
}

/** Header size (bytes, rounded up incl. the byte-aligned payload) for a split message. */
export function splitHeaderBytes(): number {
  // Worst case for a RELIABLE_ORDERED split message:
  // messageNumber 16b + reliability 4b + channel 5b + orderingIndex 16b
  // + split flag 1b + splitId 16b + splitIndex/count 33b each (compressed u32
  // worst case) + dataBitLength 17b (compressed u16 worst case) = 141 bits.
  return Math.ceil(141 / 8);
}

// ---------------------------------------------------------------------------
// SA-MP datagram obfuscation — SAMPRakNet::Decrypt (SocketLayer receive path)
// ---------------------------------------------------------------------------

/**
 * Obfuscate a client->server datagram the way SA-MP 0.3.7-R4+ clients do
 * (inverse of the server's SAMPRakNet::Decrypt):
 *   wire[0]            = XOR of (plain[j] & 0xAA) over all payload bytes
 *   wire[j+1]          = KEY_INV[plain[j]] ^ (serverPort ^ 0xCC if j is odd else 0)
 * @param serverPort the UDP port the SERVER listens on.
 */
export function obfuscateDatagram(plain: Uint8Array, serverPort: number): Uint8Array {
  const mask = (serverPort ^ 0xcc) & 0xff;
  const out = new Uint8Array(plain.length + 1);
  let checksum = 0;
  for (let j = 0; j < plain.length; j++) {
    const p = plain[j];
    checksum ^= p & 0xaa;
    let cur = SAMP_DATAGRAM_KEY_INV[p];
    if (j & 1) cur ^= mask;
    out[j + 1] = cur & 0xff;
  }
  out[0] = checksum & 0xff;
  return out;
}

/**
 * De-obfuscate a client->server datagram exactly like SAMPRakNet::Decrypt.
 * Returns null when the checksum byte does not match (server drops these).
 */
export function deobfuscateDatagram(wire: Uint8Array, serverPort: number): Uint8Array | null {
  if (wire.length < 1) return null;
  const mask = (serverPort ^ 0xcc) & 0xff;
  const out = new Uint8Array(wire.length - 1);
  let checksum = 0;
  for (let i = 1; i < wire.length; i++) {
    let cur = wire[i];
    if (!(i & 1)) cur ^= mask; // i even == payload index odd
    cur = SAMP_DATAGRAM_KEY[cur];
    checksum ^= cur & 0xaa;
    out[i - 1] = cur;
  }
  if (wire[0] !== (checksum & 0xff)) return null;
  return out;
}

// ---------------------------------------------------------------------------
// Handshake payload builders/parsers (RakPeer.cpp legacy paths)
// ---------------------------------------------------------------------------

/** ID_OPEN_CONNECTION_REQUEST: 3 bytes [24, cookieLo, cookieHi] (cookie 0 on first try). */
export function buildOpenConnectionRequest(cookie = 0): Uint8Array {
  const xord = (cookie ^ SAMP_PETARDED) & 0xffff;
  return new Uint8Array([
    MessageId.ID_OPEN_CONNECTION_REQUEST,
    xord & 0xff,
    (xord >>> 8) & 0xff,
  ]);
}

/** Parse ID_OPEN_CONNECTION_COOKIE (server -> client): u16 cookie, LE. */
export function parseOpenConnectionCookie(payload: Uint8Array): number | null {
  if (payload.length < 3 || payload[0] !== MessageId.ID_OPEN_CONNECTION_COOKIE) return null;
  return payload[1] | (payload[2] << 8);
}

export interface ConnectionRequestAccepted {
  externalIp: number; // u32 as inet_addr value (LE bytes on wire)
  externalPort: number; // u16 LE
  playerIndex: number; // u16 LE
  token: number; // u32 LE
}

/** Parse ID_CONNECTION_REQUEST_ACCEPTED payload (13 bytes: id + 4 + 2 + 2 + 4). */
export function parseConnectionRequestAccepted(payload: Uint8Array): ConnectionRequestAccepted | null {
  if (payload.length !== 13 || payload[0] !== MessageId.ID_CONNECTION_REQUEST_ACCEPTED) return null;
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return {
    externalIp: dv.getUint32(1, true),
    externalPort: dv.getUint16(5, true),
    playerIndex: dv.getUint16(7, true),
    token: dv.getUint32(9, true),
  };
}

/**
 * Build ID_NEW_INCOMING_CONNECTION (7 bytes): [30, serverIp u32 LE, serverPort u16 LE].
 * The address is the server as the client reached it (RakPeer.cpp:5001).
 */
export function buildNewIncomingConnection(serverIp: number, serverPort: number): Uint8Array {
  const out = new Uint8Array(7);
  const dv = new DataView(out.buffer);
  out[0] = MessageId.ID_NEW_INCOMING_CONNECTION;
  dv.setUint32(1, serverIp >>> 0, true);
  dv.setUint16(5, serverPort & 0xffff, true);
  return out;
}

export interface AuthKeyChallenge {
  /** Challenge string without the trailing NUL the server includes. */
  send: string;
}

/** Parse ID_AUTH_KEY payload: [12, len, string bytes (len includes the NUL)]. */
export function parseAuthKeyChallenge(payload: Uint8Array): AuthKeyChallenge | null {
  if (payload.length < 2 || payload[0] !== MessageId.ID_AUTH_KEY) return null;
  const len = payload[1];
  if (payload.length < 2 + len) return null;
  const str = payload.subarray(2, 2 + len);
  // server writes size()+1 bytes: the string plus its NUL terminator
  const end = str[str.length - 1] === 0 ? str.length - 1 : str.length;
  return { send: String.fromCharCode(...str.subarray(0, end)) };
}

/** Build the ID_AUTH_KEY response: [12, recv.length, recv bytes]. */
export function buildAuthKeyResponse(recv: string): Uint8Array {
  const out = new Uint8Array(2 + recv.length);
  out[0] = MessageId.ID_AUTH_KEY;
  out[1] = recv.length;
  for (let i = 0; i < recv.length; i++) out[2 + i] = recv.charCodeAt(i);
  return out;
}

/** Look up the auth response for a challenge string (SAMP_AUTH_TABLE). */
const AUTH_BY_SEND = new Map<string, string>(SAMP_AUTH_TABLE.map((e) => [e.send, e.recv] as const));
export function authResponseFor(send: string): string | null {
  return AUTH_BY_SEND.get(send) ?? null;
}

// ---------------------------------------------------------------------------
// ID_RPC message envelope (RakPeer.cpp HandleRPCPacket / RPC, RAKNET_LEGACY)
// ---------------------------------------------------------------------------

/** RakNet-internal RPC message id (legacy numbering). */
export const ID_RPC = 20;

/**
 * Build the data of an ID_RPC user message (the leading ID_RPC byte INCLUDED,
 * because RakNetClient.sendUserMessage prepends the id byte itself — pass
 * `.subarray(1)` as its payload):
 *   [ID_RPC u8][rpcId u8][WriteCompressed u32 bitCount][body bits (raw)]
 * (RakPeer.cpp:1258-1273 — NOT `[id][rpcId][body bytes]`).
 */
export function encodeRpcPayload(rpcId: number, body: Uint8Array): Uint8Array {
  const w = new BitWriter(64);
  w.writeValueBits(ID_RPC, 8);
  w.writeValueBits(rpcId & 0xff, 8);
  w.writeCompressedUint(body.length * 8, 32);
  for (const b of body) w.writeValueBits(b, 8, false); // raw bit queue
  return w.toBytes();
}

/**
 * Parse an ID_RPC payload — everything AFTER the leading ID_RPC byte of the
 * message data: `[rpcId u8][WriteCompressed u32 bitCount][body bits]`.
 * The bit count is NOT necessarily a byte multiple (RPC bodies are raw bit
 * counts; e.g. PlayerInit is 2155 bits) — the tail bits of the last byte are
 * zero, exactly like the fork's BITS_TO_BYTES rounding.
 * Returns null when truncated.
 */
export function parseRpcPayload(payload: Uint8Array): { rpcId: number; body: Uint8Array } | null {
  if (payload.length < 1) return null;
  const r = new BitReader(payload);
  const rpcId = r.readValueBits(8);
  const bitCount = r.readCompressedUint(32);
  if (r.bitsRemaining < bitCount) return null;
  const fullBytes = Math.floor(bitCount / 8);
  const tailBits = bitCount % 8;
  // RakPeer::HandleRPCPacket uses ReadBits(userData, bitCount, false), so
  // consumers can cast the result into a BitStream. Preserve the final
  // partial byte MSB aligned; right alignment corrupts its Huffman bits.
  const body = new Uint8Array(fullBytes + (tailBits > 0 ? 1 : 0));
  for (let i = 0; i < fullBytes; i++) body[i] = r.readValueBits(8);
  if (tailBits > 0) body[fullBytes] = r.readValueBits(tailBits) << (8 - tailBits);
  return { rpcId, body };
}
