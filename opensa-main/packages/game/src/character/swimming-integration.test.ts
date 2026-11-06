import { addComponent, addEntity } from 'bitecs';
import { Matrix4, PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';

import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';

import { PlayerControlled, RigidBody, Velocity } from '../ecs/components';
import { createEcsWorld } from '../ecs/world';
import { KeyboardSource } from '../input';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { CharacterControllerSystem } from './character-controller.system';
import { parachuteLink } from './parachute';
import { SwimmingController } from './swimming';

interface SwimmingPlayer {
  controller: CharacterControllerSystem;
  damage(): number;
  eid: number;
  interior(value: number): void;
  physics: PhysicsWorld;
  position(): Vec3;
  swim: SwimmingController;
  teleport(position: Vec3): void;
  tick(frames: number, ...keys: string[]): void;
}

const STEP = 1 / 60;

async function player(
  options: {
    breath?: number;
    interior?: number;
    spawn?: Vec3;
    support?: (physics: PhysicsWorld) => void;
    water?: (x: number, y: number) => null | number;
  } = {},
): Promise<SwimmingPlayer> {
  const physics = new PhysicsWorld(await initRapier());
  options.support?.(physics);
  const capsule = physics.createKinematicCapsule(options.spawn ?? [0, 0, -0.55], 0.3, 0.6);
  const world = createEcsWorld();
  const eid = addEntity(world);
  addComponent(world, eid, PlayerControlled);
  addComponent(world, eid, RigidBody);
  addComponent(world, eid, Velocity);
  RigidBody.handle[eid] = capsule.body;
  RigidBody.collider[eid] = capsule.collider;
  Velocity.x[eid] = 0;
  Velocity.y[eid] = 0;
  Velocity.z[eid] = 0;
  Velocity.grounded[eid] = 0;
  const held = new Set<string>();
  // Only these fields are read by this physics-only controller seam; no renderer is constructed.
  const config: Pick<Config, 'controls' | 'gameState' | 'movement'> = {
    controls: {
      back: 'KeyS',
      dive: 'KeyX',
      forward: 'KeyW',
      fire: 'ControlLeft',
      jump: 'Space',
      left: 'KeyA',
      right: 'KeyD',
      run: 'ShiftLeft',
    },
    gameState: 'play',
    movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 6, runSpeed: 6, walkSpeed: 2 },
  };
  const input = new KeyboardSource({ isDown: (code): boolean => held.has(code) }, config.controls);
  const controller = new CharacterControllerSystem(
    world,
    physics,
    input,
    config as Config,
    physics.createCharacterController(),
    new PerspectiveCamera(),
  );
  const swim = new SwimmingController({
    maxBreathSeconds: options.breath,
    waterHeightAt: options.water ?? ((): number => 0),
  });
  let damage = 0;
  let interior = options.interior ?? 0;
  controller.configureSwimming(
    swim,
    () => interior,
    (amount) => {
      damage += amount;
    },
  );
  physics.step(STEP);

  return {
    controller,
    damage: (): number => damage,
    eid,
    interior: (value: number): void => {
      interior = value;
    },
    physics,
    position: (): Vec3 => physics.readBody(capsule.body).position,
    swim,
    teleport: (position: Vec3): void => {
      physics.teleport(capsule.body, position);
      controller.inheritVelocity([0, 0, 0]);
      controller.resetSwimming();
      physics.step(STEP);
    },
    tick: (frames: number, ...keys: string[]): void => {
      held.clear();
      keys.forEach((key) => held.add(key));
      for (let frame = 0; frame < frames; frame++) {
        controller.fixedUpdate(STEP);
        physics.step(STEP);
      }
    },
  };
}

describe('Swimming with the real Rapier character controller', () => {
  it('deployed water entry consumes exactly once and clears the live parachute before swimming', async () => {
    let water = -100;
    const p = await player({ spawn: [0, 0, 31], water: () => water,
      support: (physics) => { physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]); } });
    let consumed = 0;
    try {
      parachuteLink.armed = true;
      p.controller.setParachuteConsumption({ capture: () => 'original', consume: (token) => {
        expect(token).toBe('original'); consumed += 1;
      } });
      Velocity.z[p.eid] = -12;
      p.tick(1);
      expect(p.controller.parachuteSnapshot()?.phase).toBe('freefall');
      p.tick(1, 'ControlLeft');
      expect(p.controller.parachuteSnapshot()?.deployed).toBe(true);
      water = p.position()[2] + 1;
      p.tick(1);
      expect(p.controller.swimmingSnapshot()?.active).toBe(true);
      expect(p.controller.parachuteSnapshot()).toBeNull();
      expect(consumed).toBe(1);
      p.tick(20);
      expect(consumed).toBe(1);
    } finally { parachuteLink.armed = false; parachuteLink.snapshot = null; p.physics.dispose(); }
  });

  it.each(['control permission', 'spawn placement'] as const)(
    'consumes a deployed parachute after %s temporarily clears its presentation snapshot',
    async (gate) => {
      let water = -100;
      const p = await player({ spawn: [0, 0, 31], water: () => water,
        support: (physics) => { physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]); } });
      const consumed: string[] = [];
      let permitted = true;
      try {
        parachuteLink.armed = true;
        p.controller.setParachuteConsumption({ capture: () => 'original', consume: (token) => consumed.push(token) });
        p.controller.configureControlPermission(() => permitted);
        Velocity.z[p.eid] = -12;
        p.tick(1);
        p.tick(1, 'ControlLeft');
        expect(p.controller.parachuteSnapshot()?.deployed).toBe(true);
        if (gate === 'control permission') permitted = false;
        else p.controller.setPlacementPending(true);
        p.tick(1);
        expect(p.controller.parachuteSnapshot()).toBeNull();
        expect(consumed).toEqual([]);
        water = p.position()[2] + 1;
        if (gate === 'control permission') permitted = true;
        else p.controller.setPlacementPending(false);
        p.tick(1);
        expect(p.controller.swimmingSnapshot()?.active).toBe(true);
        expect(p.controller.parachuteSnapshot()).toBeNull();
        expect(consumed).toEqual(['original']);
        p.tick(20);
        expect(consumed).toEqual(['original']);
      } finally { parachuteLink.armed = false; parachuteLink.snapshot = null; p.physics.dispose(); }
    },
  );

  it('water entry in undeployed freefall clears parachute without consuming it', async () => {
    let water = -100;
    const p = await player({ spawn: [0, 0, 31], water: () => water,
      support: (physics) => { physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]); } });
    let consumed = 0;
    try {
      parachuteLink.armed = true;
      p.controller.setParachuteConsumption({ capture: () => 'original', consume: () => { consumed += 1; } });
      Velocity.z[p.eid] = -12;
      p.tick(1);
      expect(p.controller.parachuteSnapshot()?.phase).toBe('freefall');
      water = p.position()[2] + 1;
      p.tick(1);
      expect(p.controller.swimmingSnapshot()?.active).toBe(true);
      expect(p.controller.parachuteSnapshot()).toBeNull();
      expect(consumed).toBe(0);
    } finally { parachuteLink.armed = false; parachuteLink.snapshot = null; p.physics.dispose(); }
  });

  it('severe deployed contact calls the native-death seam once and consumes once', async () => {
    const p = await player({ spawn: [0, 0, 31], water: () => null,
      support: (physics) => { physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]); } });
    let consumed = 0, deaths = 0;
    try {
      parachuteLink.armed = true;
      p.controller.setParachuteConsumption({ capture: () => 'original', consume: () => { consumed += 1; } });
      p.controller.configureParachuteFatal(() => { deaths += 1; });
      Velocity.z[p.eid] = -20;
      p.tick(1);
      p.tick(1, 'ControlLeft');
      expect(p.controller.parachuteSnapshot()?.phase).toBe('deploy');
      Velocity.grounded[p.eid] = 1;
      Velocity.z[p.eid] = 0; // post-collision value; severity comes from the previous intended speed
      p.tick(1);
      expect(deaths).toBe(1);
      expect(consumed).toBe(1);
      expect(p.controller.parachuteSnapshot()).toBeNull();
      p.tick(2);
      expect(deaths).toBe(1);
      expect(consumed).toBe(1);
    } finally { parachuteLink.armed = false; parachuteLink.snapshot = null; p.physics.dispose(); }
  });

  it('disabling a deployed controller clears parachute and token without consuming it', async () => {
    const p = await player({ spawn: [0, 0, 31], water: () => null,
      support: (physics) => { physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]); } });
    let consumed = 0;
    try {
      parachuteLink.armed = true;
      p.controller.setParachuteConsumption({ capture: () => 'original', consume: () => { consumed += 1; } });
      Velocity.z[p.eid] = -20;
      p.tick(1);
      p.tick(1, 'ControlLeft');
      expect(p.controller.parachuteSnapshot()?.deployed).toBe(true);
      p.controller.setEnabled(false);
      expect(p.controller.parachuteSnapshot()).toBeNull();
      p.controller.setEnabled(true);
      p.tick(5);
      expect(p.controller.parachuteSnapshot()).toBeNull();
      expect(consumed).toBe(0);
    } finally { parachuteLink.armed = false; parachuteLink.snapshot = null; p.physics.dispose(); }
  });
  describe('negative cases', () => {
    it('blocks surface propulsion at a real wall without pretending the water is ground', async () => {
      const swimmer = await player({
        support: (physics): void => {
          physics.createStaticBox([0, 2, 0], [4, 0.1, 4]);
        },
      });
      try {
        swimmer.tick(240, 'KeyW');
        expect(swimmer.position()[1]).toBeGreaterThan(1.4);
        expect(swimmer.position()[1]).toBeLessThan(1.61);
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(true);
        expect(Velocity.grounded[swimmer.eid]).toBe(0);
        expect(swimmer.position()[2]).toBeCloseTo(-0.4, 2);
      } finally {
        swimmer.physics.dispose();
      }
    });

    it('cannot ascend through a solid ceiling and continues using oxygen while trapped below it', async () => {
      const swimmer = await player({
        spawn: [0, 0, -2],
        support: (physics): void => {
          physics.createStaticBox([0, 0, -0.2], [2, 2, 0.1]);
        },
      });
      try {
        swimmer.tick(180, 'Space');
        expect(swimmer.position()[2]).toBeLessThan(-1.19);
        expect(swimmer.position()[2]).toBeGreaterThan(-1.3);
        expect(swimmer.controller.swimmingSnapshot()?.submerged).toBe(true);
        expect(swimmer.controller.swimmingSnapshot()!.breathSeconds).toBeLessThan(18);
      } finally {
        swimmer.physics.dispose();
      }
    });

    it('falls normally with no invented floor when authored water is absent', async () => {
      const swimmer = await player({ water: (): null => null });
      try {
        swimmer.tick(120);
        expect(swimmer.position()[2]).toBeLessThan(-10);
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(false);
        expect(Velocity.grounded[swimmer.eid]).toBe(0);
        expect(swimmer.damage()).toBe(0);
      } finally {
        swimmer.physics.dispose();
      }
    });

    it('does not apply exterior water buoyancy in interiors or at dry polygon boundaries', async () => {
      const swimmer = await player();
      try {
        swimmer.tick(30);
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(true);
        swimmer.interior(1);
        swimmer.tick(120);
        expect(swimmer.position()[2]).toBeLessThan(-10);
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(false);
        expect(Velocity.grounded[swimmer.eid]).toBe(0);
      } finally {
        swimmer.physics.dispose();
      }
      const dry = await player({ spawn: [5, 0, -0.55], water: (x): null | number => (x < 1 ? 0 : null) });
      try {
        dry.tick(120);
        expect(dry.position()[2]).toBeLessThan(-10);
        expect(dry.controller.swimmingSnapshot()?.active).toBe(false);
      } finally {
        dry.physics.dispose();
      }
    });

    it('ignores invalid fixed steps after entering water instead of dividing movement by zero', async () => {
      const swimmer = await player();
      try {
        swimmer.tick(1);
        const before = swimmer.position();
        for (const dt of [0, -1, NaN, Infinity]) swimmer.controller.fixedUpdate(dt);
        expect([Velocity.x[swimmer.eid], Velocity.y[swimmer.eid], Velocity.z[swimmer.eid]].every(Number.isFinite)).toBe(
          true,
        );
        expect(swimmer.position()).toEqual(before);
      } finally {
        swimmer.physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('floats at native zero-height water, propels forward and sprints faster', async () => {
      const regular = await player();
      const sprint = await player();
      try {
        regular.tick(120, 'KeyW');
        sprint.tick(120, 'KeyW', 'ShiftLeft');
        expect(regular.position()[1]).toBeGreaterThan(3);
        expect(sprint.position()[1]).toBeGreaterThan(regular.position()[1] + 0.5);
        expect(regular.position()[2]).toBeCloseTo(-0.4, 2);
        expect(sprint.position()[2]).toBeCloseTo(-0.2, 2);
        expect(regular.damage()).toBe(0);
        expect(sprint.damage()).toBe(0);
      } finally {
        regular.physics.dispose();
        sprint.physics.dispose();
      }
    });

    it('uses the real inclined shore floor to transition from swimming back to walking on land', async () => {
      const swimmer = await player({
        spawn: [0, -1, -0.55],
        support: (physics): void => {
          physics.createStaticColliders([
            {
              name: 'test-shore-ramp',
              shape: {
                boxes: [],
                indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
                spheres: [],
                vertices: new Float32Array([-4, 0, -3, 4, 0, -3, 4, 8, 0, -4, 8, 0]),
              },
              transforms: [new Matrix4()],
            },
          ]);
          physics.createStaticBox([0, 14, -0.25], [4, 6, 0.25]);
        },
        water: (_x, y): null | number => (y < 8 ? 0 : null),
      });
      try {
        swimmer.tick(30, 'KeyW');
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(true);
        swimmer.tick(420, 'KeyW');
        expect(swimmer.position()[1]).toBeGreaterThan(8);
        expect(swimmer.position()[2]).toBeGreaterThan(0.85);
        expect(swimmer.position()[2]).toBeLessThan(1.05);
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(false);
        expect(Velocity.grounded[swimmer.eid]).toBe(1);
      } finally {
        swimmer.physics.dispose();
      }
    });

    it('dives with real downward capsule movement then ascends and recovers oxygen', async () => {
      const swimmer = await player();
      try {
        swimmer.tick(100, 'KeyX');
        expect(swimmer.position()[2]).toBeLessThan(-2);
        expect(swimmer.controller.swimmingSnapshot()?.state).toBe('underwater');
        expect(swimmer.controller.swimmingSnapshot()!.breathSeconds).toBeLessThan(19);
        swimmer.tick(120, 'Space');
        expect(swimmer.position()[2]).toBeCloseTo(-0.55, 2);
        expect(swimmer.controller.swimmingSnapshot()?.state).toBe('tread');
        swimmer.tick(120);
        expect(swimmer.controller.swimmingSnapshot()!.breathFraction).toBe(1);
        expect(swimmer.damage()).toBe(0);
      } finally {
        swimmer.physics.dispose();
      }
    });

    it('reports drowning through the actual controller hook and resets breath after teleport/new life', async () => {
      const swimmer = await player({ breath: 0.1, spawn: [0, 0, -3] });
      try {
        swimmer.tick(60);
        expect(swimmer.damage()).toBeGreaterThan(8);
        expect(swimmer.controller.swimmingSnapshot()!.breathFraction).toBe(0);
        swimmer.teleport([0, 0, -0.55]);
        swimmer.tick(1);
        expect(swimmer.controller.swimmingSnapshot()!.breathFraction).toBe(1);
        expect(swimmer.controller.swimmingSnapshot()?.state).toBe('tread');
      } finally {
        swimmer.physics.dispose();
      }
    });

    it('suspends frozen/seated movement while preserving oxygen and inherits an ejected rider velocity', async () => {
      const swimmer = await player({ spawn: [0, 0, -3] });
      try {
        swimmer.tick(30);
        const breath = swimmer.controller.swimmingSnapshot()!.breathSeconds;
        swimmer.controller.setEnabled(false);
        const before = swimmer.position();
        swimmer.tick(60, 'KeyW');
        expect(swimmer.position()).toEqual(before);
        expect(swimmer.controller.swimmingSnapshot()!.breathSeconds).toBe(breath);
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(false);
        swimmer.controller.setEnabled(true);
        swimmer.controller.inheritVelocity([3, 1, 2]);
        swimmer.tick(1);
        expect(swimmer.position()[0]).toBeGreaterThan(before[0]);
        expect(swimmer.controller.swimmingSnapshot()?.active).toBe(true);
      } finally {
        swimmer.physics.dispose();
      }
    });
  });
});
