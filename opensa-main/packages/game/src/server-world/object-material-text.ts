import { CanvasTexture, SRGBColorSpace, type Texture } from 'three';

import type { GtaColour, ServerObjectMaterialData } from './types';

/** SA-MP OBJECT_MATERIAL_SIZE_32x32..512x512 (10..140, SDK objects.hpp). */
export const MATERIAL_TEXT_SIZES: Readonly<Record<number, readonly [number, number]>> = {
  10: [32, 32],
  20: [64, 32],
  30: [64, 64],
  40: [128, 32],
  50: [128, 64],
  60: [128, 128],
  70: [256, 32],
  80: [256, 64],
  90: [256, 128],
  100: [256, 256],
  110: [512, 64],
  120: [512, 128],
  130: [512, 256],
  140: [512, 512],
};

/**
 * Arial's vertical metrics (unitsPerEm 2048, ascent 1854, descent 434): the native client asks GDI for a font
 * whose CELL height (ascent + descent) equals the wire `fontSize`, so the em size is `fontSize * 2048 / 2288`
 * (about 0.895) and the baseline of a top-aligned line sits `fontSize * 1854 / 2288` below the texture top.
 */
export const ARIAL_EM_PER_CELL = 2048 / 2288;
export const ARIAL_ASCENT_PER_CELL = 1854 / 2288;

/**
 * Draw one SetObjectMaterialText slot into a texture the way the 0.3.7 client does (disassembly of
 * `samp.dll`, see visuals-3-2026-10-23 (historical report, removed)): a `materialSize` code that is not one of the 14 sizes draws
 * nothing (null); the target is cleared to the background ARGB; the font is `D3DXCreateFont(height =
 * fontSize, weight 700 or 400, DEFAULT_CHARSET, face)`, so `fontSize` is the CELL height (see
 * {@link ARIAL_EM_PER_CELL}); the text is one `DrawText` call into the rectangle (0, 0, width, height) with
 * NOCLIP and no word-break (long lines are not wrapped; `\n` breaks lines); left and right alignment are
 * TOP-aligned, centre is `DT_CENTER | DT_VCENTER`, which only centres a SINGLE line vertically. No `{RRGGBB}`
 * colour parsing happens on this path, the text is drawn verbatim in the font colour.
 */
export function materialTextTexture(
  data: ServerObjectMaterialData,
  createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas'),
): null | Texture {
  if (typeof document === 'undefined' && arguments.length < 2) return null;
  const dimensions = MATERIAL_TEXT_SIZES[data.materialSize];
  if (dimensions === undefined) return null; // native: the size lookup fails and nothing is drawn
  const [width, height] = dimensions;
  const canvas = createCanvas();
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = rgba(data.backgroundColour);
  ctx.fillRect(0, 0, width, height);
  const cell = Math.min(255, Math.max(1, data.fontSize));
  const em = Math.round(cell * ARIAL_EM_PER_CELL * 100) / 100;
  // Font family is quoted to keep wire strings from introducing CSS font declarations.
  const family = data.fontOrTexture.replace(/["\\\r\n]/g, '') || 'Arial';
  ctx.font = `${data.bold ? 'bold ' : ''}${em}px "${family}", Arial, sans-serif`;
  ctx.fillStyle = rgba(data.fontColour);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = data.alignment === 1 ? 'center' : data.alignment === 2 ? 'right' : 'left';
  const x = data.alignment === 1 ? width / 2 : data.alignment === 2 ? width : 0;
  const lines = data.textOrTXD.replace(/\r/g, '').split('\n');
  const top = data.alignment === 1 && lines.length === 1 ? (height - cell) / 2 : 0;
  const ascent = cell * ARIAL_ASCENT_PER_CELL;
  lines.forEach((line, index) => ctx.fillText(line, x, top + ascent + index * cell));
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.flipY = false; // DFF UVs share the top-left raster convention of native TXDs.
  texture.name = `ServerObjectText:${data.textOrTXD.slice(0, 48)}`;

  return texture;
}

function rgba(colour: GtaColour): string {
  return `rgba(${colour.r},${colour.g},${colour.b},${colour.a / 255})`;
}
