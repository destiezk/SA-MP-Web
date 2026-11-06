import { Object3D } from 'three';
import { describe, expect, it } from 'vitest';

import type { PhysicsWorld } from '../physics/physics-world';

import { type AircraftInputs, AircraftVisual } from './aircraft-visual';
import { gearPose } from './aircraft-visual-rules';
import { LocalAircraftVisualSystem } from './local-aircraft-visual.system';

/**
 * Audit of the real gta3.img DFFs (frame names read with a Node script, read-only) joined with the flying.cfg
 * GearUpR column of the user's handling.cfg ($ rows; GearUpR >= 1 = a fixed gear, `LandingGear.toggle` refuses it):
 *   gear/misc frames present, GearUpR, and the parent of every wheel_*_dummy that is NOT a direct child of the model.
 */
const AUDIT: Record<string, { frames: string[]; gearUpR: number; wheelParents: string[] }> = {
  androm: {
    frames: ['gear_l', 'gear_r', 'misc_a', 'misc_b'],
    gearUpR: 0.5,
    wheelParents: ['gear_l', 'gear_r', 'misc_a'],
  },
  at400: { frames: ['gear_l', 'gear_r', 'misc_a'], gearUpR: 0.5, wheelParents: ['gear_l', 'gear_r', 'misc_a'] },
  beagle: { frames: ['gear_l'], gearUpR: 1, wheelParents: [] },
  cropdust: { frames: [], gearUpR: 1, wheelParents: [] },
  dodo: { frames: [], gearUpR: 1, wheelParents: [] },
  hydra: {
    frames: ['gear_l', 'gear_r', 'misc_a', 'misc_b'],
    gearUpR: 0.1,
    wheelParents: ['gear_l', 'gear_r', 'misc_a', 'misc_b'],
  },
  nevada: { frames: ['gear_l', 'gear_r'], gearUpR: 0.3, wheelParents: ['gear_l', 'gear_r'] },
  rustler: { frames: ['gear_l', 'gear_r'], gearUpR: 0.2, wheelParents: ['gear_l', 'gear_r'] },
  shamal: { frames: ['gear_l', 'gear_r', 'misc_a'], gearUpR: 0.3, wheelParents: ['gear_l', 'gear_r', 'misc_a'] },
  stunt: { frames: ['misc_a', 'misc_b'], gearUpR: 1, wheelParents: [] },
  vortex: { frames: ['gear_l', 'misc_a', 'misc_b'], gearUpR: 1, wheelParents: [] },
};

describe('gear audit against the real plane DFFs', () => {
  describe('negative cases', () => {
    it('folds nothing for a fixed-gear plane even though its DFF carries gear_l / misc frames', () => {
      for (const model of ['beagle', 'cropdust', 'dodo', 'stunt', 'vortex']) {
        expect(AUDIT[model].gearUpR).toBeGreaterThanOrEqual(1);
        expect(gearPose(model, 1)).toEqual([]);
      }
    });
  });

  describe('positive cases', () => {
    it('folds every retractable model (GearUpR < 1) and only those', () => {
      for (const [model, row] of Object.entries(AUDIT)) {
        expect(gearPose(model, 1).length > 0, model).toBe(row.gearUpR < 1);
      }
    });

    it('folds a frame the model really has, and every wheel carrier of the model', () => {
      for (const [model, row] of Object.entries(AUDIT)) {
        const folded = gearPose(model, 1).map((entry) => entry.node);
        for (const node of folded) expect(row.frames, `${model} ${node}`).toContain(node);
        for (const parent of row.wheelParents) {
          // hydra misc_b carries the nose wheel and is folded; every other carrier is in the table too.
          expect(folded, `${model} wheel parent ${parent}`).toContain(parent);
        }
      }
    });
  });
});

const rig = (names: readonly string[]): { nodes: Map<string, Object3D>; root: Object3D } => {
  const root = new Object3D();
  const nodes = new Map<string, Object3D>();
  for (const name of names) {
    const node = new Object3D();
    node.name = name;
    root.add(node);
    nodes.set(name, node);
  }

  return { nodes, root };
};

const BASE: AircraftInputs = { driven: true, gearRetracted: false, hydraWire: 0, throttle: 0 };

describe('exact local gear angle', () => {
  describe('negative cases', () => {
    it('uses the wire ramp when no angle is given, and ignores a non-finite angle', () => {
      const { root } = rig(['gear_l', 'gear_r']);
      const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
      visual.update(0.1, { ...BASE, gearRetracted: true });
      expect(visual.snapshot().retraction).toBeCloseTo(0.1, 5);
      visual.update(0.1, { ...BASE, gearAngle: Number.NaN, gearRetracted: true });
      expect(visual.snapshot().retraction).toBeCloseTo(0.2, 5);
    });
  });

  describe('positive cases', () => {
    it('follows |angle| directly: a LOWERING gear (negative angle) is not driven back up', () => {
      const { root } = rig(['gear_l', 'gear_r']);
      const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
      visual.update(0.02, { ...BASE, gearAngle: -0.8, gearRetracted: true });
      expect(visual.snapshot().retraction).toBeCloseTo(0.8, 6);
      visual.update(0.02, { ...BASE, gearAngle: -0.78, gearRetracted: true });
      expect(visual.snapshot().retraction).toBeCloseTo(0.78, 6);
      visual.update(0.02, { ...BASE, gearAngle: 0, gearRetracted: false });
      expect(visual.snapshot().retraction).toBe(0);
    });

    it('clamps at fully folded', () => {
      const { root } = rig(['gear_l', 'gear_r']);
      const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
      visual.update(0.02, { ...BASE, gearAngle: 1.7, gearRetracted: true });
      expect(visual.snapshot().retraction).toBe(1);
    });
  });
});

const physicsWith = (dynamics: unknown): PhysicsWorld =>
  ({ vehicleDynamicsOf: (): unknown => dynamics }) as unknown as PhysicsWorld;

describe('LocalAircraftVisualSystem gear and health', () => {
  describe('negative cases', () => {
    it('reports no damage snapshot for an unregistered body or a never-damaged plane', () => {
      const { root } = rig(['gear_l', 'gear_r']);
      const system = new LocalAircraftVisualSystem(
        physicsWith({ gearAngle: 0, kind: 'plane', nozzleWord: 0, pilot: true }),
      );
      system.add(1, AircraftVisual.create(root, 'rustler') as AircraftVisual);
      system.update(0.1);
      expect(system.damageSnapshotOf(1)).toBeNull();
      expect(system.damageSnapshotOf(2)).toBeNull();
    });

    it('forgets the health of a removed body', () => {
      const { root } = rig(['static_prop']);
      const system = new LocalAircraftVisualSystem(
        physicsWith({ gearAngle: 0, kind: 'plane', nozzleWord: 0, pilot: true }),
      );
      system.add(1, AircraftVisual.create(root, 'rustler') as AircraftVisual);
      system.setHealth(1, 100);
      system.remove(1);
      system.add(1, AircraftVisual.create(root, 'rustler') as AircraftVisual);
      system.update(0.1);
      expect(system.damageSnapshotOf(1)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it("folds the gear by the twin's own angle while it lowers", () => {
      const { root } = rig(['gear_l', 'gear_r']);
      const dynamics = { gearAngle: -0.6, kind: 'plane', nozzleWord: 0, pilot: true };
      const system = new LocalAircraftVisualSystem(physicsWith(dynamics));
      const visual = AircraftVisual.create(root, 'rustler') as AircraftVisual;
      system.add(1, visual);
      system.update(0.02);
      expect(visual.snapshot().retraction).toBeCloseTo(0.6, 6);
    });

    it('smokes a plane whose twin health dropped below 250', () => {
      const { root } = rig(['static_prop']);
      new Object3D().add(root);
      const system = new LocalAircraftVisualSystem(
        physicsWith({ gearAngle: 0, kind: 'plane', nozzleWord: 0, pilot: true }),
      );
      system.add(1, AircraftVisual.create(root, 'rustler') as AircraftVisual);
      system.setHealth(1, 120);
      for (let i = 0; i < 25; i += 1) system.update(0.02);
      expect(system.damageSnapshotOf(1)?.stage).toBe('smoke');
    });

    it('smokes a damaged helicopter by the same native rule', () => {
      const { root } = rig(['static_rotor']);
      new Object3D().add(root);
      const system = new LocalAircraftVisualSystem(physicsWith({ kind: 'heli', pilot: true, rotorSpeed: 0.2 }));
      system.add(1, AircraftVisual.create(root, 'maverick') as AircraftVisual);
      system.setHealth(1, 10);
      for (let i = 0; i < 25; i += 1) system.update(0.02);
      expect(system.damageSnapshotOf(1)?.stage).toBe('smoke');
    });
  });
});
