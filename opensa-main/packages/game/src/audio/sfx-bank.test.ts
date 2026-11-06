import { describe, expect, it } from 'vitest';

import {
  BANK_HEADER_BYTES,
  BANK_LOOKUP_ENTRY_BYTES,
  type BankLookupEntry,
  PAK_FILE_ENTRY_BYTES,
  parseBankLookup,
  parsePakFiles,
  parseSfxBank,
  readSoundPcm,
} from './sfx-bank';

/**
 * A minimal but structurally faithful pak: one bank with `soundRates.length` sounds of `bytesPerSound`
 * PCM each, plus an optional zero-filled pad after the last sound (real banks carry trailing slack).
 */
function buildPak(opts: {
  bankOffset?: number;
  bytesPerSound?: number;
  loopStart?: number;
  padBytes?: number;
  soundRates: number[];
  trailingJunk?: number;
}): Uint8Array {
  const { soundRates } = opts;
  const bytesPerSound = opts.bytesPerSound ?? 8;
  const padBytes = opts.padBytes ?? 0;
  const dataBytes = soundRates.length * bytesPerSound + padBytes;
  const bankOffset = opts.bankOffset ?? 0;
  const out = new Uint8Array(bankOffset + BANK_HEADER_BYTES + dataBytes + (opts.trailingJunk ?? 0));
  const view = new DataView(out.buffer);
  view.setInt16(bankOffset, soundRates.length, true);
  soundRates.forEach((rate, i) => {
    const item = bankOffset + 4 + i * 12;
    out.set(soundItem(i * bytesPerSound, i === 0 ? (opts.loopStart ?? -1) : -1, rate), item);
  });
  // Distinct PCM (a rising ramp per sound) so readSoundPcm can be checked against offsets.
  for (let i = 0; i < soundRates.length; i += 1) {
    for (let b = 0; b < bytesPerSound; b += 2) {
      view.setInt16(bankOffset + BANK_HEADER_BYTES + i * bytesPerSound + b, (i + 1) * 1000 + b, true);
    }
  }

  return out;
}

/** A `BankLkup.dat` with one entry pointing at the given pak/offset/size. */
function lookupFor(entry: BankLookupEntry): Uint8Array {
  const out = new Uint8Array(BANK_LOOKUP_ENTRY_BYTES);
  out[0] = entry.pakFileNo;
  const view = new DataView(out.buffer);
  view.setUint32(4, entry.offset, true);
  view.setUint32(8, entry.size, true);

  return out;
}

/** A `PakFiles.dat` naming the given paks. */
function pakFilesFor(names: readonly string[]): Uint8Array {
  const out = new Uint8Array(names.length * PAK_FILE_ENTRY_BYTES);
  names.forEach((name, i) => {
    out.set(
      [...name].map((c) => c.charCodeAt(0)),
      i * PAK_FILE_ENTRY_BYTES,
    );
    out[i * PAK_FILE_ENTRY_BYTES + name.length] = 0; // NUL terminator
  });

  return out;
}

/** One 12-byte sound item: offset u32 | loopStart i32 | sampleRate u16 | headroom i16. */
function soundItem(offset: number, loopStart: number, sampleRate: number, headroom = 0): number[] {
  return [
    offset & 0xff,
    (offset >>> 8) & 0xff,
    (offset >>> 16) & 0xff,
    (offset >>> 24) & 0xff,
    loopStart & 0xff,
    (loopStart >>> 8) & 0xff,
    (loopStart >>> 16) & 0xff,
    (loopStart >>> 24) & 0xff,
    sampleRate & 0xff,
    (sampleRate >>> 8) & 0xff,
    headroom & 0xff,
    (headroom >> 8) & 0xff,
  ];
}

describe('parsePakFiles', () => {
  describe('negative cases', () => {
    it('throws when the size is not a multiple of the entry size', () => {
      expect(() => parsePakFiles(new Uint8Array(10))).toThrow('not a multiple');
    });

    it('throws when an entry has an empty name', () => {
      const bytes = new Uint8Array(PAK_FILE_ENTRY_BYTES);
      expect(() => parsePakFiles(bytes)).toThrow('empty name');
    });
  });

  describe('positive cases', () => {
    it('reads the names in order with their index', () => {
      const paks = parsePakFiles(pakFilesFor(['FEET', 'GENRL', 'PAIN_A']));
      expect(paks.map((pak) => pak.name)).toEqual(['FEET', 'GENRL', 'PAIN_A']);
      expect(paks.map((pak) => pak.index)).toEqual([0, 1, 2]);
    });

    it('stops each name at its NUL terminator (the real files use 0xCD filler after it)', () => {
      const bytes = pakFilesFor(['FEET']);
      bytes.fill(0xcd, 5, 12);
      expect(parsePakFiles(bytes)[0].name).toBe('FEET');
    });
  });
});

describe('parseBankLookup', () => {
  describe('negative cases', () => {
    it('throws when the size is not a multiple of the entry size', () => {
      expect(() => parseBankLookup(new Uint8Array(13))).toThrow('not a multiple');
    });
  });

  describe('positive cases', () => {
    it('reads pakFileNo, byte offset and payload size per bank', () => {
      const bytes = (): Uint8Array => {
        const a = lookupFor({ offset: 0, pakFileNo: 1, size: 100 });
        const b = lookupFor({ offset: 4804 + 100, pakFileNo: 1, size: 200 });
        const out = new Uint8Array(24);
        out.set(a, 0);
        out.set(b, 12);

        return out;
      };
      const entries = parseBankLookup(bytes());
      expect(entries).toEqual([
        { offset: 0, pakFileNo: 1, size: 100 },
        { offset: 4904, pakFileNo: 1, size: 200 },
      ]);
    });
  });
});

describe('parseSfxBank', () => {
  describe('negative cases', () => {
    it('throws when the bank range exceeds the pak size', () => {
      const pak = buildPak({ soundRates: [16000] });
      expect(() => parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: pak.length + 1 })).toThrow('exceeds');
    });

    it('throws when the sound count exceeds the fixed table capacity', () => {
      const pak = buildPak({ soundRates: [16000] });
      new DataView(pak.buffer).setInt16(0, 401, true);
      expect(() => parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 8 })).toThrow('sound count');
    });

    it('throws when sound offsets are not strictly increasing', () => {
      const pak = buildPak({ bytesPerSound: 8, soundRates: [16000, 16000] });
      new DataView(pak.buffer).setUint32(4 + 12, 0, true); // sound 1 back to offset 0
      expect(() => parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 16 })).toThrow('strictly increasing');
    });

    it('throws when a sound end exceeds the bank payload', () => {
      const pak = buildPak({ bytesPerSound: 8, soundRates: [16000, 16000] });
      expect(() => parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 4 })).toThrow('exceeds the bank');
    });

    it('throws on an implausible sample rate', () => {
      const pak = buildPak({ soundRates: [50000] });
      expect(() => parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 8 })).toThrow('sample rate');
    });
  });

  describe('positive cases', () => {
    it('parses the sound table and derives each size from the next offset', () => {
      const pak = buildPak({ bytesPerSound: 8, soundRates: [16000, 17000, 18000], trailingJunk: 5 });
      const bank = parseSfxBank(pak, 0, { offset: 0, pakFileNo: 2, size: 24 });
      expect(bank.sounds.map((s) => s.offset)).toEqual([0, 8, 16]);
      expect(bank.sounds.map((s) => s.size)).toEqual([8, 8, 8]);
      expect(bank.sounds.map((s) => s.sampleRate)).toEqual([16000, 17000, 18000]);
      expect(bank.pakFileNo).toBe(2);
      expect(bank.bankId).toBe(0);
    });

    it('the last sound runs to the bank end including any trailing slack', () => {
      const pak = buildPak({ bytesPerSound: 8, padBytes: 32, soundRates: [16000, 16000] });
      const bank = parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 48 });
      expect(bank.sounds[1].size).toBe(40); // 8 of PCM + 32 of pad
    });

    it('parses a bank that does not start at offset 0', () => {
      const pak = buildPak({ bankOffset: 2048, soundRates: [16000, 16000] });
      const bank = parseSfxBank(pak, 7, { offset: 2048, pakFileNo: 0, size: 16 });
      expect(bank.sounds).toHaveLength(2);
      expect(bank.offset).toBe(2048);
    });

    it('exposes the loop start in samples, null for one-shots', () => {
      const pak = buildPak({ loopStart: 3, soundRates: [16000, 16000] });
      const bank = parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 16 });
      expect(bank.sounds[0].loopStart).toBe(3);
      expect(bank.sounds[1].loopStart).toBeNull();
    });

    it('drops a loop start that points outside the sound', () => {
      const pak = buildPak({ loopStart: 100, soundRates: [16000] });
      const bank = parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 8 });
      expect(bank.sounds[0].loopStart).toBeNull();
    });

    it('reads the headroom hint', () => {
      const pak = buildPak({ soundRates: [16000] });
      new DataView(pak.buffer).setInt16(4 + 10, -125, true);
      const bank = parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 8 });
      expect(bank.sounds[0].headroom).toBe(-125);
    });
  });
});

describe('readSoundPcm', () => {
  describe('negative cases', () => {
    it('throws for a sound index outside the table', () => {
      const pak = buildPak({ soundRates: [16000] });
      const bank = parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 8 });
      expect(() => readSoundPcm(pak, bank, 1)).toThrow('no sound 1');
    });
  });

  describe('positive cases', () => {
    it("slices each sound's PCM out of the pak payload", () => {
      const pak = buildPak({ bytesPerSound: 8, soundRates: [16000, 16000] });
      const bank = parseSfxBank(pak, 0, { offset: 0, pakFileNo: 0, size: 16 });
      expect([...readSoundPcm(pak, bank, 0)]).toEqual([1000, 1002, 1004, 1006]);
      expect([...readSoundPcm(pak, bank, 1)]).toEqual([2000, 2002, 2004, 2006]);
    });

    it('works through a subarray view sitting at an odd byte offset', () => {
      const pak = buildPak({ bytesPerSound: 8, soundRates: [16000, 16000] });
      const container = new Uint8Array(pak.length + 1);
      container.set(pak, 1);
      const shifted = container.subarray(1); // same bytes, odd buffer offset → copy path
      const bank = parseSfxBank(shifted, 0, { offset: 0, pakFileNo: 0, size: 16 });
      expect([...readSoundPcm(shifted, bank, 0)]).toEqual([1000, 1002, 1004, 1006]);
    });
  });
});
