/**
 * RakNet / open.mp NetworkBitStream port.
 *
 * Mirrors the semantics of the C++ `NetworkBitStream` used by open.mp
 * (https://github.com/openmultiplayer/open.mp-network, itself derived from
 * RakNet 3.x by Kevin Jenkins).  Every method the open.mp NetCode headers
 * (Shared/NetCode/*.hpp) call is reproduced here with identical wire
 * behaviour.
 *
 * Key facts verified against the C++ sources:
 *
 * - Bits are written/read MSB-first inside each byte (`data[i] & (0x80 >> (off % 8))`).
 * - `Write<T>` for multi-byte scalars dumps the in-memory (x86: **little
 *   endian**) representation, 8 bits at a time.  So u16/u32/i32/f32/u64 are
 *   little-endian on the wire.
 * - `Write<bool>` / `writeBIT` is **1 bit**, not 1 byte.  Structs that store
 *   a bool in a full byte call `writeUINT8`/`readUINT8` explicitly.
 * - `writeDynStr8/16/32` = length prefix + raw bytes, **no NUL terminator**.
 * - `readCompressedPercentPair` (client -> server) reads TWO raw bytes
 *   (health, armour); `writeCompressedPercentPair` (server -> client) packs
 *   both into ONE nibble byte (`v >= 100 ? 0x0F : ceil(v / 7)` each).
 *   This asymmetry is the real 0.3.7 protocol, not a bug.
 * - `readGTAQuat` reads 4 raw little-endian floats (x, y, z, w) — the
 *   client->server form.  `writeGTAQuat` writes a compressed normalized
 *   quaternion (4 sign bits + 3 x uint16) — the server->client form.
 * - `WriteCompressedStr` = RakNet StringCompressor: huffman coded with a
 *   fixed English frequency table, prefixed by a compressed uint16 holding
 *   the encoded bit length.
 */

/** ceil(bits / 8) */
export function bitsToBytes(bits: number): number {
  return (bits + 7) >> 3;
}

/** bytes * 8 */
export function bytesToBits(bytes: number): number {
  return bytes << 3;
}

export interface Vector2 {
  x: number;
  y: number;
}
export interface Vector3 {
  x: number;
  y: number;
  z: number;
}
export interface Vector4 {
  x: number;
  y: number;
  z: number;
  w: number;
}
/** glm::quat memory layout: { x, y, z, w } (that is the on-wire order too). */
export type Quat = Vector4;

export function vec2(x: number, y: number): Vector2 {
  return { x, y };
}
export function vec3(x: number, y: number, z: number): Vector3 {
  return { x, y, z };
}
export function vec4(x: number, y: number, z: number, w: number): Vector4 {
  return { x, y, z, w };
}
export function quat(x: number, y: number, z: number, w: number): Quat {
  return { x, y, z, w };
}

/** 0xRRGGBBAA -> { r, g, b, a } components helper (see Colour in the SDK). */
export interface Colour {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function colour(r: number, g: number, b: number, a = 0xff): Colour {
  return { r, g, b, a };
}

/** Colour.RGBA() in the SDK: r in the HIGH byte, a in the low byte. */
export function colourToRGBA(c: Colour): number {
  return ((c.r << 24) & 0xff000000) | ((c.g << 16) & 0x00ff0000) | ((c.b << 8) & 0x0000ff00) | (c.a & 0x000000ff);
}

/** Colour.ABGR() in the SDK: a r g b (byte-swapped RGBA). */
export function colourToABGR(c: Colour): number {
  return ((c.a << 24) & 0xff000000) | ((c.b << 16) & 0x00ff0000) | ((c.g << 8) & 0x0000ff00) | (c.r & 0x000000ff);
}

/** Colour.ARGB() in the SDK. */
export function colourToARGB(c: Colour): number {
  return ((c.a << 24) & 0xff000000) | ((c.r << 16) & 0x00ff0000) | ((c.g << 8) & 0x0000ff00) | (c.b & 0x000000ff);
}

export function colourFromRGBA(rgba: number): Colour {
  return { r: (rgba >>> 24) & 0xff, g: (rgba >>> 16) & 0xff, b: (rgba >>> 8) & 0xff, a: rgba & 0xff };
}

export function colourFromARGB(argb: number): Colour {
  return { a: (argb >>> 24) & 0xff, r: (argb >>> 16) & 0xff, g: (argb >>> 8) & 0xff, b: argb & 0xff };
}

export function colourFromABGR(abgr: number): Colour {
  return { a: (abgr >>> 24) & 0xff, b: (abgr >>> 16) & 0xff, g: (abgr >>> 8) & 0xff, r: abgr & 0xff };
}

const f32Buf = new DataView(new ArrayBuffer(4));
const f64Buf = new DataView(new ArrayBuffer(8));

/** Compressed-vec epsilon used by writeCompressedVEC3. */
const COMPRESSED_VEC_MAGNITUDE_EPSILON = 0.00001;

function isFiniteNum(...vals: number[]): boolean {
  for (const v of vals) {
    if (!Number.isFinite(v)) return false;
  }
  return true;
}

/** glm::length(float vec3) with exact float32 semantics. */
function f32Length(x: number, y: number, z: number): number {
  return Math.fround(
    Math.sqrt(Math.fround(Math.fround(Math.fround(x * x) + Math.fround(y * y)) + Math.fround(z * z))),
  );
}

/**
 * Bit-level reader/writer with RakNet semantics.
 * The write side is always byte-padded on `toBytes()`.
 */
export class BitStream {
  private buf: Uint8Array;
  /** Write offset, in bits (numberOfBitsUsed). */
  private bitsUsed = 0;
  /** Read offset, in bits. */
  readOffset = 0;

  constructor(initial?: Uint8Array | number) {
    if (initial instanceof Uint8Array) {
      this.buf = Uint8Array.from(initial);
      this.bitsUsed = initial.length << 3;
    } else {
      this.buf = new Uint8Array(Math.max(32, initial ?? 32));
      this.bitsUsed = 0;
    }
  }

  /** Wrap existing bytes (no copy) for reading. */
  static wrap(bytes: Uint8Array): BitStream {
    const bs = new BitStream(0);
    bs.buf = bytes;
    bs.bitsUsed = bytes.length << 3;
    return bs;
  }

  // ------------------------------------------------------------------
  // Sizing / offsets
  // ------------------------------------------------------------------

  getNumberOfBitsUsed(): number {
    return this.bitsUsed;
  }
  getNumberOfBytesUsed(): number {
    return bitsToBytes(this.bitsUsed);
  }
  getReadOffset(): number {
    return this.readOffset;
  }
  setReadOffset(bits: number): void {
    this.readOffset = bits;
  }
  setWriteOffset(bits: number): void {
    this.bitsUsed = bits;
  }
  getNumberOfUnreadBits(): number {
    return this.readOffset > this.bitsUsed ? 0 : this.bitsUsed - this.readOffset;
  }
  reset(): void {
    this.bitsUsed = 0;
    this.readOffset = 0;
  }
  resetReadPointer(): void {
    this.readOffset = 0;
  }
  ignoreBits(bits: number): void {
    this.readOffset += bits;
  }
  alignReadToByteBoundary(): void {
    if (this.readOffset !== 0) {
      this.readOffset += 8 - (((this.readOffset - 1) & 7) + 1);
    }
  }
  alignWriteToByteBoundary(): void {
    if (this.bitsUsed !== 0) {
      this.bitsUsed += 8 - (((this.bitsUsed - 1) & 7) + 1);
    }
  }

  /** A copy of the written data, byte padded (partial bytes left-aligned). */
  toBytes(): Uint8Array {
    return this.buf.slice(0, bitsToBytes(this.bitsUsed));
  }

  private ensure(bits: number): void {
    const need = this.bitsUsed + bits;
    if (need > this.buf.length << 3) {
      let newSize = this.buf.length;
      while ((newSize << 3) < need) newSize *= 2;
      const nb = new Uint8Array(newSize);
      nb.set(this.buf);
      this.buf = nb;
    }
  }

  // ------------------------------------------------------------------
  // Raw bit primitives (WriteBits / ReadBits)
  // ------------------------------------------------------------------

  /**
   * Write `numberOfBits` bits from `input`.
   * `rightAligned` mirrors the C++ flag: when the final byte is partial and
   * rightAligned is true the meaningful bits are the LOW bits of that byte
   * (they get shifted up); when false they are already the HIGH bits.
   */
  writeBits(input: Uint8Array, numberOfBits: number, rightAligned = true): void {
    if (numberOfBits <= 0) return;
    this.ensure(numberOfBits);
    let offset = 0; // byte offset into input
    let remaining = numberOfBits;
    while (remaining > 0) {
      let dataByte = input[offset];
      if (remaining < 8 && rightAligned) {
        dataByte = (dataByte << (8 - remaining)) & 0xff;
      }
      const mod8 = this.bitsUsed & 7;
      if (mod8 === 0) {
        this.buf[this.bitsUsed >> 3] = dataByte;
      } else {
        this.buf[this.bitsUsed >> 3] = (this.buf[this.bitsUsed >> 3] | (dataByte >> mod8)) & 0xff;
        if (8 - mod8 < 8 && 8 - mod8 < remaining) {
          this.buf[(this.bitsUsed >> 3) + 1] = (dataByte << (8 - mod8)) & 0xff;
        }
      }
      this.bitsUsed += remaining >= 8 ? 8 : remaining;
      remaining -= 8;
      offset++;
    }
  }

  /**
   * Read `numberOfBits` bits into a returned byte array.
   * `alignBitsToRight` mirrors the C++ flag (partial final byte right aligned).
   * Returns null on underflow (like the C++ returning false).
   */
  readBits(numberOfBits: number, alignBitsToRight = true): Uint8Array | null {
    if (numberOfBits <= 0) return new Uint8Array(0);
    if (this.getNumberOfUnreadBits() < numberOfBits) return null;
    const out = new Uint8Array(bitsToBytes(numberOfBits));
    let offset = 0;
    let remaining = numberOfBits;
    const mod8Start = this.readOffset & 7;
    let mod8 = mod8Start;
    while (remaining > 0) {
      out[offset] |= this.buf[this.readOffset >> 3] << mod8;
      if (mod8 > 0 && remaining > 8 - mod8) {
        out[offset] |= this.buf[(this.readOffset >> 3) + 1] >> (8 - mod8);
      }
      out[offset] &= 0xff;
      remaining -= 8;
      if (remaining < 0) {
        if (alignBitsToRight) {
          out[offset] = (out[offset] >>> -remaining) & 0xff;
        }
        this.readOffset += 8 + remaining;
      } else {
        this.readOffset += 8;
      }
      offset++;
      mod8 = this.readOffset & 7;
    }
    return out;
  }

  /** Read a single bit; null on underflow. */
  readBit(): boolean | null {
    if (this.getNumberOfUnreadBits() === 0) return null;
    const res = (this.buf[this.readOffset >> 3] & (0x80 >> (this.readOffset & 7))) !== 0;
    this.readOffset++;
    return res;
  }

  // ------------------------------------------------------------------
  // Fixed-width scalars (little endian)
  // ------------------------------------------------------------------

  writeU8(v: number): void {
    this.writeBits(Uint8Array.of(v & 0xff), 8);
  }
  writeU16(v: number): void {
    this.writeBits(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff), 16);
  }
  writeU32(v: number): void {
    this.writeBits(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff), 32);
  }
  writeU64(v: bigint): void {
    const bytes = new Uint8Array(8);
    let x = v & 0xffffffffffffffffn;
    for (let i = 0; i < 8; i++) {
      bytes[i] = Number(x & 0xffn);
      x >>= 8n;
    }
    this.writeBits(bytes, 64);
  }
  writeI8(v: number): void {
    this.writeU8(v & 0xff);
  }
  writeI16(v: number): void {
    this.writeU16(v & 0xffff);
  }
  writeI32(v: number): void {
    this.writeU32(v | 0);
  }
  writeI64(v: bigint): void {
    this.writeU64(BigInt.asUintN(64, v));
  }
  writeF32(v: number): void {
    f32Buf.setFloat32(0, v, true);
    this.writeBits(Uint8Array.of(f32Buf.getUint8(0), f32Buf.getUint8(1), f32Buf.getUint8(2), f32Buf.getUint8(3)), 32);
  }
  writeF64(v: number): void {
    f64Buf.setFloat64(0, v, true);
    const b = new Uint8Array(8);
    for (let i = 0; i < 8; i++) b[i] = f64Buf.getUint8(i);
    this.writeBits(b, 64);
  }

  /** Alias set matching the C++ helper names used in the headers. */
  writeUINT8 = this.writeU8;
  writeUINT16 = this.writeU16;
  writeUINT32 = this.writeU32;
  writeUINT64 = this.writeU64;
  writeINT8 = this.writeI8;
  writeINT16 = this.writeI16;
  writeINT32 = this.writeI32;
  writeINT64 = this.writeI64;
  writeFLOAT = this.writeF32;
  writeDOUBLE = this.writeF64;

  readU8(): number | null {
    const b = this.readBits(8);
    return b ? b[0] : null;
  }
  readU16(): number | null {
    const b = this.readBits(16);
    return b ? b[0] | (b[1] << 8) : null;
  }
  readU32(): number | null {
    const b = this.readBits(32);
    return b ? (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0 : null;
  }
  readU64(): bigint | null {
    const b = this.readBits(64);
    if (!b) return null;
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
    return v;
  }
  readI8(): number | null {
    const v = this.readU8();
    return v === null ? null : (v << 24) >> 24;
  }
  readI16(): number | null {
    const v = this.readU16();
    return v === null ? null : (v << 16) >> 16;
  }
  readI32(): number | null {
    const v = this.readU32();
    return v === null ? null : v | 0;
  }
  readI64(): bigint | null {
    const v = this.readU64();
    return v === null ? null : BigInt.asIntN(64, v);
  }
  readF32(): number | null {
    const b = this.readBits(32);
    if (!b) return null;
    f32Buf.setUint8(0, b[0]);
    f32Buf.setUint8(1, b[1]);
    f32Buf.setUint8(2, b[2]);
    f32Buf.setUint8(3, b[3]);
    const v = f32Buf.getFloat32(0, true);
    return Number.isFinite(v) ? v : null; // readFLOAT rejects non-finite
  }
  readF64(): number | null {
    const b = this.readBits(64);
    if (!b) return null;
    for (let i = 0; i < 8; i++) f64Buf.setUint8(i, b[i]);
    const v = f64Buf.getFloat64(0, true);
    return Number.isFinite(v) ? v : null;
  }

  readUINT8 = this.readU8;
  readUINT16 = this.readU16;
  readUINT32 = this.readU32;
  readUINT64 = this.readU64;
  readINT8 = this.readI8;
  readINT16 = this.readI16;
  readINT32 = this.readI32;
  readINT64 = this.readI64;
  readFLOAT = this.readF32;
  readDOUBLE = this.readF64;

  // ------------------------------------------------------------------
  // Single bit (Write<bool> / writeBIT)
  // ------------------------------------------------------------------

  writeBit(v: boolean): void {
    this.ensure(1);
    const mod8 = this.bitsUsed & 7;
    if (mod8 === 0) {
      this.buf[this.bitsUsed >> 3] = v ? 0x80 : 0x00;
    } else if (v) {
      this.buf[this.bitsUsed >> 3] |= 0x80 >> mod8;
    }
    this.bitsUsed++;
  }
  writeBIT = this.writeBit;

  readBitAsBool(): boolean | null {
    return this.readBit();
  }
  readBIT = this.readBitAsBool;

  // ------------------------------------------------------------------
  // Vectors / quats (raw forms)
  // ------------------------------------------------------------------

  writeVec2(v: Vector2): void {
    this.writeF32(v.x);
    this.writeF32(v.y);
  }
  writeVEC2 = this.writeVec2;

  writeVec3(v: Vector3): void {
    this.writeF32(v.x);
    this.writeF32(v.y);
    this.writeF32(v.z);
  }
  writeVEC3 = this.writeVec3;

  writeVec4(v: Vector4): void {
    this.writeF32(v.x);
    this.writeF32(v.y);
    this.writeF32(v.z);
    this.writeF32(v.w);
  }
  writeVEC4 = this.writeVec4;

  readVec2(): Vector2 | null {
    const x = this.readF32();
    const y = this.readF32();
    if (x === null || y === null) return null;
    return { x, y };
  }
  readVEC2 = this.readVec2;

  /** readVEC3: raw 3 floats; rejects non-finite. */
  readVec3(): Vector3 | null {
    const x = this.readF32();
    const y = this.readF32();
    const z = this.readF32();
    if (x === null || y === null || z === null) return null;
    return { x, y, z };
  }
  readVEC3 = this.readVec3;

  /**
   * readPosVEC3: raw 3 floats plus the server's position sanity range:
   * |x|,|y| < 20000, -1000 < z < 200000.
   */
  readPosVec3(): Vector3 | null {
    const v = this.readVec3();
    if (!v) return null;
    if (v.x < 20000 && v.x > -20000 && v.y < 20000 && v.y > -20000 && v.z < 200000 && v.z > -1000) return v;
    return null;
  }
  readPosVEC3 = this.readPosVec3;

  /** readVelVEC3: raw 3 floats, |v| <= 100. */
  readVelVec3(): Vector3 | null {
    const v = this.readVec3();
    if (!v) return null;
    const dot = v.x * v.x + v.y * v.y + v.z * v.z;
    if (dot <= 100 * 100) return v;
    return null;
  }
  readVelVEC3 = this.readVelVec3;

  readVec4(): Vector4 | null {
    const x = this.readF32();
    const y = this.readF32();
    const z = this.readF32();
    const w = this.readF32();
    if (x === null || y === null || z === null || w === null) return null;
    return { x, y, z, w };
  }
  readVEC4 = this.readVec4;

  /**
   * readGTAQuat: raw 4 floats in glm::quat MEMORY order, which open.mp forces to
   * **w, x, y, z** (SDK CMakeLists `GLM_FORCE_QUAT_DATA_WXYZ`; `readGTAQuat` is a
   * raw `Read(data.q)` memcpy in the network fork's bitstream.hpp). This is the
   * CLIENT -> SERVER quaternion form (packet 207/200) and the raw `Vector4`
   * quat of trailer sync 210 (`glm::quat(Quat[0], Quat[1], Quat[2], Quat[3])`
   * = the (w, x, y, z) constructor in vehicle.cpp). Was wrongly x,y,z,w until
   * 2026-10-16 — never golden-verified, only self-consistent.
   */
  readGTAQuat(): Quat | null {
    const w = this.readF32();
    const x = this.readF32();
    const y = this.readF32();
    const z = this.readF32();
    if (w === null || x === null || y === null || z === null) return null;
    if (!isFiniteNum(x, y, z, w)) return null;
    return { x, y, z, w };
  }

  /** writeRawQuat: the client->server raw quaternion (w, x, y, z floats) — the inverse of {@link readGTAQuat}. */
  writeRawQuat(q: Quat): void {
    this.writeF32(q.w);
    this.writeF32(q.x);
    this.writeF32(q.y);
    this.writeF32(q.z);
  }

  // ------------------------------------------------------------------
  // Compressed float / vector / quaternion (server -> client forms)
  // ------------------------------------------------------------------

  /** WriteCompressed<float>: u16 = trunc_f32((clamp(v,-1,1) + 1) * 32767.5). */
  writeCompressedF32(v: number): void {
    v = Math.fround(v);
    if (v < -1) v = -1;
    if (v > 1) v = 1;
    // Exact float32 arithmetic: products/sums of f32 values are exact in
    // float64, so fround() after each step reproduces C++ float math; the
    // C++ cast to unsigned short TRUNCATES (no rounding).
    const u = Math.trunc(Math.fround(Math.fround(v + 1.0) * 32767.5));
    this.writeU16(u & 0xffff);
  }

  readCompressedF32(): number | null {
    const u = this.readU16();
    if (u === null) return null;
    return u / 32767.5 - 1;
  }

  /** WriteNormVector: sign bit of x; y/z each as zero-flag + optional compressed float. */
  writeNormVector(x: number, y: number, z: number): void {
    x = Math.min(1, Math.max(-1, x));
    y = Math.min(1, Math.max(-1, y));
    z = Math.min(1, Math.max(-1, z));
    this.writeBit(x < 0);
    if (y === 0) {
      this.writeBit(true);
    } else {
      this.writeBit(false);
      this.writeCompressedF32(y);
    }
    if (z === 0) {
      this.writeBit(true);
    } else {
      this.writeBit(false);
      this.writeCompressedF32(z);
    }
  }

  readNormVector(): Vector3 | null {
    const xNeg = this.readBit();
    if (xNeg === null) return null;
    const yZero = this.readBit();
    if (yZero === null) return null;
    let y = 0;
    if (!yZero) {
      const cy = this.readCompressedF32();
      if (cy === null) return null;
      y = cy;
    }
    const zZero = this.readBit();
    if (zZero === null) return null;
    let z = 0;
    if (!zZero) {
      const cz = this.readCompressedF32();
      if (cz === null) return null;
      z = cz;
    }
    let x = Math.sqrt(1 - y * y - z * z);
    if (xNeg) x = -x;
    return { x, y, z };
  }

  /** WriteVector: f32 magnitude + 3 compressed unit components. */
  writeVector(x: number, y: number, z: number): void {
    const magnitude = f32Length(x, y, z);
    this.writeF32(magnitude);
    if (magnitude > 0) {
      this.writeCompressedF32(Math.fround(x / magnitude));
      this.writeCompressedF32(Math.fround(y / magnitude));
      this.writeCompressedF32(Math.fround(z / magnitude));
    }
  }

  readVector(): Vector3 | null {
    const magnitude = this.readF32();
    if (magnitude === null) return null;
    if (magnitude !== 0) {
      const cx = this.readCompressedF32();
      const cy = this.readCompressedF32();
      const cz = this.readCompressedF32();
      if (cx === null || cy === null || cz === null) return null;
      return { x: cx * magnitude, y: cy * magnitude, z: cz * magnitude };
    }
    return { x: 0, y: 0, z: 0 };
  }

  /** writeCompressedVEC3: like WriteVector but with the epsilon guard. */
  writeCompressedVec3(v: Vector3): void {
    const magnitude = f32Length(v.x, v.y, v.z);
    this.writeF32(magnitude);
    if (magnitude > COMPRESSED_VEC_MAGNITUDE_EPSILON) {
      this.writeCompressedF32(Math.fround(v.x / magnitude));
      this.writeCompressedF32(Math.fround(v.y / magnitude));
      this.writeCompressedF32(Math.fround(v.z / magnitude));
    }
  }
  writeCompressedVEC3 = this.writeCompressedVec3;

  /** WriteNormQuat: 4 sign bits (w,x,y,z) + u16(|x|*65535) + u16(|y|*65535) + u16(|z|*65535). */
  writeNormQuat(w: number, x: number, y: number, z: number): void {
    this.writeBit(w < 0);
    this.writeBit(x < 0);
    this.writeBit(y < 0);
    this.writeBit(z < 0);
    this.writeU16(Math.trunc(Math.fround(Math.abs(x) * 65535)) & 0xffff);
    this.writeU16(Math.trunc(Math.fround(Math.abs(y) * 65535)) & 0xffff);
    this.writeU16(Math.trunc(Math.fround(Math.abs(z) * 65535)) & 0xffff);
  }

  readNormQuat(): Quat | null {
    const cwNeg = this.readBit();
    const cxNeg = this.readBit();
    const cyNeg = this.readBit();
    const czNeg = this.readBit();
    if (cwNeg === null || cxNeg === null || cyNeg === null || czNeg === null) return null;
    const cx = this.readU16();
    const cy = this.readU16();
    const cz = this.readU16();
    if (cx === null || cy === null || cz === null) return null;
    let x = cx / 65535;
    let y = cy / 65535;
    let z = cz / 65535;
    if (cxNeg) x = -x;
    if (cyNeg) y = -y;
    if (czNeg) z = -z;
    let difference = 1 - x * x - y * y - z * z;
    if (difference < 0) difference = 0;
    let w = Math.sqrt(difference);
    if (cwNeg) w = -w;
    return { x, y, z, w };
  }

  /** writeGTAQuat (server -> client compressed quaternion). */
  writeGTAQuat(q: Quat): void {
    this.writeNormQuat(q.w, q.x, q.y, q.z);
  }

  // ------------------------------------------------------------------
  // Percent pair (health/armour)
  // ------------------------------------------------------------------

  /**
   * writeCompressedPercentPair (server -> client): ONE byte.
   * High nibble = health, low nibble = armour, each `v >= 100 ? 0x0F : ceildiv((int)v, 7)`.
   */
  writeCompressedPercentPair(v: Vector2): void {
    const nib = (n: number): number => {
      const t = Math.trunc(n); // (int) cast truncates
      return n >= 100 ? 0x0f : Math.trunc((t + 6) / 7) & 0x0f; // CEILDIV
    };
    this.writeU8(((nib(v.x) << 4) | nib(v.y)) & 0xff);
  }
  writeCompressedPercentPairAlias = this.writeCompressedPercentPair;

  /**
   * readCompressedPercentPair (client -> server): TWO raw bytes (health, armour).
   */
  readCompressedPercentPair(): Vector2 | null {
    const health = this.readU8();
    if (health === null) return null;
    const armour = this.readU8();
    if (armour === null) return null;
    return { x: health, y: armour };
  }

  // ------------------------------------------------------------------
  // Compressed unsigned/signed integers (RakNet WriteCompressed<T>)
  // ------------------------------------------------------------------

  /**
   * RakNet WriteCompressed for unsigned integrals of `byteLength` bytes
   * (value given little-endian in `le`).  Upper zero bytes collapse to a
   * single 1 bit; the final byte collapses to 4 bits when its high nibble
   * is zero.
   */
  writeCompressedUintLE(le: Uint8Array, signed: boolean): void {
    const size = le.length;
    let currentByte = size - 1;
    const byteMatch = signed ? 0xff : 0x00;
    while (currentByte > 0) {
      if (le[currentByte] === byteMatch) {
        this.writeBit(true);
      } else {
        this.writeBit(false);
        this.writeBits(le.subarray(0, currentByte + 1), (currentByte + 1) << 3, true);
        return;
      }
      currentByte--;
    }
    if ((signed && (le[0] & 0xf0) === 0xf0) || (!signed && (le[0] & 0xf0) === 0x00)) {
      this.writeBit(true);
      this.writeBits(le.subarray(0, 1), 4, true);
    } else {
      this.writeBit(false);
      this.writeBits(le.subarray(0, 1), 8, true);
    }
  }

  readCompressedUintLE(byteLength: number, signed: boolean): Uint8Array | null {
    const out = new Uint8Array(byteLength);
    const byteMatch = signed ? 0xff : 0x00;
    const halfByteMatch = signed ? 0xf0 : 0x00;
    let currentByte = byteLength - 1;
    while (currentByte > 0) {
      const b = this.readBit();
      if (b === null) return null;
      if (b) {
        out[currentByte] = byteMatch;
        currentByte--;
      } else {
        const rest = this.readBits((currentByte + 1) << 3, true);
        if (!rest) return null;
        out.set(rest.subarray(0, currentByte + 1));
        return out;
      }
    }
    if (this.readOffset + 1 > this.bitsUsed) return null;
    const b = this.readBit();
    if (b === null) return null;
    if (b) {
      const half = this.readBits(4, true);
      if (!half) return null;
      out[currentByte] = half[0] | halfByteMatch;
    } else {
      const full = this.readBits(8, true);
      if (!full) return null;
      out[currentByte] = full[0];
    }
    return out;
  }

  /** WriteCompressed<uint16_t> as used by StringCompressor::EncodeString. */
  writeCompressedU16(v: number): void {
    this.writeCompressedUintLE(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff), false);
  }

  readCompressedU16(): number | null {
    const b = this.readCompressedUintLE(2, false);
    return b ? b[0] | (b[1] << 8) : null;
  }

  writeCompressedU32(v: number): void {
    this.writeCompressedUintLE(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff), false);
  }

  readCompressedU32(): number | null {
    const b = this.readCompressedUintLE(4, false);
    return b ? (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0 : null;
  }

  // ------------------------------------------------------------------
  // Dynamic strings (length prefix + raw bytes, no NUL)
  // ------------------------------------------------------------------

  writeDynStr8(s: string): void {
    const bytes = asciiBytes(s);
    this.writeU8(bytes.length);
    this.writeBits(bytes, bytes.length << 3);
  }
  writeDynStr16(s: string): void {
    const bytes = asciiBytes(s);
    this.writeU16(bytes.length);
    this.writeBits(bytes, bytes.length << 3);
  }
  writeDynStr32(s: string): void {
    const bytes = asciiBytes(s);
    this.writeU32(bytes.length);
    this.writeBits(bytes, bytes.length << 3);
  }

  readDynStr8(): string | null {
    return this.readDynamicStr(1);
  }
  readDynStr16(): string | null {
    return this.readDynamicStr(2);
  }
  readDynStr32(): string | null {
    return this.readDynamicStr(4);
  }

  private readDynamicStr(lenBytes: number): string | null {
    const len = lenBytes === 1 ? this.readU8() : lenBytes === 2 ? this.readU16() : this.readU32();
    if (len === null) return null;
    if (len > bitsToBytes(this.getNumberOfUnreadBits())) return null;
    const data = this.readBits(len << 3, true);
    if (!data) return null;
    return latin1(data.subarray(0, len));
  }

  /** writeArray(Span<T>) — raw bytes of a fixed array. */
  writeBytes(bytes: Uint8Array): void {
    this.writeBits(bytes, bytes.length << 3);
  }

  /** readArray(Span<T>) — read exactly `count` bytes; null on underflow. */
  readBytes(count: number): Uint8Array | null {
    if (count * 1 > bitsToBytes(this.getNumberOfUnreadBits())) return null;
    const b = this.readBits(count << 3, true);
    return b ? b.subarray(0, count) : null;
  }

  /** writeArray for arrays of u16 (little-endian pairs), e.g. skill levels. */
  writeU16Array(vals: readonly number[]): void {
    for (const v of vals) this.writeU16(v);
  }

  readU16Array(count: number): number[] | null {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const v = this.readU16();
      if (v === null) return null;
      out.push(v);
    }
    return out;
  }

  /** writeArray for arrays of u32, e.g. class weapons/ammo. */
  writeU32Array(vals: readonly number[]): void {
    for (const v of vals) this.writeU32(v);
  }

  readU32Array(count: number): number[] | null {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const v = this.readU32();
      if (v === null) return null;
      out.push(v);
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Huffman-compressed strings (WriteCompressedStr / ReadCompressedStr)
  // ------------------------------------------------------------------

  writeCompressedStr(s: string): void {
    const encoded = huffmanEncodeArray(asciiBytes(s));
    const stringBitLength = encoded.bits;
    this.writeCompressedU16(stringBitLength);
    this.writeBits(encoded.bytes, stringBitLength, true);
  }
  WriteCompressedStr = this.writeCompressedStr;

  /**
   * ReadCompressedStr.  `maxChars` mirrors the C++ DecodeString buffer size
   * (the string is truncated to maxChars-1, remaining bits skipped).
   */
  readCompressedStr(maxChars: number): string | null {
    const stringBitLength = this.readCompressedU16();
    if (stringBitLength === null) return null;
    if (this.getNumberOfUnreadBits() < stringBitLength) return null;
    const decoded = huffmanDecodeArray(this, stringBitLength, maxChars - 1);
    if (decoded === null) return null;
    return latin1(decoded);
  }
  ReadCompressedStr = this.readCompressedStr;
}

// ----------------------------------------------------------------------
// ASCII helpers
// ----------------------------------------------------------------------

export function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i] = c & 0xff;
  }
  return out;
}

export function latin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

// ----------------------------------------------------------------------
// Huffman tree (RakNet StringCompressor, English frequency table)
// ----------------------------------------------------------------------

/**
 * The exact `englishCharacterFrequencies[256]` table from open.mp-network
 * Encoding/str_compress.cpp.  Zero entries become weight 1 when the tree is
 * generated.  Do not reorder — the tree (and thus the wire encoding) is a
 * direct function of this table and the insertion algorithm below.
 */
export const ENGLISH_CHARACTER_FREQUENCIES: readonly number[] = (() => {
  const compact = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 722, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 11084, 58, 63,
    1, 0, 31, 0, 317, 64, 64, 44, 0, 695, 62, 980, 266, 69, 67, 56, 7, 73, 3, 14, 2, 69, 1, 167, 9, 1, 2, 25, 94, 0,
    195, 139, 34, 96, 48, 103, 56, 125, 653, 21, 5, 23, 64, 85, 44, 34, 7, 92, 76, 147, 12, 14, 57, 15, 39, 15, 1, 1,
    1, 2, 3, 0, 3611, 845, 1077, 1884, 5870, 841, 1057, 2501, 3212, 164, 531, 2019, 1330, 3056, 4037, 848, 47, 2586,
    2919, 4771, 1707, 535, 1106, 152, 1243, 100, 0, 2, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ];
  // The compact list above is exactly 256 entries; pad defensively.
  while (compact.length < 256) compact.push(0);
  return compact.slice(0, 256);
})();

interface HuffNode {
  weight: number;
  value: number; // byte value for leaves
  left: HuffNode | null;
  right: HuffNode | null;
  parent: HuffNode | null;
}

interface EncodingEntry {
  /** Bits packed MSB-first. */
  bytes: Uint8Array;
  bitLength: number;
}

interface HuffmanTree {
  root: HuffNode;
  encodingTable: EncodingEntry[];
}

let cachedTree: HuffmanTree | null = null;

function buildHuffmanTree(): HuffmanTree {
  const leaves: HuffNode[] = [];
  const list: HuffNode[] = [];

  const insertSorted = (node: HuffNode): void => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].weight >= node.weight) {
        list.splice(i, 0, node);
        return;
      }
    }
    list.push(node);
  };

  for (let counter = 0; counter < 256; counter++) {
    const node: HuffNode = {
      weight: Math.max(1, ENGLISH_CHARACTER_FREQUENCIES[counter]),
      value: counter,
      left: null,
      right: null,
      parent: null,
    };
    leaves[counter] = node;
    insertSorted(node);
  }

  let root: HuffNode;
  for (;;) {
    const lesser = list.shift()!;
    const greater = list.shift()!;
    const node: HuffNode = {
      weight: lesser.weight + greater.weight,
      value: -1,
      left: lesser,
      right: greater,
      parent: null,
    };
    lesser.parent = node;
    greater.parent = node;
    if (list.length === 0) {
      root = node;
      root.parent = null;
      break;
    }
    insertSorted(node);
  }

  const encodingTable: EncodingEntry[] = [];
  for (let counter = 0; counter < 256; counter++) {
    const path: boolean[] = [];
    let current = leaves[counter];
    do {
      if (current.parent!.left === current) path.push(false);
      else path.push(true);
      current = current.parent!;
    } while (current !== root);
    // path is leaf->root; write root->leaf order.
    const bitLength = path.length;
    const byteCount = bitsToBytes(bitLength);
    const bytes = new Uint8Array(byteCount);
    for (let i = 0; i < bitLength; i++) {
      const bit = path[bitLength - 1 - i];
      if (bit) bytes[i >> 3] |= 0x80 >> (i & 7);
    }
    encodingTable[counter] = { bytes, bitLength };
  }

  return { root, encodingTable };
}

function tree(): HuffmanTree {
  if (!cachedTree) cachedTree = buildHuffmanTree();
  return cachedTree;
}

function huffmanEncodeArray(input: Uint8Array): { bytes: Uint8Array; bits: number } {
  const { encodingTable } = tree();
  const out = new BitStream(Math.max(32, input.length * 2));
  for (let i = 0; i < input.length; i++) {
    const e = encodingTable[input[i]];
    out.writeBits(e.bytes, e.bitLength, false); // left aligned
  }
  if (out.getNumberOfBitsUsed() % 8 !== 0) {
    const remainingBits = 8 - (out.getNumberOfBitsUsed() % 8);
    for (let counter = 0; counter < 256; counter++) {
      if (encodingTable[counter].bitLength > remainingBits) {
        out.writeBits(encodingTable[counter].bytes, remainingBits, false);
        break;
      }
    }
  }
  return { bytes: out.toBytes(), bits: out.getNumberOfBitsUsed() };
}

/**
 * Decode `sizeInBits` bits of huffman data from `input`, up to `maxChars`
 * bytes; skips any leftover bits (mirrors DecodeArray with skip=true).
 */
function huffmanDecodeArray(input: BitStream, sizeInBits: number, maxChars: number): Uint8Array | null {
  const { root } = tree();
  const out = new Uint8Array(Math.max(0, maxChars));
  let writeIndex = 0;
  let current = root;
  let remaining = sizeInBits;
  while (remaining > 0) {
    if (writeIndex === maxChars) {
      input.ignoreBits(remaining);
      remaining = 0;
      break;
    }
    const bit = input.readBit();
    if (bit === null) return null;
    current = bit ? current.right! : current.left!;
    if (current.left === null && current.right === null) {
      out[writeIndex++] = current.value;
      current = root;
    }
    remaining--;
  }
  return out.subarray(0, writeIndex);
}
