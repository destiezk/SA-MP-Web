import { PerspectiveCamera } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { Action, InputState } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponShotEvent } from './hit-events';
import type { WeaponCombatContext } from './passenger-combat';

import { EventBus } from '../events/event-bus';
import { driverControls, driverDriveByKeys } from '../plugins/mp/local-player-sync';
import { driveByAim } from './driveby-aim';
import { passengerCombatContext } from './passenger-combat';
import { loadWeaponIndex } from './weapon-info';
import { type WeaponPhysicsRay, WeaponSystem } from './weapon-system';

const CAR: Vec3 = [100, 200, 10];

function driverContext(role: 'driver' | 'passenger' = 'driver', direction: Vec3 = [-1, 0, 0]): WeaponCombatContext {
  return passengerCombatContext({
    direction,
    enabled: true,
    excludedTargetIds: [5],
    generation: 1,
    origin: [CAR[0] - 0.6, CAR[1], CAR[2] + 0.4],
    phase: 'seated',
    role,
    seat: role === 'driver' ? 0 : 1,
    side: 'left',
    vehicleId: 9,
    weaponName: 'MP5',
  });
}

function fixture(
  context: WeaponCombatContext,
  weapon = 'MP5',
): {
  held: Set<Action>;
  shots: WeaponShotEvent[];
  step(): void;
  system: WeaponSystem;
} {
  const held = new Set<Action>();
  const input: InputState = {
    consumeLook: () => ({ x: 0, y: 0 }),
    consumeZoom: () => 0,
    isActive: (action) => held.has(action),
    move: () => ({ x: 0, y: 0 }),
  };
  let now = 0;
  const system = new WeaponSystem({
    camera: new PerspectiveCamera(),
    config: { gameState: 'play' } as Config,
    events: new EventBus(),
    input,
    now: (): number => now,
    physics: { raycast: vi.fn<WeaponPhysicsRay['raycast']>(() => null) },
    playerBody: 99,
    random: (): number => 0,
    weapons: new Map(loadWeaponIndex(null)),
  });
  system.grant(weapon, 60);
  system.configureCombatContext(() => context);
  const shots: WeaponShotEvent[] = [];
  system.hits.on('weaponShot', (event): void => {
    shots.push(event);
  });
  system.update();

  return {
    held,
    shots,
    step: (): void => {
      now += 1000;
      system.update();
    },
    system,
  };
}

describe('driver drive-by through WeaponSystem and packet 200 keys', () => {
  describe('negative cases', () => {
    it('does not shoot or report fire without the occupant context', () => {
      const f = fixture({ kind: 'blocked' });
      f.held.add('aim');
      f.held.add('fire');
      f.step();
      expect(f.shots).toHaveLength(0);
      expect(driverDriveByKeys(f.system.controlIntent(), false)).toBe(0);
    });

    it('does not report KEY_FIRE for a non-driveby context even when fire is held', () => {
      expect(driverDriveByKeys({ fire: true }, false)).toBe(0);
    });

    it('does not report KEY_FIRE while the fire button is released', () => {
      const f = fixture(driverContext());
      f.held.add('aim');
      f.step();
      expect(driverDriveByKeys(f.system.controlIntent(), true)).toBe(0);
    });

    it('blocks a driver holding a weapon without a drive-by slot', () => {
      const context = passengerCombatContext({
        direction: [-1, 0, 0],
        enabled: true,
        excludedTargetIds: [],
        generation: 1,
        origin: [1, 2, 3],
        phase: 'seated',
        role: 'driver',
        seat: 0,
        side: 'left',
        vehicleId: 9,
        weaponName: 'DESERT_EAGLE',
      });
      expect(context).toEqual({ kind: 'blocked' });
    });
  });

  describe('positive cases', () => {
    it('shoots from the car origin along the aim direction and reports KEY_FIRE with steering untouched', () => {
      const aim = driveByAim({ aiming: true, fixed: [-1, 0, 0], freeAim: true, look: [-1, 0.5, 0] });
      const f = fixture(driverContext('driver', aim.direction!));
      f.held.add('aim');
      f.held.add('fire');
      f.step();
      expect(f.shots).toHaveLength(1);
      const [shot] = f.shots;
      expect(Math.hypot(shot.origin[0] - CAR[0], shot.origin[1] - CAR[1], shot.origin[2] - CAR[2])).toBeLessThan(3.5);
      expect(Math.hypot(...[0, 1, 2].map((i) => shot.origin[i] - CAR[i]))).toBeGreaterThan(0.3);
      expect(shot.dir[1]).toBeGreaterThan(0.3); // free aim, not the fixed barrel
      const steering = driverControls({
        enabled: true,
        exit: false,
        handbrake: false,
        horn: false,
        lean: 0,
        steerInput: -1,
        throttle: 1,
      });
      const keys = steering.keys | driverDriveByKeys(f.system.controlIntent(), true);
      expect(keys).toBe(8 | 4);
      expect(steering.leftRight).toBe(0xff80);
    });
  });
});
