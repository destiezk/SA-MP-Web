// @vitest-environment jsdom
import type { Game } from '@opensa/game';

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { type Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Radar, type RadarAssets, type RadarDiagnostics } from './radar';
import { type RadarInput } from './radar-state';

interface CameraStub {
  getWorldDirection: (target: Vector3) => Vector3;
}
let drawContext: Record<string, ReturnType<typeof vi.fn>> = {};
type ModeListener = (event: { enabled: boolean }) => void;
function diagnostic(): undefined | { snapshot(): RadarDiagnostics } {
  return (window as unknown as { __opensaRadar?: { snapshot(): RadarDiagnostics } }).__opensaRadar;
}
function lookAt(game: Game, x: number, y: number, z: number): void {
  const camera: CameraStub = { getWorldDirection: (target: Vector3): Vector3 => target.set(x, y, z) };
  (game as unknown as { getCamera: () => CameraStub }).getCamera = (): CameraStub => camera;
}
function setup(): {
  assets: RadarAssets;
  game: Game;
  listeners: Map<string, ModeListener>;
  source: { read(): RadarInput };
  state: RadarInput;
  tileLoader: ReturnType<typeof vi.fn<(index: number) => Promise<null>>>;
} {
  const listeners = new Map<string, ModeListener>();
  const game = {
    events: {
      on: (type: string, callback: ModeListener): (() => void) => {
        listeners.set(type, callback);

        return () => {
          listeners.delete(type);
        };
      },
    },
  } as unknown as Game;
  const state: RadarInput = {
    checkpoint: null,
    connection: 'online',
    gangZones: new Map(),
    headingRadians: 0,
    interior: 0,
    mapIcons: new Map(),
    origin: { x: 2495, y: -1675, z: 13 },
    players: [],
    raceCheckpoint: null,
    selecting: false,
  };

  const tileLoader = vi.fn<(index: number) => Promise<null>>().mockResolvedValue(null);

  return {
    assets: { loadHudTextures: vi.fn().mockResolvedValue(new Map()), loadRadarTile: tileLoader },
    game,
    listeners,
    source: { read: () => state },
    state,
    tileLoader,
  };
}
async function tick(ms = 100): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  const context = Object.fromEntries(
    [
      'arc',
      'beginPath',
      'clearRect',
      'clip',
      'closePath',
      'drawImage',
      'ellipse',
      'fill',
      'fillRect',
      'fillText',
      'lineTo',
      'moveTo',
      'rect',
      'restore',
      'rotate',
      'save',
      'scale',
      'stroke',
      'strokeText',
      'translate',
    ].map((key) => [key, vi.fn()]),
  );
  drawContext = context;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => context as unknown as CanvasRenderingContext2D,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Radar lifecycle', () => {
  describe('negative cases', () => {
    it('reports missing tiles without retrying them every paint and cleans up on unmount', async () => {
      const data = setup();
      const view = render(createElement(Radar, data));
      await tick();
      expect(diagnostic()?.snapshot().tiles.failed).toContain(118);
      const count = data.tileLoader.mock.calls.length;
      await tick();
      expect(data.tileLoader).toHaveBeenCalledTimes(count);
      view.unmount();
      expect(diagnostic()).toBeUndefined();
      expect(data.listeners.size).toBe(0);
    });

    it('stops requesting outdoor tiles in an interior and hides offline even with stale source markers', async () => {
      const data = setup();
      data.state.interior = 5;
      data.state.checkpoint = { position: data.state.origin, size: 4 };
      const view = render(createElement(Radar, data));
      await tick();
      expect(data.tileLoader).not.toHaveBeenCalled();
      expect(diagnostic()?.snapshot()).toMatchObject({ interior: 5, visible: true });
      data.state.connection = 'closed';
      await tick();
      expect(view.getByTestId('radar').hidden).toBe(true);
      expect(diagnostic()?.snapshot()).toMatchObject({ blips: [], reason: 'offline', visible: false });
    });

    it('keeps the default 236x200 backing store while the canvas has no CSS size (hidden, jsdom)', async () => {
      const view = render(createElement(Radar, setup()));
      await tick();
      const canvas = view.getByTestId('radar-canvas') as HTMLCanvasElement;
      expect([canvas.width, canvas.height]).toEqual([236, 200]);
    });

    it('stays north-up when the game has no camera or looks straight down', async () => {
      const data = setup();
      render(createElement(Radar, data));
      await tick();
      expect(diagnostic()?.snapshot().cameraHeadingRadians).toBe(0);
      lookAt(data.game, 0, -1, 0);
      await tick();
      expect(diagnostic()?.snapshot().cameraHeadingRadians).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('sizes the canvas backing store from the CSS width and devicePixelRatio, keeping the 118:100 aspect', async () => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(354);
      vi.stubGlobal('devicePixelRatio', 2);
      const view = render(createElement(Radar, setup()));
      await tick();
      const canvas = view.getByTestId('radar-canvas') as HTMLCanvasElement;
      expect([canvas.width, canvas.height]).toEqual([708, 600]);
      vi.unstubAllGlobals();
    });

    it('rotates with the game camera: looking east is -90 degrees, looking south is 180 degrees', async () => {
      const data = setup();
      lookAt(data.game, 1, 0, 0);
      render(createElement(Radar, data));
      await tick();
      expect(diagnostic()?.snapshot().cameraHeadingRadians).toBeCloseTo(-Math.PI / 2);
      lookAt(data.game, 0, 0, 1);
      await tick();
      expect(Math.abs(diagnostic()?.snapshot().cameraHeadingRadians ?? 0)).toBeCloseTo(Math.PI);
    });

    it('hides and restores with map-viewer and fly-camera events and paints new source poses', async () => {
      const data = setup();
      const view = render(createElement(Radar, data));
      await tick();
      expect(view.getByTestId('radar').hidden).toBe(false);
      data.listeners.get('map-viewer')?.({ enabled: true });
      await tick();
      expect(view.getByTestId('radar').hidden).toBe(true);
      expect(diagnostic()?.snapshot().reason).toBe('map-viewer');
      data.listeners.get('map-viewer')?.({ enabled: false });
      data.listeners.get('fly-camera')?.({ enabled: true });
      await tick();
      expect(diagnostic()?.snapshot().reason).toBe('fly-camera');
      data.listeners.get('fly-camera')?.({ enabled: false });
      data.state.origin = { x: 2400, y: -1700, z: 20 };
      await tick();
      expect(view.getByTestId('radar').hidden).toBe(false);
      expect(diagnostic()?.snapshot().origin).toEqual(data.state.origin);
    });
  });
});

describe('Radar 60 Hz view over the 10 Hz poll', () => {
  const FRAME_MS = 16;
  function reads(data: ReturnType<typeof setup>): ReturnType<typeof vi.fn<() => RadarInput>> {
    const read = vi.fn<() => RadarInput>(() => data.state);
    data.source.read = read;

    return read;
  }

  describe('negative cases', () => {
    it('polls the source at 10 Hz, not once per animation frame', async () => {
      const data = setup();
      const read = reads(data);
      render(createElement(Radar, data));
      await tick(1000);
      expect(read.mock.calls.length).toBeGreaterThanOrEqual(10);
      expect(read.mock.calls.length).toBeLessThanOrEqual(12);
    });

    it('does not repaint on animation frames while neither heading changes', async () => {
      const data = setup();
      lookAt(data.game, 1, 0, 0);
      render(createElement(Radar, data));
      await tick(100); // one poll boundary
      const clears = drawContext.clearRect.mock.calls.length;
      await tick(FRAME_MS * 4); // frames only, no poll boundary (the next poll is at 200 ms)
      expect(drawContext.clearRect.mock.calls.length).toBe(clears);
    });

    it('stops the animation-frame loop and the poll on unmount', async () => {
      const data = setup();
      const view = render(createElement(Radar, data));
      await tick(200);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('reads the camera into one reused vector (no allocation per frame)', async () => {
      const data = setup();
      const targets = new Set<Vector3>();
      const camera: CameraStub = {
        getWorldDirection: (target: Vector3): Vector3 => {
          targets.add(target);

          return target.set(1, 0, 0);
        },
      };
      (data.game as unknown as { getCamera: () => CameraStub }).getCamera = (): CameraStub => camera;
      render(createElement(Radar, data));
      await tick(500);
      expect(targets.size).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('redraws on the next animation frame when the camera turns, without another source read', async () => {
      const data = setup();
      const read = reads(data);
      lookAt(data.game, 1, 0, 0);
      render(createElement(Radar, data));
      await tick(100);
      const readsBefore = read.mock.calls.length;
      const clears = drawContext.clearRect.mock.calls.length;
      lookAt(data.game, 0, 0, 1);
      await tick(FRAME_MS * 2);
      expect(drawContext.clearRect.mock.calls.length).toBeGreaterThan(clears);
      expect(read.mock.calls.length).toBe(readsBefore);
      expect(drawContext.rotate).toHaveBeenLastCalledWith(expect.any(Number));
    });

    it('turns the map to the live camera heading between polls', async () => {
      const data = setup();
      lookAt(data.game, 1, 0, 0);
      render(createElement(Radar, data));
      await tick(100);
      lookAt(data.game, 0, 0, 1);
      drawContext.rotate.mockClear();
      await tick(FRAME_MS * 2);
      const angles = drawContext.rotate.mock.calls.map((call) => Math.abs(call[0] as number));
      expect(angles).toContainEqual(expect.closeTo(Math.PI, 6)); // the map rotation of the live heading
    });

    it('redraws when only the live player heading changes (the local arrow)', async () => {
      const data = setup();
      let heading = 0;
      (data.source as { heading?: () => number }).heading = (): number => heading;
      render(createElement(Radar, data));
      await tick(100);
      const clears = drawContext.clearRect.mock.calls.length;
      heading = 1;
      await tick(FRAME_MS * 2);
      expect(drawContext.clearRect.mock.calls.length).toBeGreaterThan(clears);
      expect(drawContext.rotate).toHaveBeenLastCalledWith(0 - 1);
    });

    it('requests tiles for the zoomed-out range of the poll', async () => {
      const slow = setup();
      const fast = setup();
      fast.state.vehicle = { altitude: 10, plane: false, speed: 0.9 };
      render(createElement(Radar, slow));
      await tick();
      cleanup();
      render(createElement(Radar, fast));
      await tick();
      expect(fast.tileLoader.mock.calls.length).toBeGreaterThan(slow.tileLoader.mock.calls.length);
      expect(diagnostic()?.snapshot().range).toBe(350);
    });
  });
});

describe('Radar repaint heading threshold', () => {
  const FRAME_MS = 16;

  describe('negative cases', () => {
    it('does not repaint on an animation frame for a camera change of 1e-6 rad', async () => {
      const data = setup();
      lookAt(data.game, 1, 0, 0);
      render(createElement(Radar, data));
      await tick(100);
      const clears = drawContext.clearRect.mock.calls.length;
      lookAt(data.game, 1, 0, 1e-6);
      await tick(FRAME_MS * 3);
      expect(drawContext.clearRect.mock.calls.length).toBe(clears);
    });

    it('does not repaint for a 1e-6 rad change of the live player heading either', async () => {
      const data = setup();
      let heading = 0.3;
      (data.source as { heading?: () => number }).heading = (): number => heading;
      render(createElement(Radar, data));
      await tick(100);
      const clears = drawContext.clearRect.mock.calls.length;
      heading += 1e-6;
      await tick(FRAME_MS * 3);
      expect(drawContext.clearRect.mock.calls.length).toBe(clears);
    });
  });

  describe('positive cases', () => {
    it('repaints once the change since the last drawn heading reaches the threshold, however it got there', async () => {
      const data = setup();
      lookAt(data.game, 1, 0, 0);
      render(createElement(Radar, data));
      await tick(100);
      const clears = drawContext.clearRect.mock.calls.length;
      for (const z of [2e-4, 4e-4]) {
        lookAt(data.game, 1, 0, z); // 0.0002, 0.0004 rad each below 0.0005 of the drawn heading
        await tick(FRAME_MS * 2);
        expect(drawContext.clearRect.mock.calls.length).toBe(clears);
      }
      lookAt(data.game, 1, 0, 8e-4); // 0.0008 rad away from what is drawn: repaint
      await tick(FRAME_MS * 2);
      expect(drawContext.clearRect.mock.calls.length).toBeGreaterThan(clears);
    });

    it('still repaints on a visible turn and always on the next data poll', async () => {
      const data = setup();
      lookAt(data.game, 1, 0, 0);
      render(createElement(Radar, data));
      await tick(100);
      const clears = drawContext.clearRect.mock.calls.length;
      lookAt(data.game, 1, 0, 0.01);
      await tick(FRAME_MS * 2);
      expect(drawContext.clearRect.mock.calls.length).toBeGreaterThan(clears);
      const afterTurn = drawContext.clearRect.mock.calls.length;
      await tick(100); // a poll boundary
      expect(drawContext.clearRect.mock.calls.length).toBeGreaterThan(afterTurn);
    });
  });
});
