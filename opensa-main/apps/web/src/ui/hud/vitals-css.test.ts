import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const vitals = readFileSync(new URL('vitals.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const places = readFileSync(new URL('place-names.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('vitals.css low-health blink', () => {
  describe('negative cases', () => {
    it('blinks only the health bar, never armour or breath', () => {
      expect(vitals).not.toMatch(/sa-armour-bar\[data-blink/);
      expect(vitals).not.toMatch(/sa-breath-bar\[data-blink/);
    });

    it('does not use opacity or a fade: the native bar is skipped, not dimmed', () => {
      const keyframes = /@keyframes sa-low-health-blink\s*\{([\s\S]*?\})\s*\}/.exec(vitals)?.[1] ?? '';
      expect(keyframes).toContain('visibility');
      expect(keyframes).not.toContain('opacity');
    });
  });

  describe('positive cases', () => {
    it('runs the 16-frame cycle at 30 fps, forever, only while data-blink is true', () => {
      expect(vitals).toMatch(
        /\.sa-health-bar\[data-blink='true'\]\s*\{\s*animation:\s*sa-low-health-blink calc\(16s \/ 30\) infinite;/,
      );
    });

    it('hides for the first half of the cycle and shows for the second (frames 0-7 off, 8-15 on)', () => {
      expect(vitals).toMatch(/0%, 49\.99%\s*\{\s*visibility:\s*hidden;/);
      expect(vitals).toMatch(/50%, 100%\s*\{\s*visibility:\s*visible;/);
    });
  });
});

describe('vitals.css clock and money size', () => {
  describe('negative cases', () => {
    it('no longer uses the 29-unit judgement that was 1.46x the native line cell', () => {
      expect(vitals).not.toMatch(/\.sa-hud-money\s*\{[^}]*font-size:\s*calc\(29 \*/);
    });
  });

  describe('positive cases', () => {
    it('sets the shared clock and money font from the native 19.8-unit line cell (22 units at the 10:9 font:cell ratio)', () => {
      expect(vitals).toMatch(/\.sa-hud-money\s*\{[^}]*font-size:\s*calc\(22 \* var\(--sa-uy\)\)/);
    });
  });
});

describe('place-names.css native placement', () => {
  describe('negative cases', () => {
    it('keeps the label sizes on the clock ratio: not the old 50 / 40 units', () => {
      expect(places).not.toMatch(/font-size:\s*calc\((50|40) \*/);
    });

    it('has no hard-coded pixel offsets for the labels (native units only)', () => {
      expect(places).not.toMatch(/(?:right|bottom|top)\s*:\s*\d+px/);
    });
  });

  describe('positive cases', () => {
    it('sizes the area and vehicle names 38 and 30 units (native cells 34.2 and 27 at the 10:9 ratio)', () => {
      expect(places).toMatch(/\.sa-hud-zone\s*\{[^}]*font-size:\s*calc\(38 \*/);
      expect(places).toMatch(/\.sa-hud-vehicle\s*\{[^}]*font-size:\s*calc\(30 \*/);
    });

    it('anchors the area name 28 units above the bottom (448 - 104 + 76), colour light blue, 180-unit wrap', () => {
      expect(places).toMatch(/\.sa-hud-zone\s*\{[^}]*bottom:\s*calc\(28 \* var\(--sa-uy\)\)/);
      expect(places).toMatch(/\.sa-hud-zone\s*\{[^}]*max-width:\s*calc\(180 \* var\(--sa-ux\)\)/);
      expect(places).toMatch(/\.sa-hud-zone\s*\{[^}]*color:\s*#accbf1/);
    });

    it('puts the vehicle name top at 344 units (448 - 104), colour green, on the 32-unit right margin', () => {
      expect(places).toMatch(/\.sa-hud-vehicle\s*\{[^}]*top:\s*calc\(344 \* var\(--sa-uy\)\)/);
      expect(places).toMatch(/\.sa-hud-vehicle\s*\{[^}]*color:\s*#36682c/);
      expect(places).toMatch(/right:\s*var\(--sa-margin\)/);
    });
  });
});
