import { type Object3D, Sprite, Texture } from 'three';
import { Object3D as Root } from 'three';
import { describe, expect, it } from 'vitest';

import { GunfireFx } from './gunfire-fx';
import { type GunfireShot, MUZZLE_FLASH_DURATION_S, SHELL_LIFE_S } from './gunfire-plan';

const shot = (overrides: Partial<GunfireShot> = {}): GunfireShot => ({
  cameraPosition: [0, 0, 0],
  direction: [0, 1, 0],
  muzzle: [0, 3, 1],
  origin: null,
  shooterKey: 1,
  weaponId: 24,
  ...overrides,
});

const make = (): { fx: GunfireFx; root: Object3D } => {
  const root = new Root();
  const fx = new GunfireFx({
    parent: root,
    random: () => 0.5,
    textures: { casing: new Texture(), flash: new Texture(), light: new Texture() },
  });

  return { fx, root };
};

const advance = (fx: GunfireFx, seconds: number): void => {
  for (let left = seconds; left > 0; left -= 0.016) fx.update(0.016);
};

const named = (root: Object3D, name: string): Sprite[] =>
  root.children.filter((child): child is Sprite => child instanceof Sprite && child.name === name);

describe('GunfireFx', () => {
  describe('negative cases', () => {
    it('adds nothing for a melee weapon', () => {
      const { fx, root } = make();

      expect(fx.fire(shot({ weaponId: 4 }), 0).position).toBeNull();
      expect(root.children).toHaveLength(0);
      expect(fx.stats().shots).toEqual({ drawn: 0, refused: 1 });
    });

    it('adds nothing while disabled', () => {
      const { fx, root } = make();
      fx.setEnabled(false);
      fx.fire(shot(), 0);

      expect(root.children).toHaveLength(0);
    });

    it('removes flash and light after their lives and the brass after its 1 s life', () => {
      const { fx, root } = make();
      fx.fire(shot(), 0);
      advance(fx, MUZZLE_FLASH_DURATION_S + 0.1);

      expect(named(root, 'MuzzleFlash')).toHaveLength(0);
      expect(named(root, 'ExplosionFlash')).toHaveLength(0);
      expect(named(root, 'ShellCasing')).toHaveLength(1);

      advance(fx, SHELL_LIFE_S + 0.1);

      expect(root.children).toHaveLength(0);
    });

    it('bounds the pools under a heavy burst', () => {
      const { fx, root } = make();
      for (let i = 0; i < 200; i += 1) fx.fire(shot({ shooterKey: i }), 0);

      expect(named(root, 'MuzzleFlash').length).toBeLessThanOrEqual(8);
      expect(named(root, 'ShellCasing').length).toBeLessThanOrEqual(24);
      expect(named(root, 'ExplosionFlash').length).toBeLessThanOrEqual(6);
    });

    it('ignores a non-finite frame delta', () => {
      const { fx } = make();
      fx.fire(shot(), 0);
      fx.update(Number.NaN);

      expect(fx.stats().flashes.active).toBe(1);
    });

    it('clears everything on dispose', () => {
      const { fx, root } = make();
      fx.fire(shot(), 0);
      fx.dispose();

      expect(root.children).toHaveLength(0);
    });
  });

  describe('positive cases', () => {
    it('adds a flash, a light and a brass for one pistol shot at the muzzle', () => {
      const { fx, root } = make();
      const plan = fx.fire(shot(), 0);

      expect(plan.smoke).toBe(true);
      expect(named(root, 'MuzzleFlash')).toHaveLength(1);
      expect(named(root, 'MuzzleFlash')[0].position).toMatchObject({ x: 0, y: 3, z: 1 });
      expect(named(root, 'ExplosionFlash')).toHaveLength(1);
      expect(named(root, 'ExplosionFlash')[0].scale.x).toBe(6); // radius 3 -> diameter 6
      expect(named(root, 'ShellCasing')).toHaveLength(1);
      expect(fx.stats().casings.spawned).toBe(1);
    });

    it('lets the brass fall to the floor and stay below the muzzle', () => {
      const { fx, root } = make();
      fx.fire(shot({ groundZ: 0 }), 0);
      advance(fx, 0.6);
      const brass = named(root, 'ShellCasing')[0];

      expect(brass.position.z).toBeLessThan(1);
      expect(brass.position.z).toBeGreaterThanOrEqual(0);
    });

    it('draws a remote shot from the fallback origin when there is no model muzzle', () => {
      const { fx, root } = make();
      fx.fire(shot({ muzzle: null, origin: [1, 2, 3] }), 0);

      expect(named(root, 'MuzzleFlash')[0].position).toMatchObject({ x: 1, y: 2, z: 3 });
    });
  });
});
