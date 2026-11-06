import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import {
  isRailVehicleModel,
  TRAIN_FOLLOW_MARGIN,
  trainExitCameraAzimuth,
  trainFollowClearance,
} from './train-camera';

/** Real freight.dff COL (gta3.img, read-only parse; dff sha256 0892099c69d650cb49ce7b942f5149e2da7512dda01c2ac51da57c3a6f071a09). */
const FREIGHT_BOUNDS = {
  max: [1.6663343906402588, 9.18504810333252, 2.350126266479492] as const,
  min: [-1.652536153793335, -9.214951515197754, -2.5995426177978516] as const,
};
const TRAM_BOUNDS = {
  max: [1.5000014305114746, 4.517240524291992, 1.9563045501708984] as const,
  min: [-1.5128631591796875, -4.441486358642578, -2.4973087310791016] as const,
};

describe('train follow-camera clearance', () => {
  describe('negative cases', () => {
    it('refuses unusable bounds instead of inventing a clearance', () => {
      expect(trainFollowClearance({ max: [1, Number.NaN, 1], min: [-1, -1, -1] })).toBe(0);
      expect(trainFollowClearance({ max: [1, 0, 1], min: [-1, 0, -1] })).toBe(0);
      expect(trainFollowClearance({ max: [1, Number.POSITIVE_INFINITY, 1], min: [-1, -1, -1] })).toBe(0);
    });

    it('is not a rail model for cars, planes, or an unrelated id', () => {
      for (const id of [400, 411, 520, 592, 0, -1, 536, 539, 571, 589, 591]) expect(isRailVehicleModel(id)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('keeps the camera past the far end of the real 18.4 m freight hull, plus a margin', () => {
      const clearance = trainFollowClearance(FREIGHT_BOUNDS);
      expect(clearance).toBeCloseTo(9.2149515 + TRAIN_FOLLOW_MARGIN, 4);
      expect(clearance).toBeGreaterThan(7); // the 7 m orbit configured in canvas-host puts the camera inside the hull
    });

    it('does not enlarge the orbit for the 8.9 m tram beyond what 7 m already clears', () => {
      expect(trainFollowClearance(TRAM_BOUNDS)).toBeLessThan(7);
    });

    it('recognises the six rail models', () => {
      for (const id of [537, 538, 449, 569, 570, 590]) expect(isRailVehicleModel(id)).toBe(true);
    });
  });
});

describe('train exit camera azimuth', () => {
  describe('negative cases', () => {
    it('keeps the existing behind-the-player aim for every other vehicle kind', () => {
      for (const kind of ['car', 'bike', 'bicycle', 'quad', 'boat', 'heli', 'plane'] as const) {
        expect(trainExitCameraAzimuth({ heading: 1.25, kind, outward: -0.3 })).toBe(-0.3);
      }
    });
  });

  describe('positive cases', () => {
    it('aims along the hull for a train, never at it', () => {
      expect(trainExitCameraAzimuth({ heading: 1.25, kind: 'train', outward: -0.3 })).toBe(1.25);
    });
  });
});

/** The fault: the exited player stands 0.35 m off the hull, the camera is aimed back over it. */
describe('camera sweep against a train hull after the driver steps out (real Rapier)', () => {
  // freight.dff COL: r=1.5 spheres down the axis (x = 0); spaced 2.5 m here so no gap lets the sweep through.
  const SPHERES = [-7.5, -5, -2.5, 0, 2.5, 5, 7.5].flatMap((y) => [
    { center: [0, y, 0.85] as [number, number, number], radius: 1.5 },
    { center: [0, y, -0.83] as [number, number, number], radius: 1.5 },
  ]);
  const DOORWAY = 1.666 + 0.35; // hx + DOORWAY_CLEAR in enter-vehicle.system.ts
  const POLAR = 1.15;
  const DISTANCE = 7;
  const PIVOT_Z = 1.2;

  async function sweep(towardHull: boolean): Promise<number> {
    const physics = new PhysicsWorld(await initRapier());
    try {
      physics.createStaticColliders([
        {
          name: 'hull',
          shape: { boxes: [], indices: new Uint32Array(), spheres: SPHERES, vertices: new Float32Array() },
          transforms: [new Matrix4()],
        },
      ]);
      physics.step(1 / 60);
      const sin = Math.sin(POLAR);
      const direction: [number, number, number] = towardHull
        ? [-sin, 0, Math.cos(POLAR)] // behind the player = back over the hull (the old aimCamera(outward))
        : [0, -sin, Math.cos(POLAR)]; // behind along the hull axis (aimCamera(heading))
      const hit = physics.sweepCamera([DOORWAY, 0, PIVOT_Z], direction, DISTANCE, 0.17);

      return hit === null ? DISTANCE : Math.max(0, hit - 0.03);
    } finally {
      physics.dispose();
    }
  }

  describe('negative cases', () => {
    it('collapses the camera onto the player when aimed back over the hull (the invisible-ped exit frame)', async () => {
      expect(await sweep(true)).toBeLessThan(1);
    });
  });

  describe('positive cases', () => {
    it('keeps the full 7 m when aimed along the hull (the new train exit aim)', async () => {
      expect(await sweep(false)).toBe(DISTANCE);
    });
  });
});
