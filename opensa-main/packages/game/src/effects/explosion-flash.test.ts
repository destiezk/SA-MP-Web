import { Object3D, type Sprite, Texture } from 'three';
import { describe, expect, it } from 'vitest';

import { explosionFlashForType, ExplosionFlashFx, FLASH_LIFETIME_S } from './explosion-flash';

describe('explosionFlashForType', () => {
  describe('negative cases', () => {
    it('gives the molotov no light', () => {
      expect(explosionFlashForType(1)).toBeNull();
    });

    it('gives tank fire, small and RC vehicle no light', () => {
      expect(explosionFlashForType(10)).toBeNull();
      expect(explosionFlashForType(11)).toBeNull();
      expect(explosionFlashForType(12)).toBeNull();
    });

    it('gives unknown types no light (no crash either)', () => {
      expect(explosionFlashForType(-1)).toBeNull();
      expect(explosionFlashForType(13)).toBeNull();
      expect(explosionFlashForType(100)).toBeNull();
      expect(explosionFlashForType(4.5)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('flashes the grenade group pale yellow at radius 20 for 0.75 s', () => {
      for (const type of [0, 2, 3, 8, 9]) {
        const plan = explosionFlashForType(type);
        expect(plan?.color).toEqual([1, 1, 0.5]);
        expect(plan?.durationS).toBe(FLASH_LIFETIME_S.short);
        expect(plan?.flicker).toBe(false);
        expect(plan?.radius).toBe(20);
      }
    });

    it('flashes the aircraft pale yellow for the 3 s lifetime', () => {
      const plan = explosionFlashForType(7);

      expect(plan?.color).toEqual([1, 1, 0.5]);
      expect(plan?.durationS).toBe(FLASH_LIFETIME_S.long);
      expect(plan?.radius).toBe(20);
    });

    it('flashes the car group orange at radius 15 for 4.25 s with the flicker flag', () => {
      for (const type of [4, 5]) {
        const plan = explosionFlashForType(type);
        expect(plan?.color).toEqual([1, 0.7, 0.5]);
        expect(plan?.durationS).toBe(FLASH_LIFETIME_S.car);
        expect(plan?.flicker).toBe(true);
        expect(plan?.radius).toBe(15);
      }
    });

    it('flashes the boat orange for the 3 s lifetime with the flicker flag', () => {
      const plan = explosionFlashForType(6);

      expect(plan?.color).toEqual([1, 0.7, 0.5]);
      expect(plan?.durationS).toBe(FLASH_LIFETIME_S.long);
      expect(plan?.flicker).toBe(true);
      expect(plan?.radius).toBe(15);
    });
  });
});

describe('ExplosionFlashFx', () => {
  const grenade = explosionFlashForType(0)!;
  const boat = explosionFlashForType(6)!;
  /** Advance in ≤ 50 ms steps — the pool clamps the frame step like OneShotFx does (a tab resume must not
   *  integrate seconds at once), so a bulk advance only counts 50 ms. */
  const advance = (fx: ExplosionFlashFx, seconds: number): void => {
    for (let left = seconds; left > 0; left -= 0.05) {
      fx.update(Math.min(left, 0.05));
    }
  };
  const makeFx = (maxActive = 4): { fx: ExplosionFlashFx; parent: Object3D } => {
    const parent = new Object3D();
    const fx = new ExplosionFlashFx({ maxActive, parent, texture: new Texture() });

    return { fx, parent };
  };

  describe('negative cases', () => {
    it('refuses flashes while disabled', () => {
      const { fx, parent } = makeFx();
      fx.setEnabled(false);

      expect(fx.spawn(grenade, [1, 2, 3])).toBe(false);
      expect(fx.activeCount()).toBe(0);
      expect(parent.children).toHaveLength(0);
    });

    it('removes the flash from the scene once its duration has passed', () => {
      const { fx, parent } = makeFx();
      fx.spawn(grenade, [0, 0, 0]);
      advance(fx, FLASH_LIFETIME_S.short / 2);
      expect(fx.activeCount()).toBe(1);

      advance(fx, FLASH_LIFETIME_S.short);

      expect(fx.activeCount()).toBe(0);
      expect(parent.children).toHaveLength(0);
      expect(fx.stats()).toEqual({ active: 0, evicted: 0, spawned: 1 });
    });

    it('ignores a non-finite frame delta', () => {
      const { fx } = makeFx();
      fx.spawn(grenade, [0, 0, 0]);
      fx.update(Number.NaN);

      expect(fx.activeCount()).toBe(1);
    });

    it('clears every live flash on dispose', () => {
      const { fx, parent } = makeFx();
      fx.spawn(grenade, [0, 0, 0]);
      fx.spawn(boat, [1, 1, 1]);
      fx.dispose();

      expect(fx.activeCount()).toBe(0);
      expect(parent.children).toHaveLength(0);
    });
  });

  describe('positive cases', () => {
    it('adds one sprite at the GTA position, colored and sized by the plan', () => {
      const { fx, parent } = makeFx();
      fx.spawn(boat, [10, 20, 30]);
      const sprite = parent.children[0] as Sprite;

      expect(sprite.position).toMatchObject({ x: 10, y: 20, z: 30 });
      expect(sprite.material.color.r).toBe(1);
      expect(sprite.material.color.g).toBeCloseTo(0.7, 12);
      expect(sprite.material.color.b).toBeCloseTo(0.5, 12);
      expect(sprite.scale.x).toBe(30); // world diameter 2 · radius
      expect(sprite.scale.y).toBe(30);
      expect(fx.stats()).toEqual({ active: 1, evicted: 0, spawned: 1 });
    });

    it('evicts the oldest flash when the pool is full', () => {
      const { fx } = makeFx(2);
      fx.spawn(grenade, [0, 0, 0]);
      fx.spawn(boat, [1, 1, 1]);
      fx.spawn(grenade, [2, 2, 2]);

      expect(fx.activeCount()).toBe(2);
      expect(fx.stats()).toEqual({ active: 2, evicted: 1, spawned: 3 });
    });

    it('reuses a retired sprite with the new plan (no per-explosion material churn)', () => {
      const { fx, parent } = makeFx();
      fx.spawn(grenade, [0, 0, 0]);
      const first = parent.children[0];
      advance(fx, FLASH_LIFETIME_S.short);
      fx.spawn(boat, [4, 5, 6]);
      const second = parent.children[0];

      expect(second).toBe(first);
      expect((second as Sprite).material.color.g).toBeCloseTo(0.7, 12);
    });

    it('hides live flashes while disabled and shows them again when re-enabled', () => {
      const { fx, parent } = makeFx();
      fx.spawn(grenade, [0, 0, 0]);
      const sprite = parent.children[0] as Sprite;

      fx.setEnabled(false);
      expect(sprite.visible).toBe(false);

      fx.setEnabled(true);
      expect(sprite.visible).toBe(true);
    });
  });
});
