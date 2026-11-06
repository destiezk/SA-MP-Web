/**
 * The SFX output layer (plan: audio foundation, track O1): lazily loads the SA SFX paks through an
 * injectable file source, decodes 16-bit PCM into Web Audio buffers, and plays positioned one-shots
 * (gunshots, footsteps, impacts) plus persistent looping emitters (vehicle engines) through a shared
 * master gain. Structured around a narrow `SfxAudioContext` interface — the subset of the Web Audio
 * API actually used — so unit tests run against a hand-rolled mock with no real audio hardware.
 *
 * Concurrency: one-shots are capped (`maxVoices`, default 24) with oldest-voice stealing — a gunfight
 * must not spawn unbounded sources. Loops (engines) are managed by id, updated per frame
 * (position / playbackRate / gain) and stopped explicitly.
 */
import type { BankLookupEntry, SfxBank } from './sfx-bank';

import { parseBankLookup, parsePakFiles, parseSfxBank, readSoundPcm } from './sfx-bank';

export interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
  readonly length: number;
  readonly sampleRate: number;
}

export interface AudioBufferSourceLike {
  buffer: AudioBufferLike | null;
  connect(node: unknown): unknown;
  disconnect(): void;
  loop: boolean;
  loopStart: number;
  onended: (() => void) | null;
  readonly playbackRate: { value: number };
  start(when?: number): void;
  stop(when?: number): void;
}

/**
 * Bytes by lowercase VFS name — the whole audio seam. Round-2 wiring over the app's `AssetFileSystem`
 * (the VFS): `(name) => Promise.resolve(bytesOf(fs.get(name)))` — see {@link fsFileSource}.
 */
export type AudioFileSource = (name: string) => Promise<null | Uint8Array>;

export interface AudioListenerLike {
  readonly forwardX: { value: number };
  readonly forwardY: { value: number };
  readonly forwardZ: { value: number };
  readonly positionX: { value: number };
  readonly positionY: { value: number };
  readonly positionZ: { value: number };
  readonly upX: { value: number };
  readonly upY: { value: number };
  readonly upZ: { value: number };
}

/** A position/direction in world space (structurally compatible with `THREE.Vector3`). */
export interface AudioVec3 {
  x: number;
  y: number;
  z: number;
}

export interface GainNodeLike {
  connect(node: unknown): unknown;
  disconnect(): void;
  readonly gain: { value: number };
}

/** Per-frame updates for a loop (all fields optional). */
export interface LoopUpdate {
  gain?: number;
  playbackRate?: number;
  position?: AudioVec3;
}

export interface PannerNodeLike {
  connect(node: unknown): unknown;
  disconnect(): void;
  maxDistance: number;
  panningModel: string;
  readonly positionX: { value: number };
  readonly positionY: { value: number };
  readonly positionZ: { value: number };
  refDistance: number;
  rolloffFactor: number;
}

/** How a one-shot or loop is emitted. */
export interface PlayOptions {
  /** Linear gain multiplier (default 1). */
  gain?: number;
  /** Distance beyond which the sound is fully attenuated (default 150 m). */
  maxDistance?: number;
  /** Distance at which attenuation starts (panner `refDistance`, default 5 m). */
  minDistance?: number;
  /** Playback-rate multiplier — engine RPM scaling, pitch variation (default 1). */
  playbackRate?: number;
  /** World position; omit for a non-positional (UI/global) sound. */
  position?: AudioVec3;
  /** Panner rolloff strength (default 1). */
  rolloff?: number;
}

/** The Web Audio API subset this system uses (implemented by `AudioContext` and the test mock). */
export interface SfxAudioContext {
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceLike;
  createGain(): GainNodeLike;
  createPanner(): PannerNodeLike;
  readonly currentTime: number;
  readonly destination: unknown;
  readonly listener: AudioListenerLike;
  resume(): Promise<void>;
  readonly state: 'closed' | 'running' | 'suspended';
}

export interface SfxAudioOptions {
  /** Creates the context (lazily, on first sound) — inject a mock in tests. */
  contextFactory?: () => SfxAudioContext;
  readonly fileSource: AudioFileSource;
  /** Initial master gain (default 1). */
  masterGain?: number;
  /** Max concurrent one-shots before the oldest is stolen (default 24). */
  maxVoices?: number;
}

/** A sound reference: global bank id (BankLkup.dat index) + sound index within the bank. */
export interface SfxSoundRef {
  bank: number;
  sound: number;
}

/** VFS names of the config tables + pak files (the build lowercases everything). */
const CONFIG_PAK_FILES = 'audio/config/pakfiles.dat';
const CONFIG_BANK_LOOKUP = 'audio/config/banklkup.dat';

/** The parsed `AUDIO/CONFIG` tables, shared by every bank load. */
interface AudioConfig {
  readonly lookup: readonly BankLookupEntry[];
  readonly pakNames: readonly string[];
}

const pakPath = (pakName: string): string => `audio/sfx/${pakName.toLowerCase()}`;

/** Default cap matching the engine's channel budget (SA uses ~48 hardware voices; we go leaner). */
const DEFAULT_MAX_VOICES = 24;

interface LoopState extends PlayOptions {
  attached: boolean;
  gainNode: GainNodeLike | null;
  id: number;
  panner: null | PannerNodeLike;
  ref: SfxSoundRef;
  source: AudioBufferSourceLike | null;
}

interface Voice {
  ended: boolean;
  gain: GainNodeLike;
  panner: null | PannerNodeLike;
  seq: number;
  source: AudioBufferSourceLike;
}

export class SfxAudioSystem {
  /** Recent internal errors (missing files, parse failures) — diagnostics only; playback never rejects. */
  readonly errors: string[] = [];

  /** Number of live loops. */
  get activeLoops(): number {
    return this.loops.size;
  }
  /** Number of one-shots currently active (voice-stealing bookkeeping). */
  get activeVoices(): number {
    return this.voices.filter((voice) => !voice.ended).length;
  }
  private audio: null | SfxAudioContext = null;
  private readonly banks = new Map<number, SfxBank>();
  private readonly buffers = new Map<number, AudioBufferLike>();
  private config: null | Promise<AudioConfig> = null;
  private readonly contextFactory: () => SfxAudioContext;
  private readonly fileSource: AudioFileSource;
  private readonly loops = new Map<number, LoopState>();
  private master: GainNodeLike | null = null;
  private masterGainValue: number;
  private readonly maxVoices: number;
  private nextLoopId = 1;
  private readonly pakBytes = new Map<string, Promise<Uint8Array>>();

  private seq = 0;

  private voices: Voice[] = [];

  constructor(options: SfxAudioOptions) {
    this.contextFactory = options.contextFactory ?? defaultContextFactory;
    this.fileSource = options.fileSource;
    this.masterGainValue = options.masterGain ?? 1;
    this.maxVoices = options.maxVoices ?? DEFAULT_MAX_VOICES;
  }

  /** Parse (and cache) one bank — exposed for diagnostics/probing. */
  async loadBank(bankId: number): Promise<SfxBank> {
    const cached = this.banks.get(bankId);
    if (cached) {
      return cached;
    }
    const { lookup, pakNames } = await this.ensureConfig();
    const entry = lookup[bankId];
    if (!entry) {
      throw new Error(`unknown bank ${bankId} (BankLkup has ${lookup.length})`);
    }
    const pakName = pakNames[entry.pakFileNo];
    if (!pakName) {
      throw new Error(`bank ${bankId} references unknown pak ${entry.pakFileNo}`);
    }
    const bytes = await this.loadPak(pakName);
    const bank = parseSfxBank(bytes, bankId, entry);
    this.banks.set(bankId, bank);

    return bank;
  }

  /**
   * Play a one-shot. Fire-and-forget: the sound starts as soon as its bank is loaded (first play of a
   * bank pays the load; later ones are instant). When the voice cap is reached the OLDEST active
   * one-shot is stolen. Failures (missing pak, bad ref) are recorded on {@link errors}, never thrown.
   */
  play(ref: SfxSoundRef, options: PlayOptions = {}): void {
    void this.soundBuffer(ref)
      .then((buffer) => {
        this.startVoice(buffer, options);
      })
      .catch((error: unknown) => {
        this.recordError(`play ${ref.bank}:${ref.sound}`, error);
      });
  }

  /** Fetch + decode a sound so the next {@link play}/{@link startLoop} is instantaneous. */
  async preload(ref: SfxSoundRef): Promise<void> {
    await this.soundBuffer(ref);
  }

  /** Browser autoplay policy: call from a user gesture. Safe to call repeatedly. */
  async resume(): Promise<void> {
    const ctx = this.ensureAudio();
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
  }

  /** Sync the listener (camera) pose — call every frame before playing/updating sounds. */
  setListener(position: AudioVec3, forward: AudioVec3, up: AudioVec3): void {
    const listener = this.ensureAudio().listener;
    listener.positionX.value = position.x;
    listener.positionY.value = position.y;
    listener.positionZ.value = position.z;
    listener.forwardX.value = forward.x;
    listener.forwardY.value = forward.y;
    listener.forwardZ.value = forward.z;
    listener.upX.value = up.x;
    listener.upY.value = up.y;
    listener.upZ.value = up.z;
  }

  /** Set the master gain (0..1+; multiplies every voice and loop). */
  setMasterGain(value: number): void {
    this.masterGainValue = value;
    if (this.master) {
      this.master.gain.value = value;
    }
  }

  /**
   * Start a looping emitter (vehicle engine, ambient…). Returns its id synchronously; the audio starts
   * once loaded. Loop sounds with a `loopStart` begin their loop there (the pre-loop part plays once).
   */
  startLoop(ref: SfxSoundRef, options: PlayOptions = {}): number {
    const id = this.nextLoopId;
    this.nextLoopId += 1;
    const loop: LoopState = { attached: false, gainNode: null, id, panner: null, ref, source: null, ...options };
    this.loops.set(id, loop);
    void this.soundData(ref)
      .then((data) => {
        if (this.loops.get(id) === loop) {
          this.attachLoop(loop, data);
        }
      })
      .catch((error: unknown) => {
        this.recordError(`startLoop ${ref.bank}:${ref.sound}`, error);
        this.loops.delete(id);
      });

    return id;
  }

  /** Stop every one-shot and loop (a pause/teleport reset). */
  stopAll(): void {
    for (const voice of [...this.voices]) {
      voice.source.onended = null;
      try {
        voice.source.stop();
      } catch {
        // Already stopped.
      }
      disconnectChain(voice.source, voice.panner, voice.gain);
    }
    this.voices = [];
    for (const id of [...this.loops.keys()]) {
      this.stopLoop(id);
    }
  }

  /** Stop and release a loop (idempotent). */
  stopLoop(id: number): void {
    const loop = this.loops.get(id);
    if (!loop) {
      return;
    }
    this.loops.delete(id);
    if (loop.source) {
      try {
        loop.source.stop();
      } catch {
        // Already stopped — stopping twice throws in some browsers.
      }
      disconnectChain(loop.source, loop.panner, loop.gainNode);
    }
  }

  /** Update a live loop's position/rate/gain; stored (and applied on attach) even while still loading. */
  updateLoop(id: number, update: LoopUpdate): void {
    const loop = this.loops.get(id);
    if (!loop) {
      return;
    }
    if (update.position !== undefined) {
      loop.position = update.position;
    }
    if (update.playbackRate !== undefined) {
      loop.playbackRate = update.playbackRate;
    }
    if (update.gain !== undefined) {
      loop.gain = update.gain;
    }
    if (loop.attached) {
      applyLoopState(loop);
    }
  }

  private attachLoop(loop: LoopState, data: { buffer: AudioBufferLike; loopStartSeconds: number }): void {
    const ctx = this.ensureAudio();
    const source = ctx.createBufferSource();
    source.buffer = data.buffer;
    source.loop = true;
    source.loopStart = data.loopStartSeconds;
    loop.source = source;
    loop.gainNode = ctx.createGain();
    loop.panner = loop.position ? makePanner(ctx, loop) : null;
    connectChain(source, loop.panner, loop.gainNode, this.master);
    applyLoopState(loop);
    loop.attached = true;
    source.start();
  }

  private ensureAudio(): SfxAudioContext {
    if (!this.audio) {
      this.audio = this.contextFactory();
      this.master = this.audio.createGain();
      this.master.gain.value = this.masterGainValue;
      this.master.connect(this.audio.destination);
    }

    return this.audio;
  }

  private async ensureConfig(): Promise<AudioConfig> {
    this.config ??= (async (): Promise<AudioConfig> => {
      const [pakFiles, bankLookup] = await Promise.all([
        this.fileSource(CONFIG_PAK_FILES),
        this.fileSource(CONFIG_BANK_LOOKUP),
      ]);
      if (!pakFiles || !bankLookup) {
        throw new Error(`audio config missing (${CONFIG_PAK_FILES}/${CONFIG_BANK_LOOKUP}) — load the audio group`);
      }

      return { lookup: parseBankLookup(bankLookup), pakNames: parsePakFiles(pakFiles).map((pak) => pak.name) };
    })();
    this.config.catch(() => {
      this.config = null; // a failed load is retried on the next sound
    });

    return this.config;
  }

  private evictFinished(): void {
    if (this.voices.some((voice) => voice.ended)) {
      this.voices = this.voices.filter((voice) => !voice.ended);
    }
  }

  private loadPak(pakName: string): Promise<Uint8Array> {
    let pending = this.pakBytes.get(pakName);
    if (!pending) {
      pending = this.fileSource(pakPath(pakName)).then((bytes) => {
        if (!bytes) {
          throw new Error(`pak not found: ${pakPath(pakName)}`);
        }

        return bytes;
      });
      this.pakBytes.set(pakName, pending);
      pending.catch(() => this.pakBytes.delete(pakName)); // retry the fetch next time
    }

    return pending;
  }

  private recordError(where: string, error: unknown): void {
    if (this.errors.length < 16) {
      this.errors.push(`${where}: ${String(error)}`);
    }
  }

  private async soundBuffer(ref: SfxSoundRef): Promise<AudioBufferLike> {
    return (await this.soundData(ref)).buffer;
  }

  /** Resolve a ref to its decoded buffer + loop start, decoding (and caching) on first use. */
  private async soundData(ref: SfxSoundRef): Promise<{ buffer: AudioBufferLike; loopStartSeconds: number }> {
    const key = ref.bank * 4096 + ref.sound;
    const bank = await this.loadBank(ref.bank);
    const sound = bank.sounds[ref.sound];
    if (!sound) {
      throw new Error(`bank ${ref.bank} has no sound ${ref.sound} (${bank.sounds.length} sounds)`);
    }
    let buffer = this.buffers.get(key);
    if (!buffer) {
      const pakName = (await this.ensureConfig()).pakNames[bank.pakFileNo];
      const bytes = await this.loadPak(pakName); // warm from loadBank — resolves immediately
      const pcm = readSoundPcm(bytes, bank, ref.sound);
      const ctx = this.ensureAudio();
      buffer = ctx.createBuffer(1, pcm.length, sound.sampleRate);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i += 1) {
        channel[i] = pcm[i] / 32768;
      }
      this.buffers.set(key, buffer);
    }

    return { buffer, loopStartSeconds: sound.loopStart !== null ? sound.loopStart / sound.sampleRate : 0 };
  }

  private startVoice(buffer: AudioBufferLike, options: PlayOptions): void {
    this.evictFinished();
    while (this.voices.length >= this.maxVoices && this.voices.length > 0) {
      this.stealOldest();
    }

    const ctx = this.ensureAudio();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = options.playbackRate ?? 1;
    const gain = ctx.createGain();
    gain.gain.value = options.gain ?? 1;
    const panner = options.position ? makePanner(ctx, options) : null;
    connectChain(source, panner, gain, this.master);
    const voice: Voice = { ended: false, gain, panner, seq: this.seq, source };
    this.seq += 1;
    source.onended = (): void => {
      voice.ended = true;
      disconnectChain(source, panner, gain);
    };
    this.voices.push(voice);
    source.start();
  }

  private stealOldest(): void {
    let oldest = this.voices[0];
    for (const voice of this.voices) {
      if (!voice.ended && voice.seq < oldest.seq) {
        oldest = voice;
      }
    }
    if (!oldest) {
      return;
    }
    oldest.source.onended = null;
    try {
      oldest.source.stop();
    } catch {
      // Already stopped.
    }
    disconnectChain(oldest.source, oldest.panner, oldest.gain);
    oldest.ended = true;
    this.voices = this.voices.filter((voice) => voice !== oldest);
  }
}

/**
 * Adapt a synchronous `get(name) → ArrayBuffer | null` reader (the shape of the app's
 * `AssetFileSystem`/VFS) into an {@link AudioFileSource}.
 */
export function fsFileSource(read: (name: string) => ArrayBuffer | null): AudioFileSource {
  return (name: string): Promise<null | Uint8Array> => {
    const buffer = read(name);

    return Promise.resolve(buffer ? new Uint8Array(buffer) : null);
  };
}

/** Apply the current loop state ({@link LoopUpdate} accumulates onto the loop record). */
function applyLoopState(loop: LoopState): void {
  if (loop.source) {
    loop.source.playbackRate.value = loop.playbackRate ?? 1;
  }
  if (loop.gainNode) {
    loop.gainNode.gain.value = loop.gain ?? 1;
  }
  if (loop.panner && loop.position) {
    loop.panner.positionX.value = loop.position.x;
    loop.panner.positionY.value = loop.position.y;
    loop.panner.positionZ.value = loop.position.z;
  }
}

/** source → [panner] → gain → master (skipping absent links). */
function connectChain(
  source: AudioBufferSourceLike,
  panner: null | PannerNodeLike,
  gain: GainNodeLike | null,
  master: GainNodeLike | null,
): void {
  if (panner) {
    source.connect(panner);
    if (gain) {
      panner.connect(gain);
    }
  } else if (gain) {
    source.connect(gain);
  }
  if (gain && master) {
    gain.connect(master);
  }
}

/** Real-browser context creation (never touched in unit tests — they inject a mock). */
function defaultContextFactory(): SfxAudioContext {
  if (typeof AudioContext === 'undefined') {
    throw new Error('AudioContext is unavailable (no Web Audio support)');
  }

  return new AudioContext() as unknown as SfxAudioContext;
}

function disconnectChain(
  source: AudioBufferSourceLike,
  panner: null | PannerNodeLike,
  gain: GainNodeLike | null,
): void {
  try {
    source.disconnect();
    panner?.disconnect();
    gain?.disconnect();
  } catch {
    // Disconnecting an unconnected node throws in some browsers — best effort.
  }
}

function makePanner(ctx: SfxAudioContext, options: PlayOptions): PannerNodeLike {
  const panner = ctx.createPanner();
  panner.panningModel = 'equalpower';
  panner.refDistance = options.minDistance ?? 5;
  panner.maxDistance = options.maxDistance ?? 150;
  panner.rolloffFactor = options.rolloff ?? 1;
  if (options.position) {
    panner.positionX.value = options.position.x;
    panner.positionY.value = options.position.y;
    panner.positionZ.value = options.position.z;
  }

  return panner;
}
