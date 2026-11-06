import type { Mesh } from 'three';

import { Group, type MeshBasicMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { RemoteEffects, type TracerShot } from './remote-effects';

/** The pool's exact size — the bound the tests hold the FX to. */
const POOL_SIZE = 24;

/** The currently flying (visible) tracer meshes — the free list is LIFO, so never index blindly. */
function flying(root: Group): Mesh[] {
  return meshes(root).filter((mesh) => mesh.visible);
}

function materialOf(mesh: Mesh): MeshBasicMaterial {
  return mesh.material as MeshBasicMaterial;
}

/** The pooled meshes (inside the FX's own `RemoteTracers` group under `root`). */
function meshes(root: Group): Mesh[] {
  const group = root.getObjectByName('RemoteTracers') as Group | null;

  expect(group).toBeDefined();

  return group!.children as Mesh[];
}

function shot(fromX: number, toX: number, weaponId = 24): TracerShot {
  return { from: { x: fromX, y: 0, z: 1 }, to: { x: toX, y: 0, z: 1 }, weaponId };
}

describe('RemoteEffects', () => {
  describe('negative cases', () => {
    it('skips a degenerate zero-length shot', () => {
      const root = new Group();
      const effects = new RemoteEffects(root);

      effects.tracer({ from: { x: 5, y: 5, z: 5 }, to: { x: 5, y: 5, z: 5 }, weaponId: 24 }, 1000);
      effects.update(1000);

      expect(effects.activeCount()).toBe(0);
      expect(flying(root)).toHaveLength(0);
      effects.dispose();
    });

    it('bounds the pool under a burst heavier than the pool (no allocation per shot)', () => {
      const root = new Group();
      const effects = new RemoteEffects(root);

      for (let i = 0; i < POOL_SIZE * 2 + 5; i++) {
        effects.tracer(shot(0, i + 1), 1000); // all in the same tick, like a lag burst
      }
      effects.update(1000);

      expect(effects.activeCount()).toBe(POOL_SIZE);
      expect(meshes(root).length).toBe(POOL_SIZE); // never grew
      // The newest shot is on screen at its own midpoint (the oldest was recycled for it).
      const newest = Math.max(...flying(root).map((mesh) => mesh.position.x));
      expect(newest).toBeCloseTo((POOL_SIZE * 2 + 5) / 2, 0);
      effects.dispose();
    });
  });

  describe('positive cases', () => {
    it('draws a streak between origin and hit point (GTA Z-up, as-is)', () => {
      const root = new Group();
      const effects = new RemoteEffects(root);

      effects.tracer(shot(0, 10), 1000);

      expect(flying(root)).toHaveLength(1);
      const mesh = flying(root)[0];
      expect(mesh.position.x).toBeCloseTo(5); // midpoint
      expect(mesh.position.z).toBeCloseTo(1);
      expect(mesh.scale.z).toBeCloseTo(10); // the shot's own length
      // The unit box's +Z long axis is rotated onto the shot direction.
      const dir = new Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
      expect(dir.x).toBeCloseTo(1);
      expect(dir.y).toBeCloseTo(0);
      effects.dispose();
    });

    it('orients along an arbitrary diagonal direction', () => {
      const root = new Group();
      const effects = new RemoteEffects(root);

      effects.tracer({ from: { x: 0, y: 0, z: 1 }, to: { x: 3, y: 4, z: 13 }, weaponId: 29 }, 1000);

      const mesh = flying(root)[0];
      const length = Math.hypot(3, 4, 12);
      expect(mesh.scale.z).toBeCloseTo(length);
      expect(mesh.position.y).toBeCloseTo(2);
      expect(mesh.position.z).toBeCloseTo(7);
      const dir = new Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
      expect(dir.x).toBeCloseTo(3 / length);
      expect(dir.y).toBeCloseTo(4 / length);
      expect(dir.z).toBeCloseTo(12 / length);
      effects.dispose();
    });

    it('tints by weapon id with a neutral fallback', () => {
      const root = new Group();
      const effects = new RemoteEffects(root);

      effects.tracer(shot(0, 10, 24), 1000);
      effects.tracer(shot(0, 10, 29), 1000);
      effects.tracer(shot(0, 10, 99), 1000);

      const numeric = (a: number, b: number): number => a - b;
      const hexes = flying(root)
        .map((mesh) => materialOf(mesh).color.getHex())
        .sort(numeric);
      expect(hexes).toEqual([0xffc070, 0xffe666, 0xfff4e0].sort(numeric)); // Deagle, MP5, unknown→neutral
      effects.dispose();
    });

    it('fades out over the lifetime and recycles the slot', () => {
      const root = new Group();
      const effects = new RemoteEffects(root);

      effects.tracer(shot(0, 10), 1000);
      const mesh = flying(root)[0];
      const peak = materialOf(mesh).opacity;
      expect(peak).toBeGreaterThan(0.8);

      effects.update(1080); // half the 160 ms lifetime
      expect(materialOf(mesh).opacity).toBeCloseTo(peak / 2, 1);

      effects.update(1161); // past the lifetime: hidden and back in the free list
      expect(mesh.visible).toBe(false);
      expect(effects.activeCount()).toBe(0);

      effects.tracer(shot(20, 30), 1200); // recycles the same pooled slot
      expect(effects.activeCount()).toBe(1);
      expect(meshes(root).length).toBe(POOL_SIZE);
      expect(mesh.visible).toBe(true);
      expect(mesh.position.x).toBeCloseTo(25);
      effects.dispose();
    });

    it('dispose removes the tracer root from the scene graph', () => {
      const root = new Group();
      const effects = new RemoteEffects(root);
      effects.tracer(shot(0, 10), 1000);

      effects.dispose();

      expect(root.children.length).toBe(0);
    });
  });
});
