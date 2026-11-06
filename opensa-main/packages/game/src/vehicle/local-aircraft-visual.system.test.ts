import { Object3D, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import type { PhysicsWorld } from '../physics/physics-world';

import { AircraftVisual } from './aircraft-visual';
import { LocalAircraftVisualSystem } from './local-aircraft-visual.system';

function rig(): { node: Object3D; root: Object3D } {
  const root = new Object3D();
  const node = new Object3D();
  node.name = 'static_rotor';
  root.add(node);

  return { node, root };
}

function physicsWith(dynamics: unknown): PhysicsWorld {
  return { vehicleDynamicsOf: (): unknown => dynamics } as unknown as PhysicsWorld;
}

describe('LocalAircraftVisualSystem', () => {
  describe('negative cases', () => {
    it('does not spin the rotor for a body without helicopter dynamics', () => {
      const { node, root } = rig();
      const system = new LocalAircraftVisualSystem(physicsWith(null));
      system.add(1, AircraftVisual.create(root, 'maverick') as AircraftVisual);
      system.update(0.5);
      expect(node.quaternion.angleTo(new Quaternion())).toBe(0);
    });

    it('stops driving a removed visual', () => {
      const { node, root } = rig();
      const system = new LocalAircraftVisualSystem(physicsWith({ kind: 'heli', pilot: true, rotorSpeed: 0.22 }));
      system.add(1, AircraftVisual.create(root, 'maverick') as AircraftVisual);
      system.remove(1);
      system.update(0.5);
      expect(node.quaternion.angleTo(new Quaternion())).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('turns the rotor at the pilot physics rotor speed (not at its own spin-up)', () => {
      const { node, root } = rig();
      const visual = AircraftVisual.create(root, 'cargobob') as AircraftVisual;
      const system = new LocalAircraftVisualSystem(physicsWith({ kind: 'heli', pilot: true, rotorSpeed: 0.2 }));
      system.add(1, visual);
      system.update(1 / 50);
      expect(visual.snapshot().rotorSpeed).toBe(0.2);
      expect(node.quaternion.angleTo(new Quaternion())).toBeCloseTo(0.2, 5);
    });
  });
});
