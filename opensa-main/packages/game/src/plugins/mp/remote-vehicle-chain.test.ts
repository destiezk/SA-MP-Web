import { Group, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import type { RemoteVehicle } from '@samp-web/client/samp-session.js';

import type { RemoteVehicleBody } from './remote-vehicle';

import { RemoteVehicleEntity } from './remote-vehicle';

const IDENTITY = { w: 1, x: 0, y: 0, z: 0 };

function streamIn(): RemoteVehicle {
  return {
    Angle: 0,
    BodyColour1: 0,
    BodyColour2: 0,
    Colour1: 0,
    Colour2: 0,
    DoorDamage: 0,
    Health: 1000,
    Interior: 0,
    LightDamage: 0,
    ModelID: 569,
    Mods: new Array<number>(14).fill(0),
    Paintjob: 0,
    PanelDamage: 0,
    Position: { x: 100, y: 200, z: 10 },
    Siren: 0,
    TyreDamage: 0,
    VehicleID: 7,
  };
}

function entity(): RemoteVehicleEntity {
  const e = new RemoteVehicleEntity(7);
  e.attach({ despawn: () => undefined, hold: () => undefined, model: 'freiflat', object: new Group(), seatLocal: [0, 0, 0] } as RemoteVehicleBody);
  e.applyStreamIn(streamIn(), 0);
  e.update(0);

  return e;
}

describe('rail carriage posed by the train chain', () => {
  describe('negative cases', () => {
    it('refuses a pose before the server seeded the vehicle', () => {
      const e = new RemoteVehicleEntity(7);
      expect(e.applyChainPose({ x: 1, y: 2, z: 3 }, IDENTITY, 0)).toBe(false);
      expect(e.isChainDriven()).toBe(false);
    });

    it('refuses a pose while a local twin claims the vehicle', () => {
      const e = entity();
      e.claim('driver');
      expect(e.applyChainPose({ x: 1, y: 2, z: 3 }, IDENTITY, 10)).toBe(false);
    });

    it('ignores later server sync and teleports while chain driven', () => {
      const e = entity();
      e.applyChainPose({ x: 1, y: 2, z: 3 }, IDENTITY, 10);
      e.applyPosition({ x: 900, y: 900, z: 900 }, 20);
      e.applyZAngle(90, 30);
      e.update(40);
      expect(e.wrapper.position.toArray()).toEqual([1, 2, 3]);
      expect(e.wrapper.quaternion.angleTo(new Quaternion())).toBeCloseTo(0);
    });
  });

  describe('positive cases', () => {
    it('shows the chain pose on the next update without interpolation lag', () => {
      const e = entity();
      expect(e.applyChainPose({ x: 10, y: 20, z: 30 }, IDENTITY, 100)).toBe(true);
      e.update(100);
      expect(e.wrapper.position.toArray()).toEqual([10, 20, 30]);
      expect(e.applyChainPose({ x: 11, y: 20, z: 30 }, IDENTITY, 116)).toBe(true);
      e.update(116);
      expect(e.wrapper.position.toArray()).toEqual([11, 20, 30]);
    });

    it('hands the vehicle back to server sync after the chain is released', () => {
      const e = entity();
      e.applyChainPose({ x: 10, y: 20, z: 30 }, IDENTITY, 100);
      e.releaseChainPose();
      expect(e.isChainDriven()).toBe(false);
      e.applyPosition({ x: 5, y: 6, z: 7 }, 200);
      e.update(200);
      expect(e.wrapper.position.toArray()).toEqual([5, 6, 7]);
    });
  });
});
