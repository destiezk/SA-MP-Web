import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';

import type { GameEvents } from '../events/events.global';
import type { ColliderShape } from '../interfaces/collider.interface';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponHitEvent } from './hit-events';

import { EventBus } from '../events/event-bus';
import { KeyboardSource } from '../input';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { loadWeaponIndex } from './weapon-info';
import { WeaponSystem } from './weapon-system';

describe('actual weapon world-hit authored surface publication', () => {
  it.each([true, false])(
    'preserves actual ray metadata (tagged=%s) without bypassing the nearer world collision',
    async (tagged) => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const shape: ColliderShape = {
          boxes: [{ max: [1, 6, 1], min: [-1, 4, -1], ...(tagged ? { surface: { material: 44, piece: 7 } } : {}) }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        };
        const body = physics.createKinematicObjectCollider(shape, [0, 0, 0], [0, 0, 0, 1]);
        physics.step(1 / 60);
        const camera = new PerspectiveCamera();
        camera.lookAt(0, 0, -1);
        const config = {
          controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' },
          gameState: 'play',
        } as unknown as Config;
        const input = new KeyboardSource({ isDown: (key): boolean => key === 'ControlLeft' }, config.controls);
        const weapon = new WeaponSystem({
          camera,
          config,
          events: new EventBus<GameEvents>(),
          input,
          now: (): number => 0,
          physics,
          random: (): number => 0,
          weapons: loadWeaponIndex(null),
        });
        weapon.addHitTarget({ center: (): Vec3 => [0, 8, 0], halfExtents: [0.5, 0.5, 1], id: 1, kind: 'ped' });
        const hits: WeaponHitEvent[] = [];
        weapon.hits.on('weaponHit', (hit) => hits.push(hit));
        weapon.grant('PISTOL', 10);
        weapon.update();
        expect(hits).toHaveLength(1);
        expect(hits[0].hit.type).toBe('world');
        if (hits[0].hit.type !== 'world') throw new Error('Expected actual nearer carrying/world collision');
        expect(hits[0].hit.body).toBe(body);
        expect(hits[0].hit.point).toEqual([0, 4, 0]);
        expect(hits[0].hit.authored).toEqual(
          tagged ? { index: 0, kind: 'box', surface: { material: 44, piece: 7 } } : null,
        );
      } finally {
        physics.dispose();
      }
    },
  );
});
