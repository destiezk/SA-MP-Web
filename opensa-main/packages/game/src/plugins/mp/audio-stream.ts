import type { PlayAudioStreamForPlayer } from '@samp-web/netcode/index.js';

/**
 * SA-MP audio streams (RPC 41 PlayAudioStreamForPlayer / 42
 * StopAudioStreamForPlayer): the script points the client at a URL (mp3/ogg,
 * a radio stream) and the vanilla client plays it through BASS — one stream
 * at a time, optionally positional (`Usepos` true: audible within `Distance`
 * of `Position`, fading with the listener's distance).
 *
 * This wrapper drives an injected `<audio>`-like element so it never touches
 * `window`/`document` (unit tests pass a fake; the host passes
 * `() => new Audio()`). No global state: each player instance owns exactly
 * one element at a time and releases it on stop/dispose.
 */

/** The minimal `HTMLAudioElement` surface the player drives (structural — a fake satisfies it). */
export interface AudioElementLike {
  loop: boolean;
  pause(): void;
  /** May return a promise (browsers reject it under autoplay policy) or nothing (fakes, old engines). */
  play(): Promise<void> | void;
  src: string;
  volume: number;
}

/** Everything the player needs from the host app. */
export interface AudioStreamDeps {
  /** Produces a fresh element per stream (`() => new Audio()` in the browser). */
  createElement(): AudioElementLike;
  /** Master gain multiplier applied on top of the positional falloff (default 1). */
  gain?: number;
}

/** The stream in flight: the RPC verbatim plus the element playing it. */
interface ActiveStream {
  element: AudioElementLike;
  request: PlayAudioStreamForPlayer;
}

/** GTA Z-up position as the RPC carries it. */
type StreamVec = PlayAudioStreamForPlayer['Position'];

/** One script audio stream at a time, driven through an injected `<audio>`-like element. */
export class AudioStreamPlayer {
  private active: ActiveStream | null = null;
  private readonly createElement: () => AudioElementLike;
  private readonly gain: number;
  /** The last listener position seen — a positional stream started later starts at the right volume. */
  private listener: null | StreamVec = null;

  constructor(deps: AudioStreamDeps) {
    this.createElement = (): AudioElementLike => deps.createElement();
    this.gain = deps.gain ?? 1;
  }

  /** The RPC of the stream in flight (verbatim), or null while silent. */
  current(): null | PlayAudioStreamForPlayer {
    return this.active?.request ?? null;
  }

  /** Teardown: stop and release the element. */
  dispose(): void {
    this.stop();
  }

  /** Whether a stream is in flight (started, not yet stopped — the element may still be buffering). */
  isPlaying(): boolean {
    return this.active !== null;
  }

  /**
   * RPC 41 relayed: replaces any stream in flight (vanilla plays one at a
   * time). An empty URL only stops. The element's `play()` promise rejection
   * (autoplay policy before the first user gesture) is swallowed — the stream
   * simply stays silent, like a blocked BASS stream.
   */
  play(request: PlayAudioStreamForPlayer): void {
    this.stop();
    if (request.URL === '') {
      return;
    }
    const element = this.createElement();
    element.src = request.URL;
    element.loop = false;
    this.active = { element, request };
    this.applyVolume();
    const result = element.play();
    if (result !== undefined) {
      result.catch(() => undefined);
    }
  }

  /** RPC 42 relayed (also disconnect): pause and drop the element; a no-op while silent. */
  stop(): void {
    if (this.active === null) {
      return;
    }
    this.active.element.pause();
    this.active.element.src = '';
    this.active = null;
  }

  /** Per-frame listener position (GTA Z-up, the player/camera): sets the positional volume. */
  updateListener(position: StreamVec): void {
    this.listener = position;
    this.applyVolume();
  }

  /** The element's current volume (0-1), or null while silent — a test/debug readout. */
  volumeOf(): null | number {
    return this.active?.element.volume ?? null;
  }

  private applyVolume(): void {
    if (this.active === null) {
      return;
    }
    const { element, request } = this.active;
    // A positional stream with no listener yet is silent until the first update lands.
    const falloff = request.Usepos ? (this.listener === null ? 0 : positionalGain(request, this.listener)) : 1;
    element.volume = Math.max(0, Math.min(1, falloff * this.gain));
  }
}

/**
 * Linear falloff within `Distance`: full volume at the source, silent at the
 * edge and beyond (vanilla fades the stream with the listener's distance; the
 * exact BASS curve is not documented, linear reads the same in play).
 */
export function positionalGain(request: PlayAudioStreamForPlayer, listener: StreamVec): number {
  if (!request.Usepos) {
    return 1;
  }
  if (request.Distance <= 0) {
    return 0;
  }

  return Math.max(0, Math.min(1, 1 - distance(request.Position, listener) / request.Distance));
}

function distance(a: StreamVec, b: StreamVec): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
