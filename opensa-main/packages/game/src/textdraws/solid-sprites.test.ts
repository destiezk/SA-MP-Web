import { describe, expect, it } from 'vitest';

import type { TextdrawColour, TextdrawCreate } from './types';

import { solidSpriteColour, solidSpriteResolver } from './solid-sprites';
import { TextdrawStore } from './textdraw-model';

const WHITE: TextdrawColour = { a: 255, b: 255, g: 255, r: 255 };

function sprite(text: string, letter: TextdrawColour = WHITE): ReturnType<TextdrawStore['snapshot']>[number] {
  const store = new TextdrawStore({ now: null });
  const draw: TextdrawCreate = {
    Alignment: 1,
    BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: letter,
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
    Text: text,
    TextDrawID: 1,
    TextSize: { x: 50, y: 20 },
    UseBox: false,
    Zoom: 1,
  };
  store.create(draw);

  return store.snapshot()[0];
}

describe('solidSpriteColour', () => {
  describe('negative cases', () => {
    it('returns null for textured sprites that are not flat', () => {
      expect(solidSpriteColour('ld_dual:dualgun', WHITE)).toBeNull();
      expect(solidSpriteColour('ld_spac:light', WHITE)).toBeNull();
      expect(solidSpriteColour('ld_otb:gride1', WHITE)).toBeNull();
    });

    it('returns null for malformed or empty sprite text', () => {
      expect(solidSpriteColour('', WHITE)).toBeNull();
      expect(solidSpriteColour('white', WHITE)).toBeNull();
      expect(solidSpriteColour(':white', WHITE)).toBeNull();
      expect(solidSpriteColour('ld_spac:', WHITE)).toBeNull();
    });

    it('does not treat unverified names as flat (blanktex / samaps are not guessed)', () => {
      expect(solidSpriteColour('blanktex:blanktex', WHITE)).toBeNull();
      expect(solidSpriteColour('ld_chat:dpad_lr', WHITE)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('resolves the verified flat-white sprites to the tint', () => {
      const tint = { a: 128, b: 0x34, g: 0x16, r: 0x9c };

      for (const name of ['ld_spac:white', 'ld_dual:white', 'ld_bum:blkdot', 'ld_drv:blkdot', 'ld_plan:blkdot']) {
        expect(solidSpriteColour(name, tint)).toEqual(tint);
      }
    });

    it('is case-insensitive and trims', () => {
      expect(solidSpriteColour(' LD_SPAC:White ', WHITE)).toEqual(WHITE);
    });

    it('keeps flat-black sprites black and takes only alpha from the tint', () => {
      expect(solidSpriteColour('ld_spac:black', { a: 100, b: 200, g: 150, r: 50 })).toEqual({
        a: 100,
        b: 0,
        g: 0,
        r: 0,
      });
    });
  });
});

describe('solidSpriteResolver', () => {
  describe('negative cases', () => {
    it('returns null so the placeholder stays for unknown sprites', () => {
      expect(solidSpriteResolver(sprite('ld_dual:dualgun'))).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('returns a one-colour gradient carrying the tint and alpha', () => {
      const view = sprite('ld_spac:white', { a: 128, b: 0, g: 0, r: 255 });

      expect(solidSpriteResolver(view)).toBe('linear-gradient(rgba(255, 0, 0, 0.502), rgba(255, 0, 0, 0.502))');
    });

    it('follows PlayerTextDrawSetString text changes', () => {
      const store = new TextdrawStore({ now: null });
      const view = sprite('ld_dual:dualgun');
      store.create(view.draw);
      store.setString(view.draw, 'ld_dual:white');

      expect(solidSpriteResolver(store.snapshot()[0])).not.toBeNull();
    });
  });
});
