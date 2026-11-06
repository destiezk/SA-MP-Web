import { Group, type Sprite } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { ServerTextLabel } from './types';

import { LABEL_OVERLAP_OPACITY, type LabelScreenRect } from './text-label-style';
import { type LabelCanvas, type TextLabelDeps, TextLabelSystem } from './text-label-system';

/** Canvas stub — three only stores it; the test inspects what was drawn. */
function fakeCanvasFactory(): {
  canvas: () => LabelCanvas;
  fills: () => { color: string; text: string }[];
  strokes: () => { style: string; text: string; width: number }[];
} {
  let last: null | ReturnType<typeof fakeContext> = null;
  const canvas = (): LabelCanvas => {
    last = fakeContext();
    const width = { value: 0 };
    const height = { value: 0 };

    return {
      getContext: () => last!.ctx as unknown as CanvasRenderingContext2D,
      get height(): number {
        return height.value;
      },
      set height(value: number) {
        height.value = value;
      },
      get width(): number {
        return width.value;
      },
      set width(value: number) {
        width.value = value;
      },
    };
  };

  return { canvas, fills: () => last?.fills ?? [], strokes: () => last?.strokes ?? [] };
}

/** Recording 2d-context stub: captures what the label draw loop paints. */
function fakeContext(): {
  ctx: Record<string, unknown>;
  fills: { color: string; text: string }[];
  strokes: { style: string; text: string; width: number }[];
} {
  const fills: { color: string; text: string }[] = [];
  const strokes: { style: string; text: string; width: number }[] = [];
  const ctx = {
    fillStyle: '',
    fillText: (text: string): void => {
      fills.push({ color: String(ctx.fillStyle), text });
    },
    font: '',
    lineJoin: '',
    lineWidth: 1,
    measureText: (text: string): { width: number } => ({ width: text.length * 10 }),
    strokeStyle: '',
    strokeText: (text: string): void => {
      strokes.push({ style: String(ctx.strokeStyle), text, width: ctx.lineWidth });
    },
    textBaseline: '',
  };

  return { ctx, fills, strokes };
}

function harness(extra: Partial<TextLabelDeps> = {}): {
  fills: () => { color: string; text: string }[];
  root: Group;
  strokes: () => { style: string; text: string; width: number }[];
  system: TextLabelSystem;
} {
  const root = new Group();
  const factory = fakeCanvasFactory();
  const system = new TextLabelSystem({
    cameraPosition: (): [number, number, number] => [0, 0, 0],
    createCanvas: factory.canvas,
    entityRoot: root,
    ...extra,
  });

  return { fills: factory.fills, root, strokes: factory.strokes, system };
}

function label(overrides: Partial<ServerTextLabel> = {}): ServerTextLabel {
  return {
    Col: { a: 0xff, b: 0, g: 255, r: 0 },
    DrawDistance: 200,
    LOS: true,
    PlayerAttachID: 0xffff,
    PlayerTextLabel: false,
    Position: { x: 10, y: 20, z: 30 },
    Text: '{00FF00}hi{FFFFFF}there',
    TextLabelID: 1,
    VehicleAttachID: 0xffff,
    ...overrides,
  };
}

describe('TextLabelSystem', () => {
  describe('negative cases', () => {
    it('hide of an unknown key is a no-op', () => {
      const { root, system } = harness();
      system.hide(999);
      expect(root.children[0].children.length).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('show draws the colored runs and places the sprite; hide removes it', () => {
      const { fills, root, system } = harness();
      system.show(label());
      expect(root.children[0].children.length).toBe(1);
      expect(fills()).toEqual([
        { color: '#00ff00', text: 'hi' },
        { color: '#ffffff', text: 'there' },
      ]);

      system.update();
      const sprite = root.children[0].children[0];
      expect(sprite?.position).toMatchObject({ x: 10, y: 20, z: 30 });
      expect(sprite?.visible).toBe(true); // camera at origin, drawDistance 200... 10,20,30 ~ 37m

      system.hide(1);
      expect(root.children[0].children.length).toBe(0);
    });

    it('re-showing the same id replaces (not duplicates) the sprite', () => {
      const { root, system } = harness();
      system.show(label());
      system.show(label({ Text: 'replaced' }));
      expect(root.children[0].children.length).toBe(1);
    });

    it('culls the sprite beyond DrawDistance', () => {
      const { root, system } = harness();
      system.show(label({ DrawDistance: 5, Position: { x: 100, y: 0, z: 0 } }));
      system.update();
      expect(root.children[0].children[0]?.visible).toBe(false);
    });

    it('an attached label follows its target through the resolver', () => {
      const root = new Group();
      const factory = fakeCanvasFactory();
      let target: [number, number, number] = [0, 0, 0];
      const system = new TextLabelSystem({
        attachPositionOf: () => target,
        cameraPosition: (): [number, number, number] => [0, 0, 0],
        createCanvas: factory.canvas,
        entityRoot: root,
      });
      system.show(label({ PlayerAttachID: 4, Position: { x: 1, y: 2, z: 3 } }));
      target = [100, 200, 10];
      system.update();
      expect(root.children[0].children[0]?.position).toMatchObject({ x: 101, y: 202, z: 13 + 1.2 });
    });

    it('dispose clears everything', () => {
      const { root, system } = harness();
      system.show(label());
      system.dispose();
      expect(root.children.length).toBe(0);
    });
  });

  describe('line of sight (the wire LOS flag, script testLOS)', () => {
    const far = { Position: { x: 30, y: 0, z: 0 } };

    it('hides a static LOS label while the wall test reports a solid in between, shows it again when clear', () => {
      let clear = false;
      let nowMs = 0;
      const calls: [number[], number[]][] = [];
      const { root, system } = harness({
        lineOfSight: (from, to) => {
          calls.push([[...from], [...to]]);

          return clear;
        },
        now: () => nowMs,
      });
      system.show(label({ LOS: true, ...far }));
      system.update();
      expect(root.children[0].children[0]?.visible).toBe(false);
      // the ray runs camera -> a point 0.5 m short of the label (its own wall must not hide it)
      expect(calls[0][0]).toEqual([0, 0, 0]);
      expect(calls[0][1][0]).toBeCloseTo(29.5, 5);
      clear = true;
      nowMs = 250;
      system.update();
      expect(root.children[0].children[0]?.visible).toBe(true);
    });

    it('a label without the LOS flag is drawn through walls and never asks the seam', () => {
      const lineOfSight = vi.fn(() => false);
      const { root, system } = harness({ lineOfSight, now: () => 0 });
      system.show(label({ LOS: false, ...far }));
      system.update();
      expect(lineOfSight).not.toHaveBeenCalled();
      expect(root.children[0].children[0]?.visible).toBe(true);
    });

    it('an attached label skips the test (its ray would end inside its own target)', () => {
      const lineOfSight = vi.fn(() => false);
      const { root, system } = harness({ attachPositionOf: () => [30, 0, 0], lineOfSight, now: () => 0 });
      system.show(label({ LOS: true, PlayerAttachID: 3 }));
      system.update();
      expect(lineOfSight).not.toHaveBeenCalled();
      expect(root.children[0].children[0]?.visible).toBe(true);
    });

    it('does not test labels beyond DrawDistance, caches results for 200 ms and caps tests per frame', () => {
      const lineOfSight = vi.fn(() => true);
      let nowMs = 0;
      const { system } = harness({ lineOfSight, now: () => nowMs });
      system.show(label({ DrawDistance: 5, ...far, TextLabelID: 1 }));
      system.update();
      expect(lineOfSight).not.toHaveBeenCalled();
      for (let i = 0; i < 20; i += 1) {
        system.show(label({ Position: { x: 10 + i, y: 0, z: 0 }, TextLabelID: 10 + i }));
      }
      system.update();
      expect(lineOfSight).toHaveBeenCalledTimes(6); // budget per frame
      nowMs = 100;
      system.update();
      expect(lineOfSight).toHaveBeenCalledTimes(12); // the other labels' turn; tested ones stay cached
      nowMs = 120;
      system.update();
      nowMs = 140;
      system.update();
      expect(lineOfSight).toHaveBeenCalledTimes(20); // everyone tested once inside the 200 ms window
    });

    it('a throwing seam never hides labels; with no seam the flag is ignored (previous behaviour)', () => {
      const throwing = harness({
        lineOfSight: () => {
          throw new Error('physics not ready');
        },
        now: () => 0,
      });
      throwing.system.show(label({ ...far }));
      throwing.system.update();
      expect(throwing.root.children[0].children[0]?.visible).toBe(true);
      const none = harness();
      none.system.show(label({ ...far }));
      none.system.update();
      expect(none.root.children[0].children[0]?.visible).toBe(true);
    });
  });

  describe('legibility (judgement, visuals-3-2026-10-23 (historical report, removed))', () => {
    it('outlines every run in black before filling, with proportional measured advances', () => {
      const { fills, root, strokes, system } = harness();
      system.show(label());
      expect(strokes().map((s) => s.text)).toEqual(['hi', 'there']);
      expect(strokes().every((s) => s.style === '#000000' && s.width >= 3)).toBe(true);
      expect(fills().map((f) => f.text)).toEqual(['hi', 'there']);
      const sprite = root.children[0].children[0] as unknown as { scale: { x: number } };
      // 'hithere' measures 7 chars x 10 px in the stub + 2 x 4 px padding = 78 px
      expect(sprite.scale.x).toBeCloseTo(78 * 0.0153, 5);
    });
  });

  describe('overlap resolve (judgement: the native client de-overlaps nothing; closer label wins)', () => {
    /** Stub projector: one 100 px-wide rect per label, marching right with the GTA x coordinate. */
    const rectAt = (anchor: [number, number, number]): LabelScreenRect => ({
      height: 20,
      width: 100,
      x: anchor[0] * 10,
      y: 0,
    });
    const spriteOf = (root: Group, index: number): Sprite => root.children[0].children[index] as Sprite;
    const opacityOf = (root: Group, index: number): number =>
      (spriteOf(root, index).material as { opacity: number }).opacity;

    it('no projector seam keeps the previous behaviour: every label at its own full alpha', () => {
      const { root, system } = harness();
      system.show(label({ Position: { x: 5, y: 0, z: 0 }, TextLabelID: 1 }));
      system.show(label({ Position: { x: 10, y: 0, z: 0 }, TextLabelID: 2 }));
      system.update();
      expect(root.children[0].children.length).toBe(2);
      expect(opacityOf(root, 0)).toBe(1);
      expect(opacityOf(root, 1)).toBe(1);
    });

    it('a projector that answers null for everything (labels off screen) dims nothing', () => {
      const { root, system } = harness({ projectRect: () => null });
      system.show(label({ Position: { x: 5, y: 0, z: 0 }, TextLabelID: 1 }));
      system.show(label({ Position: { x: 10, y: 0, z: 0 }, TextLabelID: 2 }));
      system.update();
      expect(opacityOf(root, 0)).toBe(1);
      expect(opacityOf(root, 1)).toBe(1);
    });

    it('non-overlapping on-screen rects all keep their own alpha', () => {
      const { root, system } = harness({ projectRect: rectAt });
      system.show(label({ Position: { x: 5, y: 0, z: 0 }, TextLabelID: 1 })); // rect 50..150
      system.show(label({ Position: { x: 50, y: 0, z: 0 }, TextLabelID: 2 })); // rect 500..600
      system.update();
      expect(opacityOf(root, 0)).toBe(1);
      expect(opacityOf(root, 1)).toBe(1);
    });

    it('a farther label whose rect overlaps a closer one fades; the closer label stays full', () => {
      const { root, system } = harness({ projectRect: rectAt });
      system.show(label({ Position: { x: 5, y: 0, z: 0 }, TextLabelID: 1 })); // distance 5, rect 50..150
      system.show(label({ Position: { x: 10, y: 0, z: 0 }, TextLabelID: 2 })); // distance 10, rect 100..200
      system.update();
      expect(opacityOf(root, 0)).toBe(1);
      expect(opacityOf(root, 1)).toBeCloseTo(LABEL_OVERLAP_OPACITY, 5);
      // the resolve does not stick: moving the farther label clear restores it on the next frame
      system.show(label({ Position: { x: 60, y: 0, z: 0 }, TextLabelID: 2 }));
      system.update();
      expect(opacityOf(root, 1)).toBe(1);
    });

    it('identical positions (equal distance) resolve by label key, not insertion order', () => {
      const { root, system } = harness({ projectRect: rectAt });
      system.show(label({ Position: { x: 7, y: 0, z: 0 }, TextLabelID: 2 })); // shown first, higher key
      system.show(label({ Position: { x: 7, y: 0, z: 0 }, TextLabelID: 1 })); // shown second, lower key
      system.update();
      expect(opacityOf(root, 0)).toBeCloseTo(LABEL_OVERLAP_OPACITY, 5); // key 2 fades
      expect(opacityOf(root, 1)).toBe(1); // key 1 wins
    });

    it('a dimmed label keeps its own wire alpha under the fade (alpha 128 halves the dim)', () => {
      const { root, system } = harness({ projectRect: rectAt });
      system.show(label({ Col: { a: 128, b: 0, g: 255, r: 0 }, Position: { x: 5, y: 0, z: 0 }, TextLabelID: 1 }));
      system.show(label({ Col: { a: 128, b: 0, g: 255, r: 0 }, Position: { x: 10, y: 0, z: 0 }, TextLabelID: 2 }));
      system.update();
      expect(opacityOf(root, 0)).toBeCloseTo(128 / 255, 5);
      expect(opacityOf(root, 1)).toBeCloseTo((128 / 255) * LABEL_OVERLAP_OPACITY, 5);
    });
  });
});
