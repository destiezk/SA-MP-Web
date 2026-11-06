import type { PlayAudioStreamForPlayer } from '@samp-web/netcode/index.js';

import { describe, expect, it } from 'vitest';

import { type AudioElementLike, AudioStreamPlayer, positionalGain } from './audio-stream';

/** A recording fake of the `<audio>` surface the player drives. */
type FakeElement = AudioElementLike & { calls: string[]; rejectPlay: boolean };

function fakeElement(rejectPlay = false): FakeElement {
  const element: FakeElement = {
    calls: [],
    loop: true,
    pause(): void {
      element.calls.push('pause');
    },
    play(): Promise<void> {
      element.calls.push('play');

      return element.rejectPlay ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve();
    },
    rejectPlay,
    src: '',
    volume: 1,
  };

  return element;
}

function harness(gain?: number): { created: FakeElement[]; player: AudioStreamPlayer } {
  const created: FakeElement[] = [];
  const player = new AudioStreamPlayer({
    createElement: (): FakeElement => {
      const element = fakeElement();
      created.push(element);

      return element;
    },
    gain,
  });

  return { created, player };
}

function request(partial: Partial<PlayAudioStreamForPlayer> = {}): PlayAudioStreamForPlayer {
  return {
    Distance: 50,
    Position: { x: 0, y: 0, z: 0 },
    URL: 'https://example.test/stream.mp3',
    Usepos: false,
    ...partial,
  };
}

describe('positionalGain', () => {
  describe('negative cases', () => {
    it('is silent at and beyond the distance edge', () => {
      const positional = request({ Distance: 10, Usepos: true });
      expect(positionalGain(positional, { x: 10, y: 0, z: 0 })).toBe(0);
      expect(positionalGain(positional, { x: 0, y: 25, z: 0 })).toBe(0);
    });

    it('is silent for a positional stream with a non-positive distance', () => {
      expect(positionalGain(request({ Distance: 0, Usepos: true }), { x: 0, y: 0, z: 0 })).toBe(0);
      expect(positionalGain(request({ Distance: -5, Usepos: true }), { x: 0, y: 0, z: 0 })).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('ignores the listener for a non-positional stream', () => {
      expect(positionalGain(request({ Usepos: false }), { x: 9999, y: 0, z: 0 })).toBe(1);
    });

    it('falls off linearly from the source', () => {
      const positional = request({ Distance: 20, Position: { x: 0, y: 0, z: 0 }, Usepos: true });
      expect(positionalGain(positional, { x: 0, y: 0, z: 0 })).toBe(1);
      expect(positionalGain(positional, { x: 0, y: 10, z: 0 })).toBeCloseTo(0.5, 6);
      expect(positionalGain(positional, { x: 0, y: 0, z: 15 })).toBeCloseTo(0.25, 6);
    });
  });
});

describe('AudioStreamPlayer', () => {
  describe('negative cases', () => {
    it('is silent before any play and stop is a no-op', () => {
      const { created, player } = harness();
      expect(player.isPlaying()).toBe(false);
      expect(player.current()).toBeNull();
      expect(player.volumeOf()).toBeNull();
      player.stop();
      expect(created).toHaveLength(0);
    });

    it('an empty URL only stops', () => {
      const { created, player } = harness();
      player.play(request());
      player.play(request({ URL: '' }));
      expect(player.isPlaying()).toBe(false);
      expect(created).toHaveLength(1);
      expect(created[0].calls).toStrictEqual(['play', 'pause']);
    });

    it('swallows a rejected play() (autoplay policy) and keeps the stream registered', async () => {
      const created: FakeElement[] = [];
      const player = new AudioStreamPlayer({
        createElement: (): FakeElement => {
          const element = fakeElement(true);
          created.push(element);

          return element;
        },
      });
      player.play(request());
      await Promise.resolve();
      expect(player.isPlaying()).toBe(true);
      expect(created[0].calls).toStrictEqual(['play']); // rejected, but never torn down
    });

    it('mutes a positional stream until the first listener update lands', () => {
      const { created, player } = harness();
      player.play(request({ Distance: 30, Usepos: true }));
      expect(created[0].volume).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('plays through a fresh element with the URL, no loop, full volume', () => {
      const { created, player } = harness();
      const stream = request();
      player.play(stream);
      expect(created).toHaveLength(1);
      expect(created[0].src).toBe(stream.URL);
      expect(created[0].loop).toBe(false);
      expect(created[0].volume).toBe(1);
      expect(created[0].calls).toStrictEqual(['play']);
      expect(player.isPlaying()).toBe(true);
      expect(player.current()).toBe(stream);
    });

    it('replaces a stream in flight — one at a time, the old element paused and released', () => {
      const { created, player } = harness();
      player.play(request({ URL: 'https://example.test/a.mp3' }));
      player.play(request({ URL: 'https://example.test/b.mp3' }));
      expect(created).toHaveLength(2);
      expect(created[0].calls).toStrictEqual(['play', 'pause']);
      expect(created[0].src).toBe('');
      expect(created[1].calls).toStrictEqual(['play']);
      expect(player.current()?.URL).toBe('https://example.test/b.mp3');
    });

    it('stop pauses, releases the element and reports silent', () => {
      const { created, player } = harness();
      player.play(request());
      player.stop();
      expect(created[0].calls).toStrictEqual(['play', 'pause']);
      expect(player.isPlaying()).toBe(false);
      expect(player.volumeOf()).toBeNull();
    });

    it('sets the volume by linear falloff from the listener while positional', () => {
      const { created, player } = harness();
      player.play(request({ Distance: 40, Position: { x: 100, y: 0, z: 0 }, Usepos: true }));
      player.updateListener({ x: 100, y: 0, z: 0 });
      expect(created[0].volume).toBe(1);
      player.updateListener({ x: 120, y: 0, z: 0 });
      expect(created[0].volume).toBeCloseTo(0.5, 6);
      player.updateListener({ x: 100, y: 40, z: 0 });
      expect(created[0].volume).toBe(0);
    });

    it('starts a later positional stream at the volume of the last known listener', () => {
      const { created, player } = harness();
      player.updateListener({ x: 10, y: 0, z: 0 });
      player.play(request({ Distance: 20, Position: { x: 0, y: 0, z: 0 }, Usepos: true }));
      expect(created[0].volume).toBeCloseTo(0.5, 6);
    });

    it('applies the master gain on top of the falloff', () => {
      const { created, player } = harness(0.5);
      player.play(request());
      expect(created[0].volume).toBe(0.5);
      player.play(request({ Distance: 10, Position: { x: 0, y: 0, z: 0 }, Usepos: true }));
      player.updateListener({ x: 5, y: 0, z: 0 });
      expect(created[1].volume).toBeCloseTo(0.25, 6);
    });

    it('dispose stops the stream', () => {
      const { created, player } = harness();
      player.play(request());
      player.dispose();
      expect(created[0].calls).toStrictEqual(['play', 'pause']);
      expect(player.isPlaying()).toBe(false);
    });
  });
});
