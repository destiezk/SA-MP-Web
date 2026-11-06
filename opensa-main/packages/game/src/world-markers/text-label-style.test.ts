import { describe, expect, it } from 'vitest';

import type { ServerTextLabel } from './types';

import {
  LABEL_ATTACH_HEIGHT,
  labelAnchorOf,
  labelLinesOf,
  labelLosTarget,
  labelNeedsLos,
  labelSpriteScale,
  labelVisible,
  labelWorldSize,
} from './text-label-style';

function label(overrides: Partial<ServerTextLabel> = {}): ServerTextLabel {
  return {
    Col: { a: 0xff, b: 0, g: 255, r: 0 },
    DrawDistance: 200,
    LOS: true,
    PlayerAttachID: 0xffff,
    PlayerTextLabel: false,
    Position: { x: 10, y: 20, z: 30 },
    Text: 'hello',
    TextLabelID: 1,
    VehicleAttachID: 0xffff,
    ...overrides,
  };
}

describe('labelLinesOf', () => {
  describe('negative cases', () => {
    it('plain text is one span with the base colour', () => {
      const lines = labelLinesOf('hello', 0x112233);
      expect(lines).toEqual([[{ color: 0x112233, text: 'hello' }]]);
    });
  });

  describe('positive cases', () => {
    it('splits embedded {RRGGBB} colours and ~n~ newlines (the textdraw grammar)', () => {
      const lines = labelLinesOf('{00FF00}MARKERS {FFFFFF}PROOF~n~row two', null);
      expect(lines).toEqual([
        [
          { color: 0x00ff00, text: 'MARKERS ' },
          { color: 0xffffff, text: 'PROOF' },
        ],
        // The colour embed carries across the newline (the parser keeps its state).
        [{ color: 0xffffff, text: 'row two' }],
      ]);
    });
  });
});

describe('labelSpriteScale', () => {
  it('scales with the widest line and the line count (character cells)', () => {
    const scale = labelSpriteScale(labelLinesOf('abc~n~longer line', null));
    expect(scale.width).toBe(11 * 0.28);
    expect(scale.height).toBe(2 * 0.55);
  });
});

describe('labelAnchorOf', () => {
  describe('negative cases', () => {
    it('a static label anchors at its own Position', () => {
      expect(labelAnchorOf(label(), () => null)).toEqual([10, 20, 30]);
    });

    it('an attached label has no anchor while the target is unknown (its Position is only the offset)', () => {
      const attached = label({ PlayerAttachID: 5, Position: { x: 1, y: 2, z: 3 } });
      expect(labelAnchorOf(attached, () => null)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('an attached label rides its target: target position + wire offset + chest lift', () => {
      const attached = label({ PlayerAttachID: 5, Position: { x: 0, y: 0, z: 2 } });
      expect(labelAnchorOf(attached, () => [100, 200, 10])).toEqual([100, 200, 10 + 2 + LABEL_ATTACH_HEIGHT]);
    });

    it('a vehicle attach uses the same path', () => {
      const attached = label({ Position: { x: 1, y: 1, z: 1 }, VehicleAttachID: 7 });
      expect(labelAnchorOf(attached, () => [0, 0, 0])).toEqual([1, 1, 1 + LABEL_ATTACH_HEIGHT]);
    });
  });
});

describe('labelVisible', () => {
  it('culls beyond DrawDistance, keeps within', () => {
    const info = label({ DrawDistance: 40, Position: { x: 0, y: 0, z: 0 } });
    expect(labelVisible(info, [0, 0, 0], [39, 0, 0])).toBe(true);
    expect(labelVisible(info, [0, 0, 0], [41, 0, 0])).toBe(false);
  });
});

describe('labelLosTarget', () => {
  it('pulls the far end back toward the camera by the margin', () => {
    expect(labelLosTarget([10, 0, 0], [0, 0, 0], 0.5)).toEqual([9.5, 0, 0]);
    const t = labelLosTarget([0, 10, 5], [0, 0, 5], 2)!;
    expect(t[1]).toBeCloseTo(8, 9);
  });

  it('has no segment to test when the camera is within the margin (or on the label)', () => {
    expect(labelLosTarget([1, 0, 0], [0.8, 0, 0], 0.5)).toBeNull();
    expect(labelLosTarget([1, 1, 1], [1, 1, 1])).toBeNull();
  });
});

describe('labelNeedsLos', () => {
  it('is the wire LOS flag on a static label only', () => {
    expect(labelNeedsLos(label({ LOS: true }))).toBe(true);
    expect(labelNeedsLos(label({ LOS: false }))).toBe(false);
    expect(labelNeedsLos(label({ LOS: true, PlayerAttachID: 3 }))).toBe(false);
    expect(labelNeedsLos(label({ LOS: true, VehicleAttachID: 3 }))).toBe(false);
  });
});

describe('labelWorldSize', () => {
  it('maps measured canvas pixels to metres, never below one pixel', () => {
    expect(labelWorldSize(100, 50)).toEqual({ height: 50 * 0.0153, width: 100 * 0.0153 });
    expect(labelWorldSize(0, 0).width).toBeGreaterThan(0);
  });
});
