/**
 * Pure parsers for GTA:SA's packed SFX audio (plan: audio foundation, track O1). The one-shot sounds live
 * in the flat `AUDIO/SFX/*` pak files (FEET, GENRL, PAIN_A — we never touch SCRIPT/SPC_*), indexed by two
 * small `AUDIO/CONFIG` tables. Derived from the SA decompilation (gta-reversed):
 *  - `Audio/Loaders/AEBankLoader.{h,cpp}` — `AEBankLookup` (BankLkup.dat, 12B/bank), `AEPakLookup`
 *    (PakFiles.dat, 52B/pak) and the on-disk bank header `AEAudioStream`.
 *  - `Audio/Loaders/AEMP3BankLoader.cpp` — how the header's sound table is consumed (sizes are derived
 *    from the NEXT sound's offset, the last sound runs to the bank end).
 *
 * On-disk layout (little-endian, all offsets in BYTES — verified against the real files: every bank's
 * offset equals the previous bank's offset + header + size, so banks are contiguous):
 *
 *   PakFiles.dat  → array of { char name[12]; u32 unused[10] }        (52B each; names NUL-padded)
 *   BankLkup.dat  → array of { u8 pakFileNo; u8 pad[3]; u32 offset; u32 size }  (12B each, bank id = index)
 *   SFX/<pak>     → per bank: { i16 numSounds; i16 pad; Sound[numSounds]…Sound[400] zero-padded; PCM data }
 *     Sound = { u32 offsetBytes (into the bank's PCM data); i32 loopStart (-1 = one-shot);
 *               u16 sampleRate; i16 headroom }                         (12B each)
 *
 * The header is always 4 + 400×12 = {@link BANK_HEADER_BYTES} bytes regardless of numSounds (the unused
 * table slots are zeroed — confirmed in the real FEET bytes). The PCM payload is mono 16-bit at the
 * sound's own sample rate (SA uses non-standard rates like 17 000/25 600 Hz). `loopStart` counts 16-bit
 * SAMPLES from the sound's start (the decomp converts it with `2 * loopOffset` in
 * `AEMP3BankLoader::UpdateVirtualChannels`).
 */

/** One bank-locality entry of `AUDIO/CONFIG/BankLkup.dat` (the array index IS the bank id). */
export interface BankLookupEntry {
  /** Byte offset of the bank's header inside that pak. */
  readonly offset: number;
  /** Which pak file the bank's bytes live in (index into {@link parsePakFiles}). */
  readonly pakFileNo: number;
  /** Byte size of the bank's PCM payload (the 4 804-byte header NOT included). */
  readonly size: number;
}

/** A pak-file entry of `AUDIO/CONFIG/PakFiles.dat`. */
export interface PakFileEntry {
  /** Its index (the `pakFileNo` `BankLkup.dat` references). */
  readonly index: number;
  /** Bare pak name (`FEET`, `GENRL`, …) — the file under `AUDIO/SFX/`. */
  readonly name: string;
}

/** A parsed bank: where it lives plus its sound table. */
export interface SfxBank {
  /** Global bank id (the index into BankLkup.dat — the `eSoundBank` value in the decomp). */
  readonly bankId: number;
  /** Byte offset of the bank's header inside the pak (payload starts at `offset + {@link BANK_HEADER_BYTES}`). */
  readonly offset: number;
  /** Which pak file the bank came from. */
  readonly pakFileNo: number;
  /** Byte size of the bank's PCM payload. */
  readonly size: number;
  readonly sounds: readonly SfxSound[];
}

/** One sound of a parsed bank — offsets/sizes in bytes, relative to the bank's PCM payload start. */
export interface SfxSound {
  /** The game's headroom hint, in 1/100 dB (`GetSoundHeadroom` returns headroom / 100). */
  readonly headroom: number;
  /** Loop start in 16-bit samples from the sound's start; null when the sound is one-shot. */
  readonly loopStart: null | number;
  /** Byte offset of this sound's PCM inside the bank payload. */
  readonly offset: number;
  /** Sample rate in Hz (SA uses arbitrary rates, e.g. 17 000). */
  readonly sampleRate: number;
  /** Byte size (next sound's offset, or the bank end for the last — matches the game's own derivation). */
  readonly size: number;
}

/** Size of the fixed bank header: i16 count + i16 pad + 400 × 12-byte sound items (zero-padded). */
export const BANK_HEADER_BYTES = 4 + 400 * 12;

/** The engine's fixed sound-table capacity (`AE_BANK_MAX_NUM_SOUNDS`). */
export const MAX_BANK_SOUNDS = 400;

/** One `BankLkup.dat` entry. */
export const BANK_LOOKUP_ENTRY_BYTES = 12;

/** One `PakFiles.dat` entry. */
export const PAK_FILE_ENTRY_BYTES = 52;

/**
 * Sample-rate bounds outside which a parsed sound is considered corrupt (a misaligned parse yields
 * garbage rates). The floor is low on purpose: the SHIPPED VEHICLE_GEN bank carries real one-off
 * rates as low as 2021 Hz (verified against the retail files) among the usual 8k–44.1k.
 */
const MIN_SAMPLE_RATE = 1000;
const MAX_SAMPLE_RATE = 48000;

/** Parse `AUDIO/CONFIG/BankLkup.dat` → one entry per bank (array index = bank id). */
export function parseBankLookup(bytes: Uint8Array): readonly BankLookupEntry[] {
  if (bytes.length % BANK_LOOKUP_ENTRY_BYTES !== 0) {
    throw new Error(`BankLkup.dat size ${bytes.length} is not a multiple of ${BANK_LOOKUP_ENTRY_BYTES}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: BankLookupEntry[] = [];
  for (let i = 0; i * BANK_LOOKUP_ENTRY_BYTES < bytes.length; i += 1) {
    const base = i * BANK_LOOKUP_ENTRY_BYTES;
    entries.push({
      offset: view.getUint32(base + 4, true),
      pakFileNo: bytes[base],
      size: view.getUint32(base + 8, true),
    });
  }

  return entries;
}

/** Parse `AUDIO/CONFIG/PakFiles.dat` → the pak names in file order (index = `pakFileNo`). */
export function parsePakFiles(bytes: Uint8Array): readonly PakFileEntry[] {
  if (bytes.length % PAK_FILE_ENTRY_BYTES !== 0) {
    throw new Error(`PakFiles.dat size ${bytes.length} is not a multiple of ${PAK_FILE_ENTRY_BYTES}`);
  }
  const paks: PakFileEntry[] = [];
  for (let i = 0; i * PAK_FILE_ENTRY_BYTES < bytes.length; i += 1) {
    const base = i * PAK_FILE_ENTRY_BYTES;
    let end = base;
    while (end < base + 12 && bytes[end] !== 0) {
      end += 1;
    }
    const name = String.fromCharCode(...bytes.subarray(base, end));
    if (name.length === 0) {
      throw new Error(`PakFiles.dat entry ${i} has an empty name`);
    }
    paks.push({ index: i, name });
  }

  return paks;
}

/**
 * Parse one bank's header + sound table out of its pak. `pakBytes` is the whole SFX pak file,
 * `entry` the bank's `BankLkup.dat` row, `bankId` its global id. Throws on structurally impossible
 * data (bad count, non-monotonic or out-of-bounds offsets, insane sample rates).
 */
export function parseSfxBank(pakBytes: Uint8Array, bankId: number, entry: BankLookupEntry): SfxBank {
  const dataEnd = entry.offset + BANK_HEADER_BYTES + entry.size;
  if (entry.offset < 0 || dataEnd > pakBytes.length) {
    throw new Error(`bank ${bankId} [${entry.offset}, ${dataEnd}) exceeds the pak (${pakBytes.length} bytes)`);
  }
  const view = new DataView(pakBytes.buffer, pakBytes.byteOffset, pakBytes.byteLength);
  const numSounds = view.getInt16(entry.offset, true);
  if (numSounds < 0 || numSounds > MAX_BANK_SOUNDS) {
    throw new Error(`bank ${bankId} has an implausible sound count ${numSounds}`);
  }

  // Offsets come as a running table; each sound's size is the next offset (the last runs to the bank end).
  const offsets: number[] = [];
  for (let i = 0; i < numSounds; i += 1) {
    const item = entry.offset + 4 + i * 12;
    offsets.push(view.getUint32(item, true));
  }
  const sounds: SfxSound[] = offsets.map((offset, i) => {
    const item = entry.offset + 4 + i * 12;
    const next = i + 1 < numSounds ? offsets[i + 1] : entry.size;
    const sampleRate = view.getUint16(item + 8, true);
    const loopStart = view.getInt32(item + 4, true);
    if (offset >= next) {
      throw new Error(`bank ${bankId} sound ${i}: offsets are not strictly increasing (${offset} >= ${next})`);
    }
    if (next > entry.size) {
      throw new Error(`bank ${bankId} sound ${i}: end ${next} exceeds the bank payload ${entry.size}`);
    }
    if (sampleRate < MIN_SAMPLE_RATE || sampleRate > MAX_SAMPLE_RATE) {
      throw new Error(`bank ${bankId} sound ${i}: implausible sample rate ${sampleRate}`);
    }
    const size = next - offset;

    return {
      headroom: view.getInt16(item + 10, true),
      loopStart: loopStart >= 0 && loopStart * 2 < size ? loopStart : null,
      offset,
      sampleRate,
      size,
    };
  });

  return { bankId, offset: entry.offset, pakFileNo: entry.pakFileNo, size: entry.size, sounds };
}

/** The PCM slice of one sound of a parsed bank, as a little-endian `Int16Array` (a view when possible). */
export function readSoundPcm(pakBytes: Uint8Array, bank: SfxBank, soundIndex: number): Int16Array {
  const sound = bank.sounds[soundIndex];
  if (!sound) {
    throw new Error(`bank ${bank.bankId} has no sound ${soundIndex} (${bank.sounds.length} sounds)`);
  }
  const start = bank.offset + BANK_HEADER_BYTES + sound.offset;
  const samples = sound.size >> 1;
  // Zero-copy fast path when the slice is 2-byte aligned inside the underlying buffer (the usual case);
  // fall back to an element copy when the pak bytes sit at an odd offset (e.g. a Node pooled Buffer).
  const absolute = pakBytes.byteOffset + start;
  if (absolute % 2 === 0 && start + samples * 2 <= pakBytes.byteLength) {
    return new Int16Array(pakBytes.buffer, absolute, samples);
  }
  const view = new DataView(pakBytes.buffer, pakBytes.byteOffset, pakBytes.byteLength);
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i += 1) {
    out[i] = view.getInt16(start + i * 2, true);
  }

  return out;
}
