import { describe, expect, it } from 'vitest';

import type { ControlsConfig } from '../../interfaces/config.interface';
import type { KeyboardInput } from './keyboard';

import { KeyboardSource } from './keyboard-source';

const CONTROLS: ControlsConfig = {
  back: 'KeyS',
  forward: 'KeyW',
  jump: 'Space',
  left: 'KeyA',
  right: 'KeyD',
  run: 'ShiftLeft',
};

/** A KeyboardInput stub holding the given `KeyboardEvent.code`s. */
const keys = (...codes: string[]): KeyboardInput => {
  const down = new Set(codes);

  return { isDown: (code) => down.has(code) };
};

describe('KeyboardSource', () => {
  describe('negative cases', () => {
    it('reports no movement and no active actions when nothing is held', () => {
      const source = new KeyboardSource(keys(), CONTROLS);
      expect(source.move()).toEqual({ x: 0, y: 0 });
      expect(source.isActive('jump')).toBe(false);
      expect(source.isActive('run')).toBe(false);
      expect(source.isActive('enterExit')).toBe(false);
    });

    it('cancels opposite keys to a zero axis', () => {
      const source = new KeyboardSource(keys('KeyW', 'KeyS', 'KeyA', 'KeyD'), CONTROLS);
      expect(source.move()).toEqual({ x: 0, y: 0 });
    });

    it('treats run as inactive when no run key is bound', () => {
      const source = new KeyboardSource(keys('ShiftLeft'), { ...CONTROLS, run: undefined });
      expect(source.isActive('run')).toBe(false);
    });

    it('keeps water and rider controls separate from the fire fallback', () => {
      const source = new KeyboardSource(keys('KeyX', 'ArrowDown'), CONTROLS);
      expect(source.isActive('fire')).toBe(false);
      expect(source.isActive('leanForward')).toBe(false);
    });

    it('does not keep the non-native Digit2 binding and keeps E/Q on separate actions', () => {
      expect(new KeyboardSource(keys('Digit2'), CONTROLS).isActive('nextWeapon')).toBe(false);
      expect(new KeyboardSource(keys('Digit2'), CONTROLS).isActive('prevWeapon')).toBe(false);
      expect(new KeyboardSource(keys('KeyQ'), CONTROLS).isActive('nextWeapon')).toBe(false);
      expect(new KeyboardSource(keys('KeyE'), CONTROLS).isActive('prevWeapon')).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('maps native E to nextWeapon and Q to prevWeapon, honoring a nextWeapon override', () => {
      expect(new KeyboardSource(keys('KeyE'), CONTROLS).isActive('nextWeapon')).toBe(true);
      expect(new KeyboardSource(keys('KeyQ'), CONTROLS).isActive('prevWeapon')).toBe(true);
      expect(new KeyboardSource(keys('KeyE'), { ...CONTROLS, nextWeapon: 'KeyV' }).isActive('nextWeapon')).toBe(false);
      expect(new KeyboardSource(keys('KeyV'), { ...CONTROLS, nextWeapon: 'KeyV' }).isActive('nextWeapon')).toBe(true);
    });

    it('separates C crouch from Z aim and supports an explicit crouch binding', () => {
      const duck = new KeyboardSource(keys('KeyC'), CONTROLS);
      expect(duck.isActive('crouch')).toBe(true);
      expect(duck.isActive('aim')).toBe(false);
      const aim = new KeyboardSource(keys('KeyZ'), CONTROLS);
      expect(aim.isActive('aim')).toBe(true);
      expect(aim.isActive('crouch')).toBe(false);
      expect(new KeyboardSource(keys('KeyV'), { ...CONTROLS, crouch: 'KeyV' }).isActive('crouch')).toBe(true);
    });

    it('maps diving and rider weight defaults and respects explicit bindings', () => {
      const source = new KeyboardSource(keys('KeyX', 'ArrowUp', 'ArrowDown'), CONTROLS);
      expect(source.isActive('dive')).toBe(true);
      expect(source.isActive('leanForward')).toBe(true);
      expect(source.isActive('leanBack')).toBe(true);
      const remapped = new KeyboardSource(keys('KeyJ', 'KeyK', 'KeyL'), {
        ...CONTROLS,
        dive: 'KeyJ',
        leanBack: 'KeyK',
        leanForward: 'KeyL',
      });
      expect(remapped.isActive('dive')).toBe(true);
      expect(remapped.isActive('leanBack')).toBe(true);
      expect(remapped.isActive('leanForward')).toBe(true);
    });
    it('maps WASD to the move vector (x = right+, y = forward+)', () => {
      expect(new KeyboardSource(keys('KeyW'), CONTROLS).move()).toEqual({ x: 0, y: 1 });
      expect(new KeyboardSource(keys('KeyS'), CONTROLS).move()).toEqual({ x: 0, y: -1 });
      expect(new KeyboardSource(keys('KeyD'), CONTROLS).move()).toEqual({ x: 1, y: 0 });
      expect(new KeyboardSource(keys('KeyA'), CONTROLS).move()).toEqual({ x: -1, y: 0 });
    });

    it('maps the bound keys to their actions (jump/run/enterExit)', () => {
      expect(new KeyboardSource(keys('Space'), CONTROLS).isActive('jump')).toBe(true);
      expect(new KeyboardSource(keys('ShiftLeft'), CONTROLS).isActive('run')).toBe(true);
      expect(new KeyboardSource(keys('Enter'), CONTROLS).isActive('enterExit')).toBe(true);
    });
  });
});
