import { Euler, Group, PerspectiveCamera, Quaternion } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { System } from '../core/system';
import type { Game } from '../game';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';

import { Velocity } from '../ecs/components';
import { CombinedInput, type InputState, Keyboard } from '../input';
import { type CharacterContext, setupCharacter } from './setup-character';

const STEP = 1 / 60;

async function character(spawn: Vec3 = [0, 0, 100]): Promise<CharacterContext & { tick(): void }> {
  vi.spyOn(Keyboard.prototype, 'start').mockImplementation(() => undefined);
  const root = new Group();
  const input = new CombinedInput();
  const systems: System[] = [];
  // The host seam needs no renderer; only these configuration fields are read by character setup/movement.
  const config: Pick<Config, 'controls' | 'gameState' | 'movement'> = {
    controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' },
    gameState: 'play',
    movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 6, runSpeed: 26, walkSpeed: 10 },
  };
  const game = {
    addInputSource: (source: InputState): void => input.add(source),
    addSystem: (system: System): void => {
      systems.push(system);
    },
    getCamera: (): PerspectiveCamera => new PerspectiveCamera(),
    getConfig: (): Config => config as Config,
    getEntityRoot: (): Group => root,
    getInput: (): InputState => input,
    setFollowTarget: (): void => undefined,
  } as unknown as Game;
  const context = await setupCharacter(game, new Group(), spawn, { halfExtents: [0.3, 0.3, 0.9] });

  return {
    ...context,
    tick: (): void => {
      for (const system of systems) system.fixedUpdate?.(STEP);
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe('character physical placement', () => {
  describe('negative cases', () => {
    it('leaves physical pose and motion unchanged for a visual-only seat placement', async () => {
      const player = await character([0, 0, 5]);
      try {
        Velocity.x[player.playerEid] = 1;
        Velocity.y[player.playerEid] = 2;
        Velocity.z[player.playerEid] = -3;
        Velocity.grounded[player.playerEid] = 1;
        player.physics.moveCharacter(
          player.physics.createCharacterController(),
          player.bodyHandle,
          player.playerCollider,
          [STEP, 2 * STEP, -3 * STEP],
        );
        player.physics.step(STEP);
        const bodyBefore = player.physics.readBody(player.bodyHandle).position;
        const velocityBefore = player.physics.getLinvel(player.bodyHandle);
        expect(velocityBefore[0]).toBeCloseTo(1);
        player.placePlayer([20, 30, 40], false);
        expect(player.viewOf()).toEqual([20, 30, 40]);
        expect(player.physics.readBody(player.bodyHandle).position).toEqual(bodyBefore);
        expect([Velocity.x[player.playerEid], Velocity.y[player.playerEid], Velocity.z[player.playerEid]]).toEqual([
          1, 2, -3,
        ]);
        expect(Velocity.grounded[player.playerEid]).toBe(1);
        expect(player.physics.getLinvel(player.bodyHandle)).toEqual(velocityBefore);
      } finally {
        player.physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('clears grounded, jump and horizontal momentum on physical teleport', async () => {
      const player = await character();
      try {
        Velocity.x[player.playerEid] = 12;
        Velocity.y[player.playerEid] = -8;
        Velocity.z[player.playerEid] = 6;
        Velocity.grounded[player.playerEid] = 1;
        player.physics.moveCharacter(
          player.physics.createCharacterController(),
          player.bodyHandle,
          player.playerCollider,
          [12 * STEP, -8 * STEP, 6 * STEP],
        );
        player.physics.step(STEP);
        expect(player.physics.getLinvel(player.bodyHandle)[0]).toBeCloseTo(12);
        const bodyHandle = player.bodyHandle;
        const colliderHandle = player.playerCollider;
        player.placePlayer([20, 30, 40]);
        expect(player.physics.readBody(player.bodyHandle).position).toEqual([20, 30, 40]);
        expect(player.viewOf()).toEqual([20, 30, 40]);
        expect([Velocity.x[player.playerEid], Velocity.y[player.playerEid], Velocity.z[player.playerEid]]).toEqual([
          0, 0, 0,
        ]);
        expect(Velocity.grounded[player.playerEid]).toBe(0);
        // Packet 207 can sample before another fixed step has run.
        expect(player.physics.getLinvel(player.bodyHandle)).toEqual([0, 0, 0]);
        expect(player.bodyHandle).toBe(bodyHandle);
        expect(player.playerCollider).toBe(colliderHandle);
        player.physics.step(STEP);
        expect(player.physics.getLinvel(player.bodyHandle)).toEqual([0, 0, 0]);
        expect(player.physics.readBody(player.bodyHandle).position).toEqual([20, 30, 40]);
        // The existing controller/collider continue to move the same body after resetting it.
        player.tick();
        expect(player.physics.readBody(player.bodyHandle).position[2]).toBeLessThan(40);
      } finally {
        player.physics.dispose();
      }
    });

    it('lands on a newly streamed thin addon floor after teleporting out of a long fall', async () => {
      const player = await character();
      const damage: number[] = [];
      player.controllerSystem.configureFalling((landing) => damage.push(landing.damage));
      try {
        for (let i = 0; i < 600; i++) player.tick();
        expect(player.controllerSystem.fallingSnapshot().active).toBe(true);
        expect(Velocity.z[player.playerEid]).toBeLessThan(-90);
        expect(player.physics.readBody(player.bodyHandle).position[2]).toBeLessThan(-300);
        const rotation = new Quaternion().setFromEuler(new Euler(0, Math.PI / 2, 0, 'ZXY'));
        // Actual model 19379 COL; destination is intentionally not indexed by a physics step yet.
        player.physics.createKinematicObjectCollider(
          {
            boxes: [{ max: [0.0859375, 4.8203125, 5.25], min: [-0.0859375, -4.8125, -5.25] }],
            indices: new Uint32Array(),
            spheres: [],
            vertices: new Float32Array(),
          },
          [2565, -1675, 35],
          [rotation.x, rotation.y, rotation.z, rotation.w],
        );
        player.placePlayer([2567, -1674, 36.3], true);
        expect(player.controllerSystem.fallingSnapshot().active).toBe(false);
        expect(Velocity.z[player.playerEid]).toBe(0);
        expect(damage.every((amount) => amount === 0)).toBe(true);
        player.tick();
        expect(player.physics.readBody(player.bodyHandle).position[2]).toBeGreaterThan(36.2);
        for (let i = 0; i < 90; i++) player.tick();
        const position = player.physics.readBody(player.bodyHandle).position;
        expect(position[0]).toBeCloseTo(2567, 3);
        expect(position[1]).toBeCloseTo(-1674, 3);
        expect(position[2]).toBeGreaterThan(35.98);
        expect(position[2]).toBeLessThan(36.06);
        expect(Velocity.grounded[player.playerEid]).toBe(1);
        expect(Velocity.z[player.playerEid]).toBe(0);
      } finally {
        player.physics.dispose();
      }
    });
  });
});
