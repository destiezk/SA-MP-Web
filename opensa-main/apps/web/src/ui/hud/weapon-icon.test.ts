// @vitest-environment jsdom
import type { RadarRaster } from '@opensa/game/radar/types';

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WeaponIcon, weaponIconId } from './weapon-icon';

const raster: RadarRaster = { height: 1, pixels: new Uint8ClampedArray([255, 0, 0, 255]), width: 1 };

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        clearRect: vi.fn(),
        createImageData: () => ({ data: new Uint8ClampedArray(4) }),
        drawImage: vi.fn(),
        putImageData: vi.fn(),
      }) as unknown as CanvasRenderingContext2D,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('WeaponIcon', () => {
  describe('negative cases', () => {
    it.each(['', 'FIST', 'UNARMED', 'POOL_CUE', 'toString', '__proto__'])('has no icon id for %j', (name) => {
      expect(weaponIconId(name)).toBeNull();
    });

    it('keeps the unsupported fallback for an unknown token without calling the loader', () => {
      const load = vi.fn();
      const view = render(createElement(WeaponIcon, { load, name: 'NOT_A_WEAPON' }));
      expect(load).not.toHaveBeenCalled();
      expect(view.getByTestId('weapon-icon').getAttribute('data-weapon-id')).toBe('unsupported');
    });

    it('keeps a visible fallback when assets are missing or reject', async () => {
      const load = vi.fn().mockResolvedValue(null);
      const view = render(createElement(WeaponIcon, { load, name: 'PISTOL' }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.getByTestId('weapon-icon').getAttribute('data-icon-state')).toBe('fallback');
      expect(view.getByLabelText('PISTOL', { selector: 'span' }).textContent).toBe('?');
    });

    it('does not display a late previous weapon load after switching weapons', async () => {
      let resolveOld: (value: RadarRaster) => void = () => {
        throw new Error('The initial load must start before switching');
      };
      const load = vi.fn((id: number) =>
        id === 22
          ? new Promise<RadarRaster>((resolve) => {
              resolveOld = resolve;
            })
          : Promise.resolve(null),
      );
      const view = render(createElement(WeaponIcon, { load, name: 'PISTOL' }));
      view.rerender(createElement(WeaponIcon, { load, name: 'SPAS12' }));
      await act(async () => {
        resolveOld(raster);
        await Promise.resolve();
      });
      expect(view.getByTestId('weapon-icon').getAttribute('data-weapon-id')).toBe('27');
      expect(view.getByTestId('weapon-icon').getAttribute('data-icon-state')).toBe('fallback');
    });
  });

  describe('positive cases', () => {
    it('resolves every non-firearm token to its SA-MP id and keeps the firearm ids', () => {
      expect(weaponIconId(null)).toBe(0);
      expect(weaponIconId('PISTOL')).toBe(22);
      expect(weaponIconId('MINIGUN')).toBe(38);
      expect(weaponIconId('KNIFE')).toBe(4);
      expect(weaponIconId('GRENADE')).toBe(16);
      expect(weaponIconId('RLAUNCHER_HS')).toBe(36);
      expect(weaponIconId('PARACHUTE')).toBe(46);
    });

    it('asks the loader for a non-firearm icon id instead of showing the unsupported fallback', async () => {
      const load = vi.fn().mockResolvedValue(raster);
      const view = render(createElement(WeaponIcon, { load, name: 'KNIFE' }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(load).toHaveBeenCalledWith(4);
      expect(view.getByTestId('weapon-icon').getAttribute('data-weapon-id')).toBe('4');
      expect(view.getByTestId('weapon-icon').getAttribute('data-icon-state')).toBe('loaded');
    });

    it('loads the selected authored icon and changes to the fist after becoming unarmed', async () => {
      const load = vi.fn().mockResolvedValue(raster);
      const view = render(createElement(WeaponIcon, { load, name: 'SPAS12' }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(load).toHaveBeenCalledWith(27);
      expect(view.getByTestId('weapon-icon').getAttribute('data-icon-state')).toBe('loaded');
      expect(view.getByRole('img').getAttribute('aria-label')).toBe('SPAS12');
      view.rerender(createElement(WeaponIcon, { load, name: null }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(load).toHaveBeenCalledWith(0);
      expect(view.getByTestId('weapon-icon').getAttribute('data-weapon-id')).toBe('0');
      expect(view.getByRole('img').getAttribute('aria-label')).toBe('Unarmed');
    });
  });
});
