import type { TextdrawView } from './textdraw-model';
import type { TextdrawColour, TextdrawCreate } from './types';

import { TextdrawStore } from './textdraw-model';

export const WHITE: TextdrawColour = { a: 255, b: 255, g: 255, r: 255 };

/** One store-built view (so `text`/`runs` are what the real pipeline produces). */
export function viewOf(overrides: Partial<TextdrawCreate>): TextdrawView {
  const store = new TextdrawStore({ now: null });
  store.create({
    Alignment: 1,
    BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: WHITE,
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 10, y: 10 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 0,
    Style: 4,
    Text: '',
    TextDrawID: 1,
    TextSize: { x: 50, y: 20 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  });

  return store.snapshot()[0];
}

export const spriteView = (text: string, tint: TextdrawColour = WHITE): TextdrawView =>
  viewOf({ LetterColour: tint, Style: 4, Text: text });

export const modelView = (overrides: Partial<TextdrawCreate> = {}): TextdrawView =>
  viewOf({ Model: 0, Style: 5, Text: '_', ...overrides });
