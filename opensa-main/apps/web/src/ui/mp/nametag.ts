import { CanvasTexture, type Object3D, Sprite, SpriteMaterial, SRGBColorSpace } from 'three';

/**
 * A floating remote-player nametag drawn the native SA-MP way
 * (samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R5-R8): the `name (id)` text in a bold Arial-family
 * face with a 1 px 4-direction black outline at CONSTANT screen size, over the
 * health bar that is always drawn with the tag (solid red fill on a dark tray in
 * a black border; native px geometry below) and the armour bar only when
 * armour > 0 (grey fill; the health stack shifts down 8 px under it). The zone
 * HUD is DOM-anchored, so world text needs its own billboard; this lives in the
 * app layer because it needs the DOM canvas.
 */

/** Native bar px per canvas pixel: 2x keeps the 1 px outline and 4 px fill crisp. */
const PX_SCALE = 2;
const FONT = 'bold 14px Arial, sans-serif';
/** Native px: bar border 41x6 at y+18 under the text; tray 38x4 inset 1. */
const BAR_BORDER_WIDTH = 41;
const BAR_BORDER_HEIGHT = 6;
const BAR_TRAY_WIDTH = 38;
const BAR_TRAY_HEIGHT = 4;
const BAR_TOP = 18;
/** Native px: border x −20…+21 and tray −19…+19 around the anchor (R6 table). */
export const BAR_BORDER_LEFT = -20;
/** Canvas row of the projected anchor (Out.y): the text hangs from it, the bars sit at +18 (R5/R6). [JUDGEMENT] seam: the text draw rect (top = Out.y + 17 − height) is read as text hugging the bar stack; calibrated in the gate. */
const ANCHOR_ROW = 0;
const TEXT_CENTER_ROW = 10;
/** Native px: the fill grows left-anchored from centre-19, width min(v,100)/2.6 (R6). */
export const BAR_FILL_LEFT = -19;
export const BAR_FILL_DIVISOR = 2.6;
/** Native px: with armour drawn the health stack shifts down 8 (R7). */
export const BAR_ARMOUR_SHIFT = 8;
/** Colours sampled from the 0.3.7 client (samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R6/R7). */
const HEALTH_FILL = 'rgb(185, 34, 40)';
const HEALTH_TRAY = 'rgb(75, 11, 20)';
const ARMOUR_FILL = 'rgb(200, 200, 200)';
const ARMOUR_TRAY = 'rgb(40, 40, 40)';
const CANVAS_HEIGHT = 34;

export interface NametagHandle extends Object3D {
  /** World height for the tag to hold a constant screen size at `distance` (R8; factor calibrated in the gate). */
  applyCameraDistance(distance: number): void;
  /** Redraws the bars for the remote's current vitals (health/armour percents). */
  setVitals(health: number, armour: number): void;
}

/** Native-px fill width of a health/armour bar for `value` (clamped to 0..100; R6). */
export function barFillWidth(value: number): number {
  return Math.min(Math.max(value, 0), 100) / BAR_FILL_DIVISOR;
}

/** Native-px top rows of the bar stacks: armour only shifts health when present (R7). */
export function barRows(armour: number): { armourTop: null | number; healthTop: number } {
  return { armourTop: armour > 0 ? BAR_TOP : null, healthTop: BAR_TOP + (armour > 0 ? BAR_ARMOUR_SHIFT : 0) };
}

/** `name (id)` — the native label text (R5). */
export function nametagText(name: string, id: number): string {
  return `${name} (${id})`;
}

/** One drawn bar row: the black border, the tray and the left-anchored fill around centre `cx`. */
function drawBar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  top: number,
  fill: string,
  tray: string,
  value: number,
): void {
  const left = cx + BAR_BORDER_LEFT;
  ctx.fillStyle = '#000';
  ctx.fillRect(left, top, BAR_BORDER_WIDTH, BAR_BORDER_HEIGHT);
  ctx.fillStyle = tray;
  ctx.fillRect(left + 1, top + 1, BAR_TRAY_WIDTH, BAR_TRAY_HEIGHT);
  ctx.fillStyle = fill;
  ctx.fillRect(cx + BAR_FILL_LEFT, top + 1, barFillWidth(value), BAR_TRAY_HEIGHT);
}

/** Text with the native 1 px 4-direction black outline (R5), centred at (cx, cy). */
function drawOutlinedText(ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number, color: string): void {
  ctx.font = FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#000';
  ctx.fillText(text, cx + 1, cy);
  ctx.fillText(text, cx - 1, cy);
  ctx.fillText(text, cx, cy + 1);
  ctx.fillText(text, cx, cy - 1);
  ctx.fillStyle = color;
  ctx.fillText(text, cx, cy);
}

/** [JUDGEMENT] World units of tag height per metre of camera distance: holds the old 0.5-unit tag at ~13 m; calibrated once in the browser gate. */
const SCREEN_SIZE_FACTOR = 0.038;

/** The remote's nametag: one canvas + texture, redrawn only on vitals change. */
export function createNametag(name: string, color: null | number, id: number): NametagHandle {
  const canvas = document.createElement('canvas');
  canvas.width = 128 * PX_SCALE;
  canvas.height = CANVAS_HEIGHT * PX_SCALE;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(PX_SCALE, PX_SCALE);
  const css = cssColor(color);
  let vitals = { armour: 0, health: 100 };

  const repaint = (): void => {
    const text = nametagText(name, id);
    ctx.font = FONT;
    const width = Math.max(Math.ceil(ctx.measureText(text).width) + 6, BAR_BORDER_WIDTH + 4);
    if (canvas.width !== width * PX_SCALE) {
      canvas.width = width * PX_SCALE;
      ctx.scale(PX_SCALE, PX_SCALE);
    }
    ctx.clearRect(0, 0, width, CANVAS_HEIGHT);
    drawOutlinedText(ctx, text, width / 2, TEXT_CENTER_ROW, css);
    const rows = barRows(vitals.armour);
    if (rows.armourTop !== null) {
      drawBar(ctx, width / 2, rows.armourTop, ARMOUR_FILL, ARMOUR_TRAY, vitals.armour);
    }
    drawBar(ctx, width / 2, rows.healthTop, HEALTH_FILL, HEALTH_TRAY, vitals.health);
  };
  repaint();

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  // Native draws tags in screen space with no depth test (R6): walls are the LOS pass's job, so a vehicle between never hides it.
  const sprite = new Sprite(
    new SpriteMaterial({ depthTest: false, depthWrite: false, map: texture, transparent: true }),
  );
  sprite.name = `Nametag:${name}`;
  sprite.renderOrder = 10;
  // The sprite position IS the projected anchor: pin it to the canvas row the native draw hangs from.
  sprite.center.set(0.5, 1 - ANCHOR_ROW / CANVAS_HEIGHT);
  const aspect = canvas.width / PX_SCALE / (canvas.height / PX_SCALE);

  return Object.assign(sprite, {
    applyCameraDistance(distance: number): void {
      const height = Math.max(distance, 0.5) * SCREEN_SIZE_FACTOR;
      sprite.scale.set(aspect * height, height, 1);
    },
    setVitals(health: number, armour: number): void {
      const next = { armour, health };
      if (next.armour === vitals.armour && next.health === vitals.health) return;
      vitals = next;
      repaint();
      texture.needsUpdate = true;
    },
  });
}

/** World-space chat-bubble text height (GTA units) — a touch smaller than the nametag. */
const BUBBLE_HEIGHT = 0.4;
const BUBBLE_FONT = 'bold 28px "Courier New", monospace';

/**
 * A chat bubble (SA-MP SetPlayerChatBubble, M5-10): the same canvas-sprite technique as the
 * nametag; the remote entity positions it above the tag and disposes its texture/material.
 */
export function createChatBubble(text: string, color: null | number): Object3D {
  return createTextSprite(text, color, BUBBLE_FONT, BUBBLE_HEIGHT, 'ChatBubble');
}

/** Text drawn onto a canvas texture on a camera-facing sprite (one texture + material per call). */
function createTextSprite(text: string, color: null | number, font: string, height: number, name: string): Object3D {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.font = font;
  const textWidth = ctx.measureText(text).width;
  canvas.width = Math.ceil(textWidth + 16);
  canvas.height = 48;
  const draw = canvas.getContext('2d')!;
  draw.font = font;
  draw.textAlign = 'center';
  draw.textBaseline = 'middle';
  draw.lineWidth = 6;
  draw.strokeStyle = 'rgba(0, 0, 0, 0.85)';
  draw.strokeText(text, canvas.width / 2, canvas.height / 2);
  draw.fillStyle = cssColor(color);
  draw.fillText(text, canvas.width / 2, canvas.height / 2);

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ depthWrite: false, map: texture, transparent: true }));
  sprite.name = name;
  sprite.scale.set((canvas.width / canvas.height) * height, height, 1);

  return sprite;
}

/** 0xRRGGBBAA → '#rrggbb' (alpha ignored; tags stay opaque). */
function cssColor(color: null | number): string {
  if (color === null) {
    return '#ffffff';
  }
  const r = (color >>> 24) & 0xff;
  const g = (color >>> 16) & 0xff;
  const b = (color >>> 8) & 0xff;

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}
