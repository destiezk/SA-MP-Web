// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { InputState } from './input';
import type { Config } from './interfaces/config.interface';

import { Game } from './game';
import { Keyboard, KeyboardSource, TouchInputSource } from './input';

const mock = vi.hoisted(() => ({ cameraInput: null as InputState | null, stopCamera: vi.fn() }));
vi.mock('./core/camera-controller', () => ({
  CameraController: class {
    constructor(_camera: unknown, _canvas: unknown, _config: unknown, input: InputState) {
      mock.cameraInput = input;
    }
    dispose(): void {
      mock.stopCamera();
    }
  },
}));
vi.mock('./core/renderer', async () => {
  const { PerspectiveCamera, Scene } = await import('three');

  return {
    createRenderContext: (canvas: HTMLCanvasElement): unknown => ({
      camera: new PerspectiveCamera(),
      renderer: { dispose: vi.fn(), domElement: canvas, setAnimationLoop: vi.fn() },
      scene: new Scene(),
    }),
  };
});
let game: Game | null = null;
async function setup(): Promise<Game> {
  game = Game.getInstance(document.createElement('canvas'), { showLogs: false } as Config);
  await game.init();

  return game;
}
afterEach(() => {
  game?.dispose();
  game = null;
  mock.cameraInput = null;
  vi.clearAllMocks();
});
describe('Game shared input availability seam', () => {
  describe('negative cases', () => {
    it('gates the identical camera and character input and makes newly registered sources inherit suspension', async () => {
      const current = await setup();
      const input = current.getInput();
      expect(mock.cameraInput).toBe(input);
      current.setInputAvailable(false);
      const touch = new TouchInputSource();
      touch.setMove(0, 1);
      touch.setAction('fire', true);
      current.addInputSource(touch);
      expect(touch.move()).toEqual({ x: 0, y: 0 });
      touch.setLookRate(1, 0);
      touch.addZoom(5);
      expect(input.move()).toEqual({ x: 0, y: 0 });
      expect(mock.cameraInput!.consumeLook()).toEqual({ x: 0, y: 0 });
      expect(mock.cameraInput!.consumeZoom()).toBe(0);
      current.setInputAvailable(true);
      touch.setMove(0, 1);
      touch.setAction('fire', true);
      expect(input.move().y).toBe(0);
      expect(input.isActive('fire')).toBe(false);
      touch.setMove(0, 0);
      touch.setMove(0, 1);
      expect(input.move().y).toBe(1);
      expect(current.getInput()).toBe(input);
    });
    it('stops registered devices at teardown and leaves retained input handles neutral', async () => {
      const current = await setup();
      const keyboard = new Keyboard();
      keyboard.start();
      const stop = vi.spyOn(keyboard, 'stop');
      current.addInputSource(
        new KeyboardSource(keyboard, { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' }),
      );
      const input = current.getInput();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(input.move().y).toBe(1);
      current.dispose();
      game = null;
      expect(stop).toHaveBeenCalledOnce();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(input.move().y).toBe(0);
      expect(keyboard.isDown('KeyW')).toBe(false);
    });
  });
  describe('positive cases', () => {
    it('releases and rearms raw keyboard input without needing an unavailable renderer tick', async () => {
      const current = await setup();
      const keyboard = new Keyboard();
      keyboard.start();
      current.addInputSource(
        new KeyboardSource(keyboard, { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' }),
      );
      const input = current.getInput();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(input.move().y).toBe(1);
      expect(current.setInputAvailable(false)).toBe(true);
      expect(current.setInputAvailable(false)).toBe(false);
      current.setInputAvailable(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: true }));
      expect(input.move().y).toBe(0);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      current.observeInputReleases();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      expect(input.move().y).toBe(1);
      expect(current.isInputAvailable()).toBe(true);
    });
  });
});
