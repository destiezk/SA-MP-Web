import { describe, expect, it } from 'vitest';

import type { AudioBufferSourceLike, SfxAudioContext, SfxSoundRef } from './audio.system';

import { SfxAudioSystem } from './audio.system';
import { BANK_HEADER_BYTES, PAK_FILE_ENTRY_BYTES } from './sfx-bank';

/** A recorded buffer source — the mock's unit of playback observation. */
interface MockSource {
  bufferChannels: Float32Array | null;
  gain: MockGain | null;
  loop: boolean;
  loopStart: number;
  onended: (() => void) | null;
  panner: MockPanner | null;
  playbackRate: number;
  started: boolean;
  stopped: boolean;
}

class MockGain {
  readonly gain = { value: 1 };
  readonly inputs: unknown[] = [];

  connect(node: unknown): unknown {
    this.inputs.push(node);

    return node;
  }

  disconnect(): void {
    this.inputs.length = 0;
  }
}

class MockPanner {
  readonly inputs: unknown[] = [];
  readonly maxDistance = 0;
  /** The source record that connected into this panner (set by the mock's connect wiring). */
  owner: MockSource | null = null;
  panningModel = 'HRTF';
  readonly positionX = { value: 0 };
  readonly positionY = { value: 0 };
  readonly positionZ = { value: 0 };
  readonly refDistance = 0;
  readonly rolloffFactor = 0;

  connect(node: unknown): unknown {
    this.inputs.push(node);
    if (node instanceof MockGain && this.owner) {
      this.owner.gain = node; // source → panner → gain: the gain belongs to the owning source
    }

    return node;
  }

  disconnect(): void {
    this.inputs.length = 0;
  }
}

/** The mock AudioContext: records every source/gain/panner it creates. */
class MockAudioContext implements SfxAudioContext {
  currentTime = 0;
  readonly destination = { destination: true };
  readonly gains: MockGain[] = [];
  readonly listener = {
    forwardX: { value: 0 },
    forwardY: { value: 0 },
    forwardZ: { value: -1 },
    positionX: { value: 0 },
    positionY: { value: 0 },
    positionZ: { value: 0 },
    upX: { value: 0 },
    upY: { value: 1 },
    upZ: { value: 0 },
  };
  readonly panners: MockPanner[] = [];
  readonly sources: MockSource[] = [];
  state: 'closed' | 'running' | 'suspended' = 'suspended';

  createBuffer(channels: number, length: number, sampleRate: number): MockBuffer {
    return new MockBuffer(length, sampleRate);
  }

  createBufferSource(): AudioBufferSourceLike {
    const record: MockSource = {
      bufferChannels: null,
      gain: null,
      loop: false,
      loopStart: 0,
      onended: null,
      panner: null,
      playbackRate: 1,
      started: false,
      stopped: false,
    };
    this.sources.push(record);
    let buffer: MockBuffer | null = null;
    const source: AudioBufferSourceLike = {
      set buffer(value: MockBuffer | null) {
        buffer = value;
        record.bufferChannels = value ? value.channels[0] : null;
      },
      get buffer(): MockBuffer | null {
        return buffer;
      },
      connect(node: unknown): unknown {
        if (node instanceof MockGain) {
          record.gain = node;
        }
        if (node instanceof MockPanner) {
          record.panner = node;
          node.owner = record;
        }

        return node;
      },
      disconnect(): void {
        record.gain = null;
        record.panner = null;
      },
      get loop(): boolean {
        return record.loop;
      },
      set loop(value: boolean) {
        record.loop = value;
      },
      get loopStart(): number {
        return record.loopStart;
      },
      set loopStart(value: number) {
        record.loopStart = value;
      },
      get onended(): (() => void) | null {
        return record.onended;
      },
      set onended(value: (() => void) | null) {
        record.onended = value;
      },
      playbackRate: {
        get value(): number {
          return record.playbackRate;
        },
        set value(v: number) {
          record.playbackRate = v;
        },
      },
      start(): void {
        record.started = true;
      },
      stop(): void {
        record.stopped = true;
        if (record.onended) {
          record.onended();
        }
      },
    };

    return source;
  }

  createGain(): MockGain {
    const gain = new MockGain();
    this.gains.push(gain);

    return gain;
  }

  createPanner(): MockPanner {
    const panner = new MockPanner();
    this.panners.push(panner);

    return panner;
  }

  /** Fire a source's `onended` the way the browser does when playback finishes. */
  fireEnded(index: number): void {
    this.sources[index].onended?.();
  }

  resume(): Promise<void> {
    this.state = 'running';

    return Promise.resolve();
  }
}

class MockBuffer {
  readonly channels: Float32Array[];

  get length(): number {
    return this.channels[0].length;
  }

  constructor(
    length: number,
    readonly sampleRate: number,
  ) {
    this.channels = [new Float32Array(length)];
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel];
  }
}

/** A hand-built two-pak SFX world served from an in-memory map. */
function buildWorld(opts: { soundsInBank?: number } = {}): {
  ctx: MockAudioContext;
  files: Map<string, Uint8Array>;
  reads: string[];
  system: SfxAudioSystem;
} {
  const sounds = opts.soundsInBank ?? 4;
  const bytesPerSound = 8;

  // PakFiles.dat: FEET (pak 0), GENRL (pak 1).
  const pakFiles = new Uint8Array(2 * PAK_FILE_ENTRY_BYTES);
  for (const [i, name] of ['FEET', 'GENRL'].entries()) {
    pakFiles.set(
      [...name].map((c) => c.charCodeAt(0)),
      i * PAK_FILE_ENTRY_BYTES,
    );
  }

  // One bank per pak, bank ids 0 (FEET) and 1 (GENRL), each with `sounds` sounds of ramped PCM.
  const buildPak = (): Uint8Array => {
    const out = new Uint8Array(BANK_HEADER_BYTES + sounds * bytesPerSound);
    const view = new DataView(out.buffer);
    view.setInt16(0, sounds, true);
    for (let i = 0; i < sounds; i += 1) {
      const item = 4 + i * 12;
      view.setUint32(item, i * bytesPerSound, true);
      view.setInt32(item + 4, i === 0 ? 2 : -1, true); // sound 0 loops from sample 2
      view.setUint16(item + 8, 16000, true);
      view.setInt16(item + 10, 0, true);
      view.setInt16(BANK_HEADER_BYTES + i * bytesPerSound, (i + 1) * 1000, true);
    }

    return out;
  };
  const feet = buildPak();
  const genrl = buildPak();

  // BankLkup.dat: bank 0 → FEET @0, bank 1 → GENRL @0.
  const lookup = new Uint8Array(24);
  lookup[12] = 1; // bank 1 lives in pak 1 (GENRL)
  new DataView(lookup.buffer).setUint32(8, sounds * bytesPerSound, true); // bank 0 size
  new DataView(lookup.buffer).setUint32(20, sounds * bytesPerSound, true); // bank 1 size

  const files = new Map<string, Uint8Array>([
    ['audio/config/banklkup.dat', lookup],
    ['audio/config/pakfiles.dat', pakFiles],
    ['audio/sfx/feet', feet],
    ['audio/sfx/genrl', genrl],
  ]);
  const reads: string[] = [];
  const ctx = new MockAudioContext();
  const system = new SfxAudioSystem({
    contextFactory: (): MockAudioContext => ctx,
    fileSource: (name): Promise<null | Uint8Array> => {
      reads.push(name);

      return Promise.resolve(files.get(name) ?? null);
    },
  });

  return { ctx, files, reads, system };
}

/** Flush the fire-and-forget promise chains (config → pak → decode → start). */
async function settle(times = 16): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

const FEET_0: SfxSoundRef = { bank: 0, sound: 0 };
const FEET_1: SfxSoundRef = { bank: 0, sound: 1 };
const GENRL_0: SfxSoundRef = { bank: 1, sound: 0 };

describe('SfxAudioSystem', () => {
  describe('negative cases', () => {
    it('records (not throws) when the audio config files are missing', async () => {
      const { system } = buildWorld();
      const empty = new Map<string, Uint8Array>();
      const broken = new SfxAudioSystem({
        contextFactory: (): MockAudioContext => new MockAudioContext(),
        fileSource: (name): Promise<null | Uint8Array> => Promise.resolve(empty.get(name) ?? null),
      });
      void system;
      broken.play(FEET_0);
      await settle();
      expect(broken.errors).toHaveLength(1);
      expect(broken.errors[0]).toContain('audio config missing');
    });

    it('records when the pak bytes are missing', async () => {
      const { files, system } = buildWorld();
      files.delete('audio/sfx/feet');
      system.play(FEET_0);
      await settle();
      expect(system.errors[0]).toContain('pak not found');
    });

    it('records when the sound index is outside the bank', async () => {
      const { system } = buildWorld();
      system.play({ bank: 0, sound: 99 });
      await settle();
      expect(system.errors[0]).toContain('no sound 99');
    });

    it('records when the bank id is outside BankLkup', async () => {
      const { system } = buildWorld();
      await expect(system.loadBank(777)).rejects.toThrow('unknown bank 777');
    });
  });

  describe('bank + buffer caching', () => {
    it('loads each pak exactly once across many plays', async () => {
      const { reads, system } = buildWorld();
      system.play(FEET_0);
      system.play(FEET_1);
      system.play(FEET_0);
      await settle();
      system.play(GENRL_0);
      await settle();
      const pakReads = reads.filter((name) => name.startsWith('audio/sfx/'));
      expect(pakReads).toEqual(['audio/sfx/feet', 'audio/sfx/genrl']);
    });

    it('retries a pak load that previously failed', async () => {
      const { files, system } = buildWorld();
      files.delete('audio/sfx/feet');
      system.play(FEET_0);
      await settle();
      files.set('audio/sfx/feet', files.get('audio/sfx/genrl')!); // any valid pak bytes
      system.play(FEET_0);
      await settle();
      expect(system.errors).toHaveLength(1); // only the first attempt failed
    });

    it('re-requests the config after a failed load', async () => {
      const empty = new Map<string, Uint8Array>();
      let failConfig = true;
      const system = new SfxAudioSystem({
        contextFactory: (): MockAudioContext => new MockAudioContext(),
        fileSource: (name): Promise<null | Uint8Array> =>
          failConfig && name.startsWith('audio/config')
            ? Promise.resolve(null)
            : Promise.resolve(empty.get(name) ?? null),
      });
      system.play(FEET_0);
      await settle();
      failConfig = false;
      empty.set('audio/config/pakfiles.dat', new Uint8Array(0)); // still broken, but re-attempted
      system.play(FEET_0);
      await settle();
      expect(system.errors).toHaveLength(2); // two distinct failures ⇒ the retry happened
    });
  });

  describe('one-shots', () => {
    it('decodes 16-bit PCM into a mono buffer at the sound sample rate and starts it', async () => {
      const { ctx, system } = buildWorld();
      system.play(FEET_1);
      await settle();
      expect(ctx.sources).toHaveLength(1);
      const source = ctx.sources[0];
      expect(source.started).toBe(true);
      expect(source.bufferChannels).not.toBeNull();
      expect(source.bufferChannels!.length).toBe(4); // 8 bytes / 2
      expect(source.bufferChannels![0]).toBeCloseTo(2000 / 32768, 8); // sound 1 starts at 2000
    });

    it('applies gain and playback rate to the voice', async () => {
      const { ctx, system } = buildWorld();
      system.play(FEET_0, { gain: 0.5, playbackRate: 1.25 });
      await settle();
      const gain = ctx.sources[0].gain!;
      expect(gain.gain.value).toBe(0.5);
      expect(ctx.sources[0].playbackRate).toBe(1.25);
    });

    it('routes positioned sounds through a panner set to the position', async () => {
      const { ctx, system } = buildWorld();
      system.play(FEET_0, { maxDistance: 90, minDistance: 8, position: { x: 10, y: 20, z: 30 } });
      await settle();
      const panner = ctx.sources[0].panner!;
      expect(panner.positionX.value).toBe(10);
      expect(panner.positionY.value).toBe(20);
      expect(panner.positionZ.value).toBe(30);
      expect(panner.refDistance).toBe(8);
      expect(panner.maxDistance).toBe(90);
    });

    it('creates no panner for non-positioned sounds', async () => {
      const { ctx, system } = buildWorld();
      system.play(FEET_0);
      await settle();
      expect(ctx.sources[0].panner).toBeNull();
      expect(ctx.panners).toHaveLength(0);
    });

    it('steals the oldest voice past the cap', async () => {
      const { ctx, files, system } = buildWorld();
      void system;
      const capped = new SfxAudioSystem({
        contextFactory: (): MockAudioContext => ctx,
        fileSource: (name): Promise<null | Uint8Array> => Promise.resolve(files.get(name) ?? null),
        maxVoices: 3,
      });
      await capped.preload(FEET_0);
      for (let i = 0; i < 5; i += 1) {
        capped.play(FEET_0);
        await settle();
      }
      const started = ctx.sources.filter((source) => source.started);
      expect(started).toHaveLength(5); // all five started…
      expect(started.filter((source) => source.stopped)).toHaveLength(2); // …but the 2 oldest were stolen
      expect(capped.activeVoices).toBe(3);
    });

    it('frees a voice when it ends', async () => {
      const { ctx, system } = buildWorld();
      system.play(FEET_0);
      await settle();
      expect(system.activeVoices).toBe(1);
      ctx.fireEnded(0); // the browser reports playback finished
      expect(system.activeVoices).toBe(0);
    });
  });

  describe('loops', () => {
    it('starts a loop with the sound loop start applied in seconds', async () => {
      const { ctx, system } = buildWorld();
      const id = system.startLoop(GENRL_0, { position: { x: 1, y: 2, z: 3 } });
      expect(id).toBeGreaterThan(0);
      await settle();
      const source = ctx.sources[0];
      expect(source.loop).toBe(true);
      expect(source.loopStart).toBeCloseTo(2 / 16000, 8); // sound 0 loops from sample 2 @16 kHz
      expect(source.panner!.positionX.value).toBe(1);
      expect(system.activeLoops).toBe(1);
    });

    it('updates position, rate and gain; applies updates arriving before the load too', async () => {
      const { ctx, system } = buildWorld();
      const id = system.startLoop(GENRL_0, { gain: 0.4 });
      system.updateLoop(id, { playbackRate: 0.9, position: { x: 5, y: 0, z: 0 } }); // pre-attach
      await settle();
      const source = ctx.sources[0];
      expect(source.playbackRate).toBe(0.9);
      expect(source.gain!.gain.value).toBe(0.4);
      expect(source.panner!.positionX.value).toBe(5);
      system.updateLoop(id, { gain: 0.7, playbackRate: 1.2, position: { x: 6, y: 0, z: 0 } });
      expect(source.gain!.gain.value).toBe(0.7);
      expect(source.playbackRate).toBe(1.2);
      expect(source.panner!.positionX.value).toBe(6);
    });

    it('stops a loop and disconnects its nodes; stopLoop is idempotent', async () => {
      const { ctx, system } = buildWorld();
      const id = system.startLoop(GENRL_0);
      await settle();
      const source = ctx.sources[0];
      expect(source.started).toBe(true);
      system.stopLoop(id);
      system.stopLoop(id);
      expect(source.stopped).toBe(true);
      expect(source.gain).toBeNull(); // disconnected
      expect(system.activeLoops).toBe(0);
    });

    it('a loop whose load fails is dropped silently', async () => {
      const { files, system } = buildWorld();
      files.delete('audio/sfx/genrl');
      system.startLoop(GENRL_0);
      await settle();
      expect(system.activeLoops).toBe(0);
      expect(system.errors[0]).toContain('pak not found');
    });
  });

  describe('listener + master gain + resume', () => {
    it('syncs the listener pose', () => {
      const { ctx, system } = buildWorld();
      system.setListener({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 });
      expect(ctx.listener.positionY.value).toBe(2);
      expect(ctx.listener.forwardZ.value).toBe(-1);
      expect(ctx.listener.upY.value).toBe(1);
    });

    it('resumes a suspended context and is a no-op when running', async () => {
      const { ctx, system } = buildWorld();
      expect(ctx.state).toBe('suspended');
      await system.resume();
      expect(ctx.state).toBe('running');
      await system.resume(); // no-op, no throw
    });

    it('applies the master gain to the master node and later voices alike', async () => {
      const { ctx, system } = buildWorld();
      system.setListener({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }); // force context
      const master = ctx.gains[0];
      expect(master.gain.value).toBe(1);
      system.setMasterGain(0.25);
      expect(master.gain.value).toBe(0.25);
      system.play(FEET_0, { gain: 0.5 });
      await settle();
      expect(ctx.sources[0].gain!.gain.value).toBe(0.5); // voice gain independent of master
    });

    it('stopAll stops one-shots and loops', async () => {
      const { ctx, system } = buildWorld();
      system.play(FEET_0);
      system.startLoop(GENRL_0);
      await settle();
      expect(ctx.sources).toHaveLength(2);
      system.stopAll();
      expect(ctx.sources.every((source) => source.stopped)).toBe(true);
      expect(system.activeVoices).toBe(0);
      expect(system.activeLoops).toBe(0);
    });
  });
});
