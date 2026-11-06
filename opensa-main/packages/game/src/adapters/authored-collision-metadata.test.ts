import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { ColliderSurfaces } from '../physics/collider-surfaces';

import { parseColLibrary } from '../../../renderware/src/parsers/binary/col';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { toModelColliders } from './gta-sa-world.adapter';

/** Real COL2 bytes: distinct primitive materials/pieces and two ordered triangle surfaces. */
function binaryCol(): ArrayBuffer {
  const body = new Uint8Array(196),
    view = new DataView(body.buffer);
  body.set(new TextEncoder().encode('metadata_fixture'));
  view.setUint16(22, 123, true);
  const vec = (offset: number, point: number[]): void =>
    point.forEach((value, axis) => view.setFloat32(offset + axis * 4, value, true));
  vec(24, [-5, -2, -1]);
  vec(36, [10, 2, 1]);
  vec(48, [0, 0, 0]);
  view.setFloat32(60, 10, true);
  view.setUint16(64, 1, true);
  view.setUint16(66, 1, true);
  view.setUint32(68, 2, true);
  view.setUint32(76, 100, true);
  view.setUint32(80, 120, true);
  view.setUint32(88, 148, true);
  view.setUint32(92, 184, true);
  vec(96, [-4, 0, 0]);
  view.setFloat32(108, 0.5, true);
  body.set([12, 4, 0, 0], 112);
  vec(116, [-0.5, -0.5, -0.5]);
  vec(128, [0.5, 0.5, 0.5]);
  body.set([13, 5, 0, 0], 140);
  const vertices = [3, -1, 0, 5, -1, 0, 4, 1, 0, 7, -1, 0, 9, -1, 0, 8, 1, 0];
  vertices.forEach((value, index) => view.setInt16(144 + index * 2, value * 128, true));
  for (let face = 0; face < 2; face++) {
    for (let vertex = 0; vertex < 3; vertex++) view.setUint16(180 + face * 8 + vertex * 2, face * 3 + vertex, true);
    body[186 + face * 8] = 50 + face;
    body[187 + face * 8] = 7 + face;
  }
  const out = new Uint8Array(8 + body.length),
    header = new DataView(out.buffer);
  out.set(new TextEncoder().encode('COL2'));
  header.setUint32(4, body.length, true);
  out.set(body, 8);

  return out.buffer;
}
function registry(physics: PhysicsWorld): ColliderSurfaces {
  return (physics as unknown as { colliderSurfaces: ColliderSurfaces }).colliderSurfaces;
}
async function scene(): Promise<PhysicsWorld> {
  return new PhysicsWorld(await initRapier());
}
function shape(): ColliderShape {
  const parsed = parseColLibrary(binaryCol());
  expect(parsed).toHaveLength(1);

  return toModelColliders({ col: parsed[0], name: parsed[0].name, transforms: [] }).shape;
}

describe('actual COL loader to actual Rapier ray metadata', () => {
  describe('negative cases', () => {
    it('keeps synthetic primitive and convex vehicle fallback hits unknown', async () => {
      const physics = await scene();
      try {
        physics.createStaticBox([0, 0, 0], [1, 1, 1]);
        physics.step(1 / 60);
        expect(physics.raycast([0, 0, 3], [0, 0, -1], 6)?.authored).toBeNull();
        const tetra: ColliderShape = {
          boxes: [],
          indices: new Uint32Array([0, 1, 2, 0, 1, 3]),
          spheres: [],
          triangleSurfaces: [
            { material: 25, piece: null },
            { material: 26, piece: null },
          ],
          vertices: new Float32Array([4, -1, -1, 6, -1, -1, 5, 1, -1, 5, 0, 1]),
        };
        const vehicle = physics.createKinematicVehicleCollider(tetra, [0, 0, 0], [0, 0, 0, 1]);
        expect(vehicle).not.toBeNull();
        physics.setBodyEnabled(vehicle!, true);
        physics.step(1 / 60);
        const hit = physics.raycast([5, 0, 3], [0, 0, -1], 6);
        expect(hit?.body).toBe(vehicle);
        expect(hit?.authored).toBeNull();
      } finally {
        physics.dispose();
      }
    });
    it('does not retain materials across collider retirement, reused arena slots, untagged recreation or disposal', async () => {
      const physics = await scene();
      const metadata = registry(physics);
      try {
        for (let iteration = 0; iteration < 30; iteration++) {
          const body = physics.createKinematicObjectCollider(shape(), [0, 0, 0], [0, 0, 0, 1]);
          expect(body).not.toBeNull();
          physics.step(1 / 60);
          expect(metadata.size).toBe(3);
          expect(physics.raycast([-4, 0, 3], [0, 0, -1], 6)?.authored?.surface?.material).toBe(12);
          physics.removeBodies([body!]);
          expect(metadata.size).toBe(0);
          const unknown = physics.createStaticBox([-4, 0, 0], [0.5, 0.5, 0.5]);
          physics.step(1 / 60);
          expect(physics.raycast([-4, 0, 3], [0, 0, -1], 6)?.authored).toBeNull();
          physics.removeBodies([unknown]);
          expect(metadata.size).toBe(0);
        }
      } finally {
        physics.dispose();
      }
      expect(metadata.size).toBe(0);
    });
  });
  describe('positive cases', () => {
    it('preserves exact parsed primitive piece/material bytes and input face order for front and back rays', async () => {
      const physics = await scene();
      try {
        const loaded = shape();
        expect(loaded.boxes[0].surface).toEqual({ material: 13, piece: 5 });
        expect(loaded.spheres[0].surface).toEqual({ material: 12, piece: 4 });
        const handles = physics.createStaticColliders([
          { name: 'fixture', shape: loaded, transforms: [new Matrix4().makeTranslation(10, 20, 3)] },
        ]);
        physics.step(1 / 60);
        for (const [x, kind, index, material, piece] of [
          [6, 'sphere', 0, 12, 4],
          [10, 'box', 0, 13, 5],
          [14, 'triangle', 0, 50, null],
          [18, 'triangle', 1, 51, null],
        ] as const) {
          for (const side of kind === 'triangle' ? [-1, 1] : [1]) {
            const hit = physics.raycast([x, 20, 3 + side * 3], [0, 0, -side], 8);
            expect(hit?.body).toBe(handles[0]);
            expect(hit?.authored).toEqual({ index, kind, surface: { material, piece } });
          }
        }
      } finally {
        physics.dispose();
      }
    });
    it('keeps authored input face identity when a degenerate face precedes the actual hit', async () => {
      const physics = await scene();
      try {
        const mesh: ColliderShape = {
          boxes: [],
          indices: new Uint32Array([0, 0, 0, 1, 2, 3]),
          spheres: [],
          triangleSurfaces: [
            { material: 9, piece: null },
            { material: 10, piece: null },
          ],
          vertices: new Float32Array([0, 0, 0, 3, -1, 0, 5, -1, 0, 4, 1, 0]),
        };
        const body = physics.createKinematicObjectCollider(mesh, [0, 0, 0], [0, 0, 0, 1]);
        expect(body).not.toBeNull();
        physics.step(1 / 60);
        for (const side of [-1, 1])
          expect(physics.raycast([4, 0, side * 3], [0, 0, -side], 6)?.authored).toEqual({
            index: 1,
            kind: 'triangle',
            surface: { material: 10, piece: null },
          });
      } finally {
        physics.dispose();
      }
    });
    it('keeps compound identity through a real moving/rotated kinematic object and snapshots caller-owned surface bytes', async () => {
      const physics = await scene();
      try {
        const loaded = shape(),
          body = physics.createKinematicObjectCollider(loaded, [0, 0, 0], [0, 0, 0, 1]);
        expect(body).not.toBeNull();
        loaded.spheres[0].surface!.material = 99;
        physics.setObjectColliderPose(body!, [20, 10, 4], [0, 0, Math.SQRT1_2, Math.SQRT1_2], true);
        physics.step(1 / 60);
        const hit = physics.raycast([20, 6, 7], [0, 0, -1], 6);
        expect(hit?.body).toBe(body);
        expect(hit?.authored).toEqual({ index: 0, kind: 'sphere', surface: { material: 12, piece: 4 } });
        hit!.authored!.surface!.piece = 88;
        expect(physics.raycast([20, 6, 7], [0, 0, -1], 6)?.authored?.surface?.piece).toBe(4);
        expect(physics.raycast([-4, 0, 3], [0, 0, -1], 6)).toBeNull();
      } finally {
        physics.dispose();
      }
    });
    it('retains original primitive indices through specialized vehicle filtering and disabled/re-enabled query ownership', async () => {
      const physics = await scene();
      try {
        const loaded = shape();
        loaded.spheres.unshift({ center: [-8, 0, 0], radius: 0, surface: { material: 2, piece: 3 } });
        loaded.boxes.unshift({ max: [1, 1, 1], min: [2, 2, 2], surface: { material: 7, piece: 9 } });
        const body = physics.createKinematicVehicleCollider(loaded, [0, 0, 0], [0, 0, 0, 1]);
        expect(body).not.toBeNull();
        physics.step(1 / 60);
        expect(physics.raycast([-4, 0, 3], [0, 0, -1], 6)).toBeNull();
        physics.setBodyEnabled(body!, true);
        physics.step(1 / 60);
        expect(physics.raycast([-4, 0, 3], [0, 0, -1], 6)?.authored).toEqual({
          index: 1,
          kind: 'sphere',
          surface: { material: 12, piece: 4 },
        });
        expect(physics.raycast([0, 0, 3], [0, 0, -1], 6)?.authored).toEqual({
          index: 1,
          kind: 'box',
          surface: { material: 13, piece: 5 },
        });
        // Ordinary chassis policy omits COL triangles; metadata must not create a new hit.
        expect(physics.raycast([4, 0, 3], [0, 0, -1], 6)).toBeNull();
        physics.setBodyEnabled(body!, false);
        physics.step(1 / 60);
        expect(physics.raycast([-4, 0, 3], [0, 0, -1], 6)).toBeNull();
      } finally {
        physics.dispose();
      }
    });
  });
});
