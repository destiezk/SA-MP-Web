import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { boundedVital, isLowHealth, VitalsBars } from './vitals-bars';
import { weaponIconId } from './weapon-icon';

describe('vitals bars and weapon selection', () => {
  describe('negative cases', () => {
    it('bounds negative, excessive and non-finite vitals', () => {
      expect(boundedVital(-20)).toBe(0);
      expect(boundedVital(150)).toBe(100);
      expect(boundedVital(NaN)).toBe(0);
      expect(boundedVital(Infinity)).toBe(0);
    });

    it('draws no armour bar at 1 armour or less, like CHud::RenderArmorBar', () => {
      const markup = renderToStaticMarkup(createElement(VitalsBars, { armour: 1, health: 100 }));
      expect(markup).not.toContain('sa-armour-bar');
      expect(markup).toContain('data-armour="1"');
      expect(markup.match(/<progress/g)).toHaveLength(1);
    });

    it('leaves an unknown weapon token to the explicit fallback', () => {
      expect(weaponIconId('UNKNOWN_WEAPON')).toBeNull();
    });

    it('does not blink the health bar at 10 or more, nor for NaN and infinite readings', () => {
      for (const health of [10, 10.4, 50, 100, 200, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(isLowHealth(health)).toBe(false);
      }
      const markup = renderToStaticMarkup(createElement(VitalsBars, { armour: 0, health: 10 }));
      expect(markup).toContain('data-blink="false"');
    });
  });

  describe('positive cases', () => {
    it('renders independent accessible health and armour values', () => {
      const markup = renderToStaticMarkup(createElement(VitalsBars, { armour: 77, health: 42 }));
      expect(markup).toContain('aria-label="Health 42"');
      expect(markup).toContain('aria-label="Armour 77"');
      expect(markup).toContain('data-armour="77"');
      expect(markup).toContain('data-health="42"');
      expect(markup).toContain('value="77"');
      expect(markup).toContain('value="42"');
    });

    it('retains the full-health bar and exposes the no-armour state', () => {
      const markup = renderToStaticMarkup(createElement(VitalsBars, { armour: 0, health: 100 }));
      expect(markup).toContain('data-health="100"');
      expect(markup).toContain('data-armour="0"');
      expect(markup.match(/<progress/g)).toHaveLength(1);
    });

    it('adds a breath bar only while a breath fraction is supplied', () => {
      const markup = renderToStaticMarkup(createElement(VitalsBars, { armour: 50, breath: 0.5, health: 100 }));
      expect(markup).toContain('sa-breath-bar');
      expect(markup.match(/<progress/g)).toHaveLength(3);
    });

    it('marks the health bar for the native low-health blink below 10, int-truncated like (int)m_fHealth', () => {
      for (const health of [9.99, 9, 5, 1, 0, -3]) {
        expect(isLowHealth(health)).toBe(true);
      }
      const markup = renderToStaticMarkup(createElement(VitalsBars, { armour: 80, health: 4 }));
      expect(markup).toContain('data-blink="true"');
      expect(markup.match(/data-blink/g)).toHaveLength(1); // only the health bar blinks
    });

    it('selects fists and all grantable gun icons using protocol weapon ids', () => {
      expect(weaponIconId(null)).toBe(0);
      expect(weaponIconId('PISTOL')).toBe(22);
      expect(weaponIconId('PISTOL_SILENCED')).toBe(23);
      expect(weaponIconId('SPAS12')).toBe(27);
      expect(weaponIconId('M4')).toBe(31);
      expect(weaponIconId('MINIGUN')).toBe(38);
    });
  });
});
