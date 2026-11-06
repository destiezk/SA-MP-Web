import { describe, expect, it, vi } from 'vitest';

import {
  ARIAL_ASCENT_PER_CELL,
  ARIAL_EM_PER_CELL,
  MATERIAL_TEXT_SIZES,
  materialTextTexture,
} from './object-material-text';
import { ObjectMaterialType, type ServerObjectMaterialData } from './types';

function data(overrides: Partial<ServerObjectMaterialData> = {}): ServerObjectMaterialData {
  return {
    alignment: 1,
    backgroundColour: { a: 128, b: 30, g: 20, r: 10 },
    bold: true,
    fontColour: { a: 255, b: 200, g: 240, r: 255 },
    fontOrTexture: 'Arial',
    fontSize: 24,
    materialColour: { a: 0, b: 0, g: 0, r: 0 },
    materialSize: 90,
    model: 0,
    textOrTXD: 'SA-MP\nWELCOME',
    type: ObjectMaterialType.Text,
    used: true,
    ...overrides,
  };
}
describe('materialTextTexture', () => {
  describe('negative cases', () => {
    it('fails softly without a 2D canvas context', () => {
      expect(
        materialTextTexture(data(), () => ({ getContext: () => null }) as unknown as HTMLCanvasElement),
      ).toBeNull();
    });
  });
  describe('native parity (samp.dll disassembly, visuals-3-2026-10-23 (historical report, removed))', () => {
    function draw(overrides: Partial<ServerObjectMaterialData>): {
      canvas: { height: number; width: number };
      ctx: { fillRect: ReturnType<typeof vi.fn>; fillText: ReturnType<typeof vi.fn>; font: string; textAlign: string };
    } {
      const ctx = { fillRect: vi.fn(), fillStyle: '', fillText: vi.fn(), font: '', textAlign: '', textBaseline: '' };
      const canvas = { getContext: (): typeof ctx => ctx, height: 0, width: 0 };
      materialTextTexture(data(overrides), () => canvas as unknown as HTMLCanvasElement);

      return { canvas, ctx };
    }

    it('draws nothing for a material size code outside the 14 native sizes', () => {
      for (const materialSize of [0, 5, 15, 150, 255]) {
        const { ctx } = draw({ materialSize });
        expect(ctx.fillText).not.toHaveBeenCalled();
        expect(materialTextTexture(data({ materialSize }), () => ({ getContext: () => ({}) }) as never)).toBeNull();
      }
    });

    it('treats fontSize as the GDI cell height (em = fontSize x 2048/2288 for Arial), not as the em size', () => {
      const { ctx } = draw({ bold: false, fontSize: 100 });
      expect(ctx.font).toContain(`${Math.round(100 * ARIAL_EM_PER_CELL * 100) / 100}px`);
      expect(ctx.font).not.toContain(' 100px');
      expect(ctx.font.startsWith('bold')).toBe(false);
    });

    it.each([
      [0, 'left'],
      [2, 'right'],
    ])('alignment %i is TOP aligned (DrawText default), not vertically centred', (alignment) => {
      const { ctx } = draw({ alignment, fontSize: 24, materialSize: 100, textOrTXD: 'one\ntwo' });
      expect(ctx.fillText.mock.calls[0][2]).toBeCloseTo(24 * ARIAL_ASCENT_PER_CELL, 5);
      expect(ctx.fillText.mock.calls[1][2]).toBeCloseTo(24 * ARIAL_ASCENT_PER_CELL + 24, 5);
    });

    it('centre alignment centres a SINGLE line vertically but stacks multiple lines from the top (DT_VCENTER)', () => {
      const single = draw({ alignment: 1, fontSize: 24, materialSize: 100, textOrTXD: 'one' });
      expect(single.ctx.fillText.mock.calls[0][2]).toBeCloseTo((256 - 24) / 2 + 24 * ARIAL_ASCENT_PER_CELL, 5);
      const multi = draw({ alignment: 1, fontSize: 24, materialSize: 100, textOrTXD: 'one\ntwo' });
      expect(multi.ctx.fillText.mock.calls[0][2]).toBeCloseTo(24 * ARIAL_ASCENT_PER_CELL, 5);
    });

    it('anchors left text at rect.left 0 and right text at rect.right = texture width (no padding)', () => {
      expect(draw({ alignment: 0, materialSize: 90 }).ctx.fillText.mock.calls[0][1]).toBe(0);
      expect(draw({ alignment: 2, materialSize: 90 }).ctx.fillText.mock.calls[0][1]).toBe(256);
    });

    it('does not wrap or parse {RRGGBB}: the text is drawn verbatim, one fillText per line', () => {
      const text = '{FF0000}A very long line that does not fit the 32 pixel wide texture at all';
      const { ctx } = draw({ materialSize: 10, textOrTXD: text });
      expect(ctx.fillText).toHaveBeenCalledTimes(1);
      expect(ctx.fillText.mock.calls[0][0]).toBe(text);
    });
  });
  describe('positive cases', () => {
    it('renders multiline text using wire size, ARGB colours, bold font and centre alignment', () => {
      const ctx = { fillRect: vi.fn(), fillStyle: '', fillText: vi.fn(), font: '', textAlign: '', textBaseline: '' };
      const canvas = { getContext: (): typeof ctx => ctx, height: 0, width: 0 };
      const texture = materialTextTexture(data(), () => canvas as unknown as HTMLCanvasElement);
      expect([canvas.width, canvas.height]).toEqual([256, 128]);
      expect(ctx.font).toContain(`bold ${Math.round(24 * ARIAL_EM_PER_CELL * 100) / 100}px`);
      expect(ctx.textAlign).toBe('center');
      expect(ctx.fillStyle).toBe('rgba(255,240,200,1)');
      expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 256, 128);
      expect(ctx.fillText.mock.calls[0]).toEqual(['SA-MP', 128, 24 * ARIAL_ASCENT_PER_CELL]);
      expect(ctx.fillText.mock.calls[1]).toEqual(['WELCOME', 128, 24 * ARIAL_ASCENT_PER_CELL + 24]);
      expect(texture?.image).toBe(canvas);
      expect(texture?.flipY).toBe(false);
      expect(Object.keys(MATERIAL_TEXT_SIZES)).toHaveLength(14);
    });
    it.each([
      [0, 'left', 0],
      [2, 'right', 256],
    ])('supports alignment %i', (alignment, expected, x) => {
      const ctx = { fillRect: vi.fn(), fillStyle: '', fillText: vi.fn(), font: '', textAlign: '', textBaseline: '' };
      materialTextTexture(
        data({ alignment }),
        () => ({ getContext: (): typeof ctx => ctx }) as unknown as HTMLCanvasElement,
      );
      expect(ctx.textAlign).toBe(expected);
      expect(ctx.fillText.mock.calls[0][1]).toBe(x);
    });
  });
});
