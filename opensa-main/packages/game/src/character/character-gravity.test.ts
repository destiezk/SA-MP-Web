import { addComponent, addEntity } from 'bitecs';
import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';

import type { InputState } from '../input';
import type { Config } from '../interfaces/config.interface';

import { PlayerControlled, RigidBody, Transform, Velocity } from '../ecs/components';
import { createEcsWorld } from '../ecs/world';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { CharacterControllerSystem } from './character-controller.system';

const STEP = 1 / 60;
async function fixture(
  gravity?: () => number,
  floor = false,
): Promise<{
  body: number;
  collider: number;
  config: Config;
  eid: number;
  held: Set<string>;
  physics: PhysicsWorld;
  position: () => [number, number, number];
  step: (count?: number, dt?: number) => void;
  system: CharacterControllerSystem;
}> {
  const physics = new PhysicsWorld(await initRapier());
  if (floor) physics.createStaticBox([0, 0, -0.5], [20, 20, 0.5]);
  const controller = physics.createCharacterController();
  const { body, collider } = physics.createKinematicCapsule([0, 0, floor ? 0.92 : 30], 0.3, 0.6);
  const world = createEcsWorld(),
    eid = addEntity(world);
  for (const component of [PlayerControlled, RigidBody, Transform, Velocity]) addComponent(world, eid, component);
  RigidBody.handle[eid] = body;
  RigidBody.collider[eid] = collider;
  Velocity.x[eid] = 0;
  Velocity.y[eid] = 0;
  Velocity.z[eid] = 0;
  Velocity.grounded[eid] = floor ? 1 : 0;
  const held = new Set<string>();
  const input: InputState = {
    consumeLook: () => ({ x: 0, y: 0 }),
    consumeZoom: () => 0,
    isActive: (action) => held.has(action),
    move: () => ({ x: 0, y: 0 }),
  };
  const config = {
    gameState: 'play',
    movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 6, runSpeed: 10, walkSpeed: 3 },
  } as Config;
  const system = new CharacterControllerSystem(world, physics, input, config, controller, new PerspectiveCamera());
  if (gravity) system.configureGravity(gravity);
  physics.step(STEP);
  const step = (count = 1, dt = STEP): void => {
    for (let i = 0; i < count; i++) {
      system.fixedUpdate(dt);
      physics.step(dt);
    }
  };
  const position = (): [number, number, number] => physics.readBody(body).position;

  return { body, collider, config, eid, held, physics, position, step, system };
}

describe('configured character Z acceleration through actual Rapier movement', () => {
  describe('negative cases', () => {
    it('rejects nonfinite or unrepresentable providers without poisoning the actual capsule', async () => {
      for (const invalid of [NaN, Infinity, -Infinity, 1e308]) {
        const f = await fixture(() => invalid);
        try {
          f.step(30);
          expect(Velocity.z[f.eid]).toBeCloseTo(-4.905, 5);
          expect(f.position().every(Number.isFinite)).toBe(true);
        } finally {
          f.physics.dispose();
        }
      }
    });
    it('does not sample or advance gravity during script freeze, seat disable, pause or pending placement', async () => {
      for (const gate of ['script', 'seat', 'pause', 'placement']) {
        let reads = 0;
        const f = await fixture(() => {
          reads++;

          return 9.81;
        });
        try {
          if (gate === 'script') f.system.configureControlPermission(() => false);
          if (gate === 'seat') f.system.setEnabled(false);
          if (gate === 'pause') f.config.gameState = 'pause';
          if (gate === 'placement') f.system.setPlacementPending(true);
          const before = f.position();
          f.step(30);
          expect(reads).toBe(0);
          expect(f.position()).toEqual(before);
        } finally {
          f.physics.dispose();
        }
      }
    });
    it('does not let player-specific gravity mutate the actual dynamic-world gravity', async () => {
      const f = await fixture(() => 0);
      try {
        const dynamic = f.physics.createBox([5, 0, 30], [0.5, 0.5, 0.5]);
        f.step(30);
        expect(f.position()[2]).toBeCloseTo(30, 5);
        expect(f.physics.readBody(dynamic).position[2]).toBeLessThan(29);
      } finally {
        f.physics.dispose();
      }
    });
    it('does not reset velocity or placement when the provider changes or is removed', async () => {
      const f = await fixture();
      try {
        f.system.inheritVelocity([1, 2, -3]);
        const before = f.position();
        f.system.configureGravity(() => 0);
        expect(f.position()).toEqual(before);
        expect([Velocity.x[f.eid], Velocity.y[f.eid], Velocity.z[f.eid]]).toEqual([1, 2, -3]);
        f.system.configureGravity(null);
        expect(f.position()).toEqual(before);
        expect(Velocity.z[f.eid]).toBe(-3);
        f.step();
        expect(Velocity.z[f.eid]).toBeCloseTo(-3 - 9.81 * STEP, 5);
      } finally {
        f.physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('preserves the accepted default9.81 trajectory at30/60/120Hz', async () => {
      for (const hz of [30, 60, 120]) {
        const f = await fixture();
        try {
          const count = hz / 2,
            dt = 1 / hz;
          f.step(count, dt);
          expect(Velocity.z[f.eid]).toBeCloseTo(-4.905, 5);
          expect(f.position()[2]).toBeCloseTo(30 - (9.81 * dt * dt * count * (count + 1)) / 2, 4);
        } finally {
          f.physics.dispose();
        }
      }
    });
    it('uses half relative acceleration for a genuinely smaller physical fall', async () => {
      const normal = await fixture();
      let normalHeight = 0,
        normalVelocity = 0;
      try {
        normal.step(30);
        normalVelocity = Velocity.z[normal.eid];
        normalHeight = normal.position()[2];
      } finally {
        normal.physics.dispose();
      }
      const half = await fixture(() => -4.905);
      try {
        half.step(30);
        expect(Velocity.z[half.eid]).toBeCloseTo(normalVelocity / 2, 5);
        expect(30 - half.position()[2]).toBeCloseTo((30 - normalHeight) / 2, 4);
      } finally {
        half.physics.dispose();
      }
    });
    it('zero acceleration preserves both an idle hover and already committed falling momentum', async () => {
      const f = await fixture(() => 0);
      try {
        f.step(30);
        expect(f.position()[2]).toBeCloseTo(30, 5);
        expect(Velocity.z[f.eid]).toBe(0);
        f.system.inheritVelocity([0, 0, -3]);
        f.step(30);
        expect(f.position()[2]).toBeCloseTo(28.5, 4);
        expect(Velocity.z[f.eid]).toBe(-3);
      } finally {
        f.physics.dispose();
      }
    });
    it('positive Z acceleration rises and still respects an actual solid ceiling', async () => {
      const f = await fixture(() => 9.81);
      try {
        f.physics.createStaticBox([0, 0, 32], [20, 20, 0.25]);
        f.physics.step(STEP);
        f.step(60);
        expect(f.position()[2]).toBeGreaterThan(30.7);
        expect(f.position()[2]).toBeLessThan(30.86);
      } finally {
        f.physics.dispose();
      }
    });
    it('reads changed acceleration next fixed step without replacing existing motion', async () => {
      let gravity = -9.81;
      const f = await fixture(() => gravity);
      try {
        f.step(15);
        const before = Velocity.z[f.eid];
        gravity = 9.81;
        f.step();
        expect(Velocity.z[f.eid]).toBeCloseTo(before + 9.81 * STEP, 5);
        gravity = 0;
        const committed = Velocity.z[f.eid];
        f.step();
        expect(Velocity.z[f.eid]).toBe(committed);
      } finally {
        f.physics.dispose();
      }
    });
    it('retains real grounded jumping after zero-gravity idle', async () => {
      const f = await fixture(() => 0, true);
      try {
        f.step(10);
        expect(Velocity.grounded[f.eid]).toBe(1);
        f.held.add('jump');
        f.step();
        expect(Velocity.z[f.eid]).toBeCloseTo(6, 5);
      } finally {
        f.physics.dispose();
      }
    });
    it('reads one stable provider value per active fixed step', async () => {
      let reads = 0;
      const f = await fixture(() => {
        reads++;

        return -4.905;
      });
      try {
        f.step(10);
        expect(reads).toBe(10);
      } finally {
        f.physics.dispose();
      }
    });
  });
});
