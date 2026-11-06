import type { RemoteVehicleSync } from '@samp-web/mp-sync/incoming-vehicle.js';

import { Group, Object3D, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import type { RemoteVehicleBody } from './remote-vehicle';

import { RemoteVehicleEntity } from './remote-vehicle';

const KEY_ACCELERATE = 8;

function bodyOf(names: readonly string[], model?: string): RemoteVehicleBody & { nodes: Map<string, Object3D> } {
  const object = new Group();
  const nodes = new Map<string, Object3D>();
  for (const name of names) {
    const node = new Object3D();
    node.name = name;
    object.add(node);
    nodes.set(name, node);
  }

  return {
    despawn: () => undefined,
    hold: () => undefined,
    ...(model === undefined ? {} : { model }),
    nodes,
    object,
    seatLocal: [-0.4, 0, 0],
  };
}

function syncOf(overrides: Partial<RemoteVehicleSync> = {}): RemoteVehicleSync {
  return {
    AdditionalKeyWeapon: 0,
    Health: 1000,
    HasTrailer: false,
    HydraThrustAngle: 0,
    Keys: 0,
    LandingGear: 0,
    LeftRight: 0,
    PlayerHealthArmour: { x: 100, y: 0 },
    PlayerID: 3,
    Position: { x: 1, y: 2, z: 3 },
    Rotation: { w: 1, x: 0, y: 0, z: 0 },
    Siren: 0,
    TrailerID: 0,
    UpDown: 0,
    VehicleID: 4,
    Velocity: { x: 0, y: 0, z: 0 },
    ...overrides,
  };
}

/** Run `seconds` of 50 Hz frames; a driver sync lands every 100 ms while `sync` is given. */
function run(entity: RemoteVehicleEntity, from: number, seconds: number, sync?: RemoteVehicleSync): number {
  let now = from;
  for (let frame = 0; frame < seconds * 50; frame += 1) {
    if (sync !== undefined && frame % 5 === 0) entity.applySync(sync, now);
    now += 20;
    entity.update(now);
  }

  return now;
}

const rotation = (node: Object3D | undefined): number => node?.quaternion.angleTo(new Quaternion()) ?? 0;

describe('RemoteVehicleEntity aircraft presentation', () => {
  describe('negative cases', () => {
    it('does not animate a car body or a body without a model name', () => {
      const entity = new RemoteVehicleEntity(4);
      const car = bodyOf(['chassis', 'static_rotor'], undefined);
      entity.attach(car);
      run(entity, 1_000, 2, syncOf());
      expect(rotation(car.nodes.get('static_rotor'))).toBe(0);
    });

    it('keeps an unoccupied helicopter parked (no driver sync, rotor never starts)', () => {
      const entity = new RemoteVehicleEntity(4);
      const heli = bodyOf(['static_rotor', 'moving_rotor'], 'maverick');
      entity.attach(heli);
      run(entity, 1_000, 3);
      expect(rotation(heli.nodes.get('static_rotor'))).toBe(0);
    });

    it('spins the rotor down once the driver sync stops', () => {
      const entity = new RemoteVehicleEntity(4);
      const heli = bodyOf(['static_rotor'], 'cargobob');
      entity.attach(heli);
      const spunUp = run(entity, 1_000, 6, syncOf());
      const stopped = run(entity, spunUp, 12);
      const resting = heli.nodes.get('static_rotor')?.quaternion.clone() ?? new Quaternion();
      run(entity, stopped, 1);
      expect(resting.angleTo(heli.nodes.get('static_rotor')?.quaternion ?? new Quaternion())).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('spins a driven helicopter rotor up to full speed', () => {
      const entity = new RemoteVehicleEntity(4);
      const heli = bodyOf(['static_rotor', 'moving_rotor'], 'maverick');
      entity.attach(heli);
      run(entity, 1_000, 6, syncOf());
      expect(heli.nodes.get('moving_rotor')?.visible).toBe(false);
      const before = heli.nodes.get('static_rotor')?.quaternion.clone() ?? new Quaternion();
      run(entity, 7_000, 0.04, syncOf());
      expect(heli.nodes.get('static_rotor')?.quaternion.angleTo(before)).toBeGreaterThan(0.1);
    });

    it('flows end to end: the 200 stream moves the observer copy and spins its rotor frames', () => {
      const entity = new RemoteVehicleEntity(4);
      const heli = bodyOf(['static_rotor', 'static_rotor2', 'moving_rotor'], 'maverick');
      entity.attach(heli);
      const sync = syncOf({ Position: { x: 10, y: 20, z: 30 }, Velocity: { x: 0, y: 0, z: 0 } });
      run(entity, 1_000, 6, sync);
      expect(entity.wrapper.position.x).toBeCloseTo(10, 3);
      expect(entity.wrapper.position.y).toBeCloseTo(20, 3);
      expect(entity.wrapper.position.z).toBeCloseTo(30, 3);
      const before = heli.nodes.get('static_rotor2')?.quaternion.clone() ?? new Quaternion();
      run(entity, 7_000, 0.04, sync);
      expect(heli.nodes.get('static_rotor2')?.quaternion.angleTo(before)).toBeGreaterThan(0.1);
    });

    it('powers the propeller harder on accelerate than at idle', () => {
      const idle = new RemoteVehicleEntity(4);
      const full = new RemoteVehicleEntity(5);
      const idleBody = bodyOf(['static_prop'], 'rustler');
      const fullBody = bodyOf(['static_prop'], 'rustler');
      idle.attach(idleBody);
      full.attach(fullBody);
      run(idle, 1_000, 8, syncOf());
      run(full, 1_000, 8, syncOf({ Keys: KEY_ACCELERATE }));
      const speedOf = (entity: RemoteVehicleEntity, body: ReturnType<typeof bodyOf>): number => {
        const before = body.nodes.get('static_prop')?.quaternion.clone() ?? new Quaternion();
        run(entity, 9_000, 0.02, syncOf());

        return before.angleTo(body.nodes.get('static_prop')?.quaternion ?? new Quaternion());
      };
      expect(speedOf(full, fullBody)).not.toBeCloseTo(speedOf(idle, idleBody), 3);
    });

    it('folds the gear from the wire LandingGear bit on a Rustler', () => {
      const entity = new RemoteVehicleEntity(4);
      const plane = bodyOf(['static_prop', 'gear_l', 'gear_r'], 'rustler');
      entity.attach(plane);
      run(entity, 1_000, 2, syncOf({ LandingGear: 1 }));
      expect(rotation(plane.nodes.get('gear_l'))).toBeCloseTo(1.48353, 3);
      run(entity, 3_000, 2, syncOf({ LandingGear: 0 }));
      expect(rotation(plane.nodes.get('gear_l'))).toBeCloseTo(0, 3);
    });

    it('tilts the Hydra nozzles from HydraThrustAngle', () => {
      const entity = new RemoteVehicleEntity(4);
      const hydra = bodyOf(['wheel_lm_dummy', 'wheel_rm_dummy', 'gear_l', 'gear_r'], 'hydra');
      entity.attach(hydra);
      run(entity, 1_000, 1, syncOf({ HydraThrustAngle: 2500 }));
      expect(rotation(hydra.nodes.get('wheel_lm_dummy'))).toBeCloseTo(Math.PI / 4, 5);
    });
  });
});
