import type { RWTexture } from '@opensa/renderware';

import { describe, expect, it } from 'vitest';

import { overlayCjTexture } from './gta-sa-cj-textures';

function texture(pixels: number[]): RWTexture {
  return {
    format: 'rgba8888',
    hasAlpha: true,
    height: 1,
    maskName: '',
    mipmaps: [{ data: new Uint8Array(pixels), height: 1, width: pixels.length / 4 }],
    name: 'torso',
    width: pixels.length / 4,
  };
}

describe('native CJ texture overlay', () => {
  describe('negative cases', () => {
    it('rejects unsupported encodings and mismatched texture layouts', () => {
      const base = texture([10, 20, 30, 255]);
      expect(() => overlayCjTexture({ ...base, format: 'dxt1' }, base)).toThrow('RGBA');
      expect(() => overlayCjTexture(base, texture([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow('dimensions');
      expect(() => overlayCjTexture({ ...base, mipmaps: [] }, base)).toThrow('incomplete');
    });
  });

  describe('positive cases', () => {
    it('copies nonzero-alpha clothing texels, preserves bare skin and never mutates either source', () => {
      const base = texture([10, 20, 30, 255, 40, 50, 60, 255]);
      const clothes = texture([200, 100, 50, 128, 255, 255, 255, 0]);
      const composed = overlayCjTexture(base, clothes);
      expect([...composed.mipmaps[0].data]).toEqual([200, 100, 50, 128, 40, 50, 60, 255]);
      expect([...base.mipmaps[0].data]).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);
      expect(composed.mipmaps).toHaveLength(1);
    });
  });
});
