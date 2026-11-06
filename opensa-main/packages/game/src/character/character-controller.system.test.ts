import { addComponent, addEntity } from 'bitecs';
import { Euler, Object3D, PerspectiveCamera, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import type { KeyboardInput } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { CharacterController } from '../physics/physics-world';
import type { WorldBounds } from '../plugins/mp/world-bounds';
import type { EnterableVehicle } from '../vehicle/enter-vehicle.system';
import type { VehicleRig } from '../vehicle/vehicle-rig';
import type { CharacterAnimationSystem } from './character-animation.system';

import { Logger } from '../diagnostics/logger';
import { PlayerControlled, RigidBody, Transform, Velocity } from '../ecs/components';
import { createEcsWorld } from '../ecs/world';
import { KeyboardSource } from '../input';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { EnterVehicleSystem } from '../vehicle/enter-vehicle.system';
import { CharacterControllerSystem } from './character-controller.system';

const STEP = 1 / 60;

// A default camera looks down −Z, which maps to GTA +Y → "forward" is +Y (north).
const CAMERA = new PerspectiveCamera();

interface Player {
  controller: CharacterController;
  eid: number;
  physics: PhysicsWorld;
  world: ReturnType<typeof createEcsWorld>;
}

async function addonPlatformPlayer(spawn: Vec3 = [2510, -1675, 36.3]): Promise<Player & { platform: number }> {
  let platform = 0;
  const player = await groundedPlayer({
    spawn,
    support: (physics): void => {
      // Actual model 19379 COL; Pawn Y=90 rotates thin X into floor thickness.
      const q = new Quaternion().setFromEuler(new Euler(0, Math.PI / 2, 0));
      platform = physics.createKinematicObjectCollider(
        {
          boxes: [{ max: [0.0859375, 4.8203125, 5.25], min: [-0.0859375, -4.8125, -5.25] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        },
        [2510, -1675, 35],
        [q.x, q.y, q.z, q.w],
      )!;
    },
  });

  return { ...player, platform };
}

function config(gameState: Config['gameState']): Config {
  return {
    camera: {
      followDistance: 12,
      followHeight: 1.5,
      followLerp: 3,
      followMaxPolar: 1.5,
      followMinPolar: 0.25,
      followPolar: 1.15,
      followZoom: true,
      followZoomMax: 40,
      followZoomMin: 6,
    },
    controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' },
    fog: { distance: 800 },
    fonts: { hud: { clock: 'SixCaps-Regular', zone: 'SixCaps-Regular' } },
    gameState,
    graphics: {
      bloom: { enabled: true, intensity: 0.7, threshold: 0.7 },
      clouds: { coverage: 0.5, opacity: 0.85 },
      effects: { drawDistance: 150, enabled: true },
      headlights: {
        coronaIntensity: 0.8,
        coronaSize: 0.28,
        intensity: 1,
      },
      lights: { enabled: true, nightEndHour: 6, nightStartHour: 20 },
      moon: { brightness: 1, elevationDeg: 35, size: 150 },
      night: {
        coronaDrawDistance: 120,
        dynamicObjectsFill: { rim: 0.5, strength: 0.35 },
        litFade: { dawnEnd: 7, dawnStart: 6, duskEnd: 21, duskStart: 20 },
        skylight: 0.6,
        windowGlow: 1,
      },
      procobj: {
        bushes: { density: 1, drawDistance: 80, enabled: true },
        cacti: { density: 1, drawDistance: 100, enabled: true },
        flowers: { density: 1, drawDistance: 50, enabled: true },
        grass: { density: 1, drawDistance: 50, enabled: true },
        rocks: { density: 1, drawDistance: 80, enabled: true },
        trees: { density: 1, drawDistance: 150, enabled: true },
        underwater: { density: 1, drawDistance: 60, enabled: true },
      },
      shadows: { enabled: true },
      sky: { density: 0.96, exposure: 0.5, weight: 0.4 },
      ssao: { enabled: true, intensity: 1.5, radius: 0.2 },
      stars: { enabled: true },
      sun: { godrays: true, godraysSize: 30, sunSize: 15 },
      toneMapping: false,
      vehicleReflection: { intensity: 1, preset: 'enhanced' },
      water: { darkness: 0.55, glint: 1.5, reflection: 0.6 },
      worldLight: {
        dayBrightness: 0.85,
        duskBrightness: 0.45,
        lodNightAmbScale: 1.6,
        nightPrelitBrightness: 0.7,
        shadowStrength: 0.55,
      },
    },
    hud: {
      clock: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 52 },
      zone: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 40 },
    },
    mapViewer: false,
    movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 6, runSpeed: 26, walkSpeed: 10 },
    showCollision: false,
    showLogs: false,
    staticUrl: '',
    streaming: { cellSize: 250, collisionDrawDistance: 150, hdDrawDistance: 300, lodDrawDistance: 1500 },
    time: { secondsPerGameMinute: 3 },
    vehicle: { hdDistance: 80, lodDistance: 250, unloadDistance: 500 },
    weatherTransitionSeconds: 0,
  };
}

/** A kinematic capsule resting on a static ground, plus its ECS entity. */
async function groundedPlayer(options?: { spawn: Vec3; support: (physics: PhysicsWorld) => void }): Promise<Player> {
  const physics = new PhysicsWorld(await initRapier());
  if (options) options.support(physics);
  else physics.createStaticBox([0, 0, 0], [10, 10, 0.5]); // top at z = 0.5
  const controller = physics.createCharacterController();
  const { body, collider } = physics.createKinematicCapsule(options?.spawn ?? [0, 0, 1.4], 0.3, 0.6); // rests on the ground

  const world = createEcsWorld();
  const eid = addEntity(world);
  addComponent(world, eid, PlayerControlled);
  addComponent(world, eid, RigidBody);
  addComponent(world, eid, Velocity);
  RigidBody.handle[eid] = body;
  RigidBody.collider[eid] = collider;
  Velocity.x[eid] = 0;
  Velocity.y[eid] = 0;
  Velocity.z[eid] = 0;
  Velocity.grounded[eid] = 0;
  physics.step(STEP); // build the query pipeline so the controller sees the ground

  return { controller, eid, physics, world };
}

function keys(...codes: string[]): KeyboardInput {
  const down = new Set(codes);

  return { isDown: (code) => down.has(code) };
}

function platformPose(player: Player & { platform: number }, x: number, z = 35, yaw = 0, teleport = false): void {
  const q = new Quaternion().setFromEuler(new Euler(0, Math.PI / 2, yaw, 'ZXY'));
  player.physics.setObjectColliderPose(player.platform, [x, -1675, z], [q.x, q.y, q.z, q.w], teleport);
}

function run(player: Player, cfg: Config, ...held: string[]): void {
  runAt(player, cfg, STEP, ...held);
}

function runAt(player: Player, cfg: Config, step: number, ...held: string[]): void {
  new CharacterControllerSystem(
    player.world,
    player.physics,
    new KeyboardSource(keys(...held), cfg.controls),
    cfg,
    player.controller,
    CAMERA,
  ).fixedUpdate(step);
  player.physics.step(step); // mirror the controller → physics step order
}

function settle(player: Player): Vec3 {
  for (let i = 0; i < 90; i++) run(player, config('play'));

  return player.physics.readBody(RigidBody.handle[player.eid]).position;
}

function walkNorth(player: Player, frames: number, bounds: (() => null | WorldBounds) | null): Vec3 {
  const cfg = config('play');
  const system = new CharacterControllerSystem(
    player.world,
    player.physics,
    new KeyboardSource(keys('KeyW'), cfg.controls),
    cfg,
    player.controller,
    CAMERA,
  );
  system.configureWorldBounds(bounds);
  for (let i = 0; i < frames; i++) {
    system.fixedUpdate(STEP);
    player.physics.step(STEP);
  }

  return player.physics.readBody(RigidBody.handle[player.eid]).position;
}

describe('CharacterControllerSystem', () => {
  describe('negative cases', () => {
    it('does not let held forward input carry the player past the server world bounds', async () => {
      const player = await groundedPlayer();
      const wall = { xMax: Infinity, xMin: -Infinity, yMax: 3, yMin: -Infinity };
      const position = walkNorth(player, 120, () => wall);
      expect(position[1]).toBeLessThanOrEqual(3 + 1e-3);
      expect(position[1]).toBeGreaterThan(2.5); // walked up to the wall, not frozen
      expect(Math.abs(position[0])).toBeLessThan(1e-3);
      expect(Velocity.y[player.eid]).toBeLessThanOrEqual(1e-3);
    });

    it('does not accumulate outward momentum while pressed against the bounds', async () => {
      const player = await groundedPlayer();
      const wall = { xMax: Infinity, xMin: -Infinity, yMax: 3, yMin: -Infinity };
      walkNorth(player, 300, () => wall);
      expect(walkNorth(player, 1, () => ({ ...wall, yMax: 6 }))[1]).toBeLessThan(3.3); // releases at ramp-up speed
    });

    it('keeps a loading destination stationary even if script or seat control is re-enabled', async () => {
      const player = await groundedPlayer({ spawn: [0, 0, 40], support: () => undefined });
      const cfg = config('play');
      const system = new CharacterControllerSystem(
        player.world,
        player.physics,
        new KeyboardSource(keys('KeyW', 'Space'), cfg.controls),
        cfg,
        player.controller,
        CAMERA,
      );
      Velocity.z[player.eid] = -100;
      system.setPlacementPending(true);
      system.setEnabled(false);
      system.setEnabled(true);
      for (let i = 0; i < 600; i++) {
        system.fixedUpdate(STEP);
        player.physics.step(STEP);
      }
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position).toEqual([0, 0, 40]);
      expect(Velocity.z[player.eid]).toBe(0);
      system.setPlacementPending(false);
      system.fixedUpdate(STEP);
      player.physics.step(STEP);
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[2]).toBeLessThan(40);
    });

    it('does not undo script freezing when destination preparation completes', async () => {
      const player = await groundedPlayer({ spawn: [0, 0, 40], support: () => undefined });
      const cfg = config('play');
      const system = new CharacterControllerSystem(
        player.world,
        player.physics,
        new KeyboardSource(keys('KeyW'), cfg.controls),
        cfg,
        player.controller,
        CAMERA,
      );
      system.setPlacementPending(true);
      system.setEnabled(false);
      system.setPlacementPending(false);
      for (let i = 0; i < 60; i++) {
        system.fixedUpdate(STEP);
        player.physics.step(STEP);
      }
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position).toEqual([0, 0, 40]);
    });

    it('keeps walls in the same compound platform solid while carrying and walking', async () => {
      let handle = 0;
      const player = await groundedPlayer({
        spawn: [2510, -1675, 36.3],
        support: (physics): void => {
          const q = new Quaternion().setFromEuler(new Euler(0, Math.PI / 2, 0, 'ZXY'));
          handle = physics.createKinematicObjectCollider(
            {
              boxes: [
                { max: [0.0859375, 4.8203125, 5.25], min: [-0.0859375, -4.8125, -5.25] },
                { max: [-0.1, 2.9, 5.25], min: [-3, 2.7, -5.25] },
              ],
              indices: new Uint32Array(),
              spheres: [],
              vertices: new Float32Array(),
            },
            [2510, -1675, 35],
            [q.x, q.y, q.z, q.w],
          )!;
        },
      });
      const rider = { ...player, platform: handle };
      settle(player);
      for (let i = 1; i <= 90; i++) {
        platformPose(rider, 2510 + 2 * STEP * i);
        run(player, config('play'), 'KeyW');
      }
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[1]).toBeGreaterThan(-1673);
      expect(after[1]).toBeLessThan(-1672.6);
      expect(after[0]).toBeCloseTo(2513, 2);
      player.physics.dispose();
    });

    it('does not inherit movement from a platform below a different static floor', async () => {
      const player = await groundedPlayer();
      const platform = player.physics.createKinematicObjectCollider(
        {
          boxes: [{ max: [10, 10, 0], min: [-10, -10, -1] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        },
        [0, 0, 0],
        [0, 0, 0, 1],
      )!;
      settle(player);
      player.physics.setObjectColliderPose(platform, [4, 0, 0], [0, 0, 0, 1], false);
      run(player, config('play'));
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[0]).toBeCloseTo(0, 4);
      player.physics.dispose();
    });

    it('detaches before jumping instead of dragging the airborne player with a platform', async () => {
      const player = await addonPlatformPlayer();
      const before = settle(player);
      platformPose(player, 2510 + 2 * STEP);
      run(player, config('play'), 'Space');
      for (let i = 2; i <= 20; i++) {
        platformPose(player, 2510 + 2 * STEP * i);
        run(player, config('play'));
      }
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[0]).toBeCloseTo(before[0], 3);
      expect(after[2]).toBeGreaterThan(before[2] + 1);
      expect(Velocity.grounded[player.eid]).toBe(0);
      player.physics.dispose();
    });

    it('does not carry a rider through a static wall when its floor translates', async () => {
      const player = await addonPlatformPlayer();
      const before = settle(player);
      player.physics.createStaticBox([2512, -1675, 37], [0.1, 10, 3]);
      player.physics.step(STEP);
      for (let i = 1; i <= 90; i++) {
        platformPose(player, 2510 + 2 * STEP * i);
        run(player, config('play'));
      }
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[0]).toBeGreaterThan(2511.4);
      expect(after[0]).toBeLessThan(2511.61);
      expect(after[2]).toBeCloseTo(before[2], 2);
      player.physics.dispose();
    });

    it('drops stale support on platform teleport and destruction with replacement', async () => {
      for (const action of ['teleport', 'destroy'] as const) {
        const player = await addonPlatformPlayer();
        const before = settle(player);
        if (action === 'teleport') platformPose(player, 2600, 35, 0, true);
        else {
          player.physics.removeBodies([player.platform]);
          player.physics.createKinematicObjectCollider(
            {
              boxes: [{ max: [1, 1, 1], min: [-1, -1, -1] }],
              indices: new Uint32Array(),
              spheres: [],
              vertices: new Float32Array(),
            },
            [2600, -1675, 35],
            [0, 0, 0, 1],
          );
        }
        for (let i = 0; i < 45; i++) run(player, config('play'));
        const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
        expect(after[0]).toBeCloseTo(before[0], 3);
        expect(after[2]).toBeLessThan(before[2] - 2);
        expect(Velocity.grounded[player.eid]).toBe(0);
        player.physics.dispose();
      }
    });

    it('does not pull a teleported player back to its former moving support', async () => {
      const player = await addonPlatformPlayer();
      settle(player);
      player.physics.createStaticBox([2600, -1675, 35], [10, 10, 0.5]);
      player.physics.teleport(RigidBody.handle[player.eid], [2600, -1675, 36.42]);
      for (let i = 1; i <= 45; i++) {
        platformPose(player, 2510 + 2 * STEP * i);
        run(player, config('play'));
      }
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[0]).toBeCloseTo(2600, 3);
      expect(Velocity.grounded[player.eid]).toBe(1);
      player.physics.dispose();
    });

    it('applies no input while paused', async () => {
      const player = await groundedPlayer();
      Velocity.x[player.eid] = 3;

      run(player, config('pause'), 'KeyW');

      expect(Velocity.x[player.eid]).toBe(3); // untouched
      player.physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('walks freely without bounds, after a reset, and inside the rectangle', async () => {
      const free = walkNorth(await groundedPlayer(), 60, null);
      expect(free[1]).toBeGreaterThan(6);
      const reset = walkNorth(await groundedPlayer(), 60, () => null);
      expect(reset[1]).toBeCloseTo(free[1], 3);
      const roomy = walkNorth(await groundedPlayer(), 60, () => ({ xMax: 50, xMin: -50, yMax: 50, yMin: -50 }));
      expect(roomy[1]).toBeCloseTo(free[1], 3);
    });

    it('moves a real colliding capsule at crouch speed without jumping or sprinting, then cancels on freeze', async () => {
      const player = await groundedPlayer();
      settle(player);
      const cfg = config('play');
      cfg.controls.run = 'ShiftLeft';
      const held = new Set<string>(['KeyC']);
      const input = new KeyboardSource({ isDown: (code): boolean => held.has(code) }, cfg.controls);
      const system = new CharacterControllerSystem(player.world, player.physics, input, cfg, player.controller, CAMERA);
      system.configureCrouching(() => null);
      system.fixedUpdate(STEP);
      player.physics.step(STEP);
      expect(system.crouchingSnapshot().active).toBe(true);
      held.clear();
      held.add('KeyW');
      held.add('ShiftLeft');
      held.add('Space');
      const initial = player.physics.readBody(RigidBody.handle[player.eid]).position;
      for (let frame = 0; frame < 45; frame++) {
        system.fixedUpdate(STEP);
        player.physics.step(STEP);
      }
      const actual = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(actual[1] - initial[1]).toBeGreaterThan(1);
      expect(Math.hypot(Velocity.x[player.eid], Velocity.y[player.eid])).toBeLessThan(3.74);
      expect(Math.abs(actual[2] - initial[2])).toBeLessThan(0.01);
      expect(system.crouchingSnapshot().active).toBe(true);
      system.setEnabled(false);
      expect(system.crouchingSnapshot().active).toBe(false);
    });

    it('consumes physical pose displacement consistently at different fixed rates', async () => {
      for (const step of [1 / 30, 1 / 120]) {
        const player = await addonPlatformPlayer();
        const before = settle(player);
        for (let i = 1; i <= Math.round(2 / step); i++) {
          platformPose(player, 2510 + 2 * step * i);
          runAt(player, config('play'), step);
        }
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position[0] - before[0]).toBeCloseTo(4, 2);
        expect(Velocity.grounded[player.eid]).toBe(1);
        player.physics.dispose();
      }
    });

    it('carries an idle player at two metres per second, consuming each queued target only once', async () => {
      const player = await addonPlatformPlayer();
      const before = settle(player);
      for (let i = 1; i <= 120; i++) {
        // Two render writes before one fixed step must not double the physical displacement.
        platformPose(player, 2510 + 2 * STEP * (i - 0.5));
        platformPose(player, 2510 + 2 * STEP * i);
        run(player, config('play'));
      }
      let after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[0] - before[0]).toBeCloseTo(4, 2);
      expect(after[2]).toBeCloseTo(before[2], 3);
      expect(Velocity.grounded[player.eid]).toBe(1);
      for (let i = 0; i < 60; i++) run(player, config('play')); // no new object pose
      after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[0] - before[0]).toBeCloseTo(4, 2);
      player.physics.dispose();
    });

    it('adds walking input to platform translation without losing its floor', async () => {
      const player = await addonPlatformPlayer();
      const before = settle(player);
      for (let i = 1; i <= 30; i++) {
        platformPose(player, 2510 + 2 * STEP * i);
        run(player, config('play'), 'KeyW');
      }
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[0] - before[0]).toBeCloseTo(1, 2);
      expect(after[1] - before[1]).toBeGreaterThan(2.3);
      expect(after[2]).toBeCloseTo(before[2], 3);
      expect(Velocity.grounded[player.eid]).toBe(1);
      player.physics.dispose();
    });

    it('carries an off-centre contact around a yawing platform at GTA coordinates', async () => {
      const player = await addonPlatformPlayer([2512, -1675, 36.3]);
      const before = settle(player);
      for (let i = 1; i <= 120; i++) {
        platformPose(player, 2510, 35, ((Math.PI / 2) * i) / 120);
        run(player, config('play'));
      }
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[0]).toBeCloseTo(2510, 2);
      expect(after[1]).toBeCloseTo(-1673, 2);
      expect(after[2]).toBeCloseTo(before[2], 3);
      expect(Velocity.grounded[player.eid]).toBe(1);
      player.physics.dispose();
    });

    it('rides an elevator both upwards and downwards without the old floor blocking descent', async () => {
      const player = await addonPlatformPlayer();
      const before = settle(player);
      for (let i = 1; i <= 60; i++) {
        platformPose(player, 2510, 35 + 2 * STEP * i);
        run(player, config('play'));
      }
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[2]).toBeCloseTo(before[2] + 2, 3);
      for (let i = 1; i <= 90; i++) {
        platformPose(player, 2510, 37 - 2 * STEP * i);
        run(player, config('play'));
      }
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[2]).toBeCloseTo(before[2] - 1, 3);
      expect(Velocity.grounded[player.eid]).toBe(1);
      player.physics.dispose();
    });

    it('loses support when walking off a moving platform', async () => {
      const player = await addonPlatformPlayer();
      settle(player);
      for (let i = 1; i <= 90; i++) {
        platformPose(player, 2510 + 2 * STEP * i);
        run(player, config('play'), 'KeyW');
      }
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[1]).toBeGreaterThan(-1668);
      expect(after[2]).toBeLessThan(34);
      expect(Velocity.grounded[player.eid]).toBe(0);
      player.physics.dispose();
    });

    it('accelerates forward (+Y) toward — but not instantly to — walk speed', async () => {
      const player = await groundedPlayer();

      run(player, config('play'), 'KeyW');

      // one step: ramping up, not yet at walk speed (10), and no sideways drift
      expect(Velocity.y[player.eid]).toBeGreaterThan(0);
      expect(Velocity.y[player.eid]).toBeLessThan(10);
      expect(Velocity.x[player.eid]).toBe(0);
      player.physics.dispose();
    });

    it('reaches the target speed after sustained input', async () => {
      const player = await groundedPlayer();
      for (let i = 0; i < 120; i += 1) {
        run(player, config('play'), 'KeyW');
      }
      expect(Velocity.y[player.eid]).toBeCloseTo(10, 1); // settled at walk speed
      player.physics.dispose();
    });

    it('decelerates toward rest (inertia) when keys are released', async () => {
      const player = await groundedPlayer();
      Velocity.x[player.eid] = 5;
      Velocity.y[player.eid] = 5;

      run(player, config('play')); // no keys held

      // slowing toward 0 but not there in a single step
      expect(Velocity.x[player.eid]).toBeLessThan(5);
      expect(Velocity.x[player.eid]).toBeGreaterThan(0);
      player.physics.dispose();
    });

    it('walks over a rotated authored addon platform at GTA world coordinates while gravity maintains support', async () => {
      const player = await addonPlatformPlayer();
      const cfg = config('play');
      for (let i = 0; i < 90; i++) run(player, cfg);
      expect(Velocity.grounded[player.eid]).toBe(1);
      const before = player.physics.readBody(RigidBody.handle[player.eid]).position;
      for (let i = 0; i < 30; i++) run(player, cfg, 'KeyW');
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[1] - before[1]).toBeGreaterThan(2.3);
      expect(after[1] - before[1]).toBeLessThan(3);
      expect(after[2]).toBeCloseTo(before[2], 3);
      expect(after[2]).toBeGreaterThan(35.0859375 + 0.9);
      expect(after[2]).toBeLessThan(35.0859375 + 1);
      expect(Velocity.grounded[player.eid]).toBe(1);
      player.physics.dispose();
    });

    it('falls when a supporting platform is destroyed while the player stands still', async () => {
      const player = await addonPlatformPlayer();
      const cfg = config('play');
      for (let i = 0; i < 90; i++) run(player, cfg);
      const before = player.physics.readBody(RigidBody.handle[player.eid]).position[2];
      player.physics.removeBodies([player.platform]);
      for (let i = 0; i < 45; i++) run(player, cfg);
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[2]).toBeLessThan(before - 2);
      expect(Velocity.grounded[player.eid]).toBe(0);
      player.physics.dispose();
    });

    it('walks off a platform edge and falls instead of retaining a stale grounded state', async () => {
      const player = await addonPlatformPlayer();
      const cfg = config('play');
      for (let i = 0; i < 90; i++) run(player, cfg);
      for (let i = 0; i < 90; i++) run(player, cfg, 'KeyW');
      const after = player.physics.readBody(RigidBody.handle[player.eid]).position;
      expect(after[1]).toBeGreaterThan(-1668);
      expect(after[2]).toBeLessThan(34);
      expect(Velocity.grounded[player.eid]).toBe(0);
      player.physics.dispose();
    });

    it('jumps and lands on the rotated platform with gravity still active', async () => {
      const player = await addonPlatformPlayer();
      const cfg = config('play');
      for (let i = 0; i < 90; i++) run(player, cfg);
      const before = player.physics.readBody(RigidBody.handle[player.eid]).position[2];
      run(player, cfg, 'Space');
      for (let i = 0; i < 25; i++) run(player, cfg);
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[2]).toBeGreaterThan(before + 1);
      for (let i = 0; i < 100; i++) run(player, cfg);
      expect(player.physics.readBody(RigidBody.handle[player.eid]).position[2]).toBeCloseTo(before, 2);
      expect(Velocity.grounded[player.eid]).toBe(1);
      player.physics.dispose();
    });

    it('jumps (+Z velocity) on the jump key when grounded', async () => {
      const player = await groundedPlayer();
      run(player, config('play')); // settle → grounded
      expect(Velocity.grounded[player.eid]).toBe(1);

      run(player, config('play'), 'Space');

      expect(Velocity.z[player.eid]).toBeGreaterThan(0);
      player.physics.dispose();
    });
  });
});

describe('independent character script permission', () => {
  describe('negative cases', () => {
    it('does not move when a vehicle/life owner re-enables the task while script permission is false', async () => {
      const player = await groundedPlayer({ spawn: [0, 0, 40], support: () => undefined });
      try {
        const cfg = config('play');
        const system = new CharacterControllerSystem(
          player.world,
          player.physics,
          new KeyboardSource(keys('KeyW'), cfg.controls),
          cfg,
          player.controller,
          CAMERA,
        );
        system.configureControlPermission(() => false);
        system.setEnabled(false);
        system.setEnabled(true);
        for (let i = 0; i < 60; i++) {
          system.fixedUpdate(STEP);
          player.physics.step(STEP);
        }
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position).toEqual([0, 0, 40]);
      } finally {
        player.physics.dispose();
      }
    });

    it('does not re-enable an independently disabled task when script permission returns', async () => {
      const player = await groundedPlayer();
      try {
        const cfg = config('play');
        let permitted = false;
        const system = new CharacterControllerSystem(
          player.world,
          player.physics,
          new KeyboardSource(keys('KeyW'), cfg.controls),
          cfg,
          player.controller,
          CAMERA,
        );
        system.configureControlPermission(() => permitted);
        system.setEnabled(false);
        permitted = true;
        const before = player.physics.readBody(RigidBody.handle[player.eid]).position;
        for (let i = 0; i < 30; i++) {
          system.fixedUpdate(STEP);
          player.physics.step(STEP);
        }
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position).toEqual(before);
        system.setEnabled(true);
        for (let i = 0; i < 30; i++) {
          system.fixedUpdate(STEP);
          player.physics.step(STEP);
        }
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position[1]).toBeGreaterThan(0.5);
      } finally {
        player.physics.dispose();
      }
    });

    it('preserves later server velocity across independent loading and permission gates', async () => {
      const player = await groundedPlayer({ spawn: [0, 0, 40], support: () => undefined });
      try {
        const cfg = config('play');
        const system = new CharacterControllerSystem(
          player.world,
          player.physics,
          new KeyboardSource(keys(), cfg.controls),
          cfg,
          player.controller,
          CAMERA,
        );
        system.setPlacementPending(true);
        Velocity.x[player.eid] = 7;
        Velocity.y[player.eid] = -3;
        Velocity.z[player.eid] = 9;
        system.configureControlPermission(() => false);
        system.setEnabled(true);
        system.fixedUpdate(STEP);
        system.setPlacementPending(false);
        system.fixedUpdate(STEP);
        expect([Velocity.x[player.eid], Velocity.y[player.eid], Velocity.z[player.eid]]).toEqual([7, -3, 9]);
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position).toEqual([0, 0, 40]);
      } finally {
        player.physics.dispose();
      }
    });

    it('keeps an actually forced-out passenger frozen on foot after finishExit restores task enablement', async () => {
      const player = await groundedPlayer();
      try {
        const cfg = config('play');
        const input = new KeyboardSource(keys('KeyW'), cfg.controls);
        let permitted = false;
        const controller = new CharacterControllerSystem(
          player.world,
          player.physics,
          input,
          cfg,
          player.controller,
          CAMERA,
        );
        controller.configureControlPermission(() => permitted);
        const hull = {
          boxes: [{ max: [1, 2, 0.5] as Vec3, min: [-1, -2, -0.5] as Vec3 }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        };
        const chassis = player.physics.createDynamicVehicle([5, 0, 1.2], 0, hull, 1500, [], [1, 2, 0.5]);
        player.physics.setVehicleExternallyDriven(chassis.body, true);
        let following: null | Object3D = null;
        const vehicle: EnterableVehicle = {
          ...chassis,
          controlsEnabled: () => permitted,
          doors: [],
          halfExtents: [1, 2, 0.5],
          handling: { brakeDecel: 9, engineAccel: 20, mass: 1500, maxVelocity: 160, steeringLock: 30 },
          heading: 0,
          kind: 'car',
          object: new Object3D(),
          position: [5, 0, 1.2],
          rig: { setPedalCadence: () => undefined, setSteer: () => undefined } as unknown as VehicleRig,
          seatLocal: [-0.4, 0, -0.16],
          wheels: [],
        };
        const enter = new EnterVehicleSystem(
          input,
          () => player.physics.readBody(RigidBody.handle[player.eid]).position,
          controller,
          (position, moveBody = true) => {
            if (moveBody) player.physics.teleport(RigidBody.handle[player.eid], position);
          },
          {
            faceTo: (): undefined => undefined,
            setScripted: (): undefined => undefined,
          } as unknown as CharacterAnimationSystem,
          () => undefined,
          (object) => {
            following = object;
          },
          cfg,
          player.physics,
          RigidBody.collider[player.eid],
          new Logger({ emit: (): undefined => undefined }, { showLogs: false }),
        );
        enter.add(vehicle);
        enter.forceSeat(vehicle, true);
        enter.requestExit(); // authoritative RPC71 path while the player remains script-frozen
        enter.fixedUpdate(STEP);
        enter.update(1);
        enter.fixedUpdate(2);
        expect(enter.isBusy()).toBe(false);
        expect(following).toBeNull();
        const exited = player.physics.readBody(RigidBody.handle[player.eid]).position;
        for (let i = 0; i < 60; i++) {
          controller.fixedUpdate(STEP);
          player.physics.step(STEP);
        }
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position).toEqual(exited);
        permitted = true;
        for (let i = 0; i < 45; i++) {
          controller.fixedUpdate(STEP);
          player.physics.step(STEP);
        }
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position[1]).toBeGreaterThan(exited[1] + 0.5);
      } finally {
        player.physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('resumes an eligible automatic path without resetting it when script permission returns', async () => {
      const player = await groundedPlayer();
      try {
        addComponent(player.world, player.eid, Transform);
        Transform.x[player.eid] = 0;
        Transform.y[player.eid] = 0;
        Transform.z[player.eid] = 1.4;
        const cfg = config('play');
        let permitted = false;
        const system = new CharacterControllerSystem(
          player.world,
          player.physics,
          new KeyboardSource(keys('KeyA'), cfg.controls),
          cfg,
          player.controller,
          CAMERA,
        );
        system.configureControlPermission(() => permitted);
        system.runPath([[0, 6, 1.4]]);
        for (let i = 0; i < 30; i++) {
          system.fixedUpdate(STEP);
          player.physics.step(STEP);
        }
        expect(player.physics.readBody(RigidBody.handle[player.eid]).position[1]).toBe(0);
        permitted = true;
        for (let i = 0; i < 30; i++) {
          system.fixedUpdate(STEP);
          player.physics.step(STEP);
        }
        const resumed = player.physics.readBody(RigidBody.handle[player.eid]).position;
        expect(Math.abs(resumed[0])).toBeLessThan(0.05);
        expect(resumed[1]).toBeGreaterThan(0.5);
        expect(system.arrived).toBe(false);
      } finally {
        player.physics.dispose();
      }
    });
  });
});
