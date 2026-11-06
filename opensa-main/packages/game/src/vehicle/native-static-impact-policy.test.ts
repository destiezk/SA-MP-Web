import { describe, expect, it } from 'vitest';

import type {
  NativeStaticImpactContact,
  NativeStaticImpactMotion,
  NativeStaticImpactOwner,
} from './native-static-impact-policy';

import { evaluateNativeStaticImpact, nativePlayerCollisionHealth } from './native-static-impact-policy';

interface Fixture {
  contacts: NativeStaticImpactContact[];
  motion: NativeStaticImpactMotion;
  owner: NativeStaticImpactOwner;
}

/** Source Sultan mass/turn-mass/COM/raw multiplier; central incoming10m/s contact. */
function fixture(): Fixture {
  return {
    contacts: [
      {
        body: 0,
        chassisCollider: 11,
        fixedStep: 7,
        normalIntoBody: [-1, 0, 0],
        obstacle: {
          authored: true,
          body: 2,
          bodyType: 'fixed',
          collider: 22,
          kind: 'building',
          response: 'hard',
          sensor: false,
        },
        ownershipGeneration: 3,
        point: [0, 0.1, -0.1],
      },
    ],
    motion: {
      actualWorldCom: [0, 0.1, -0.1],
      angularVelocity: [0, 0, 0],
      body: 0,
      fixedStep: 7,
      linearVelocity: [10, 0, 0],
      ownershipGeneration: 3,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      seconds: 1 / 60,
    },
    owner: {
      authoredChassis: true,
      body: 0,
      canBeDamaged: true,
      collisionProof: false,
      externallyDriven: false,
      handling: { centerOfMass: [0, 0.1, -0.1], collisionDamageMultiplier: 0.6, mass: 1400, turnMass: 3400 },
      nativeBranch: 'ordinary-player-automobile',
      ownershipGeneration: 3,
      role: 'driver',
      wrecked: false,
    },
  };
}

function freeze(value: object): void {
  for (const child of Object.values(value) as unknown[]) if (child !== null && typeof child === 'object') freeze(child);
  Object.freeze(value);
}

function run(f: Fixture, health = 1000): ReturnType<typeof evaluateNativeStaticImpact> {
  return evaluateNativeStaticImpact(f.owner, f.motion, f.contacts, health);
}

describe('native static authored impact policy', () => {
  describe('negative cases', () => {
    it.each(['passenger', 'remote', 'unoccupied'] as const)('never grants %s collision damage authority', (role) => {
      const f = fixture();
      f.owner.role = role;
      expect(run(f)).toBeNull();
    });

    it('rejects external, unauthored, special, proof, invulnerable and wrecked cars', () => {
      const changes: Partial<NativeStaticImpactOwner>[] = [
        { externallyDriven: true },
        { authoredChassis: false },
        { nativeBranch: 'unsupported' },
        { collisionProof: true },
        { canBeDamaged: false },
        { wrecked: true },
      ];
      for (const change of changes) {
        const f = fixture();
        Object.assign(f.owner, change);
        expect(run(f)).toBeNull();
      }
    });

    it('requires current matched body, ownership generation and fixed-step evidence', () => {
      for (const change of [{ body: 1 }, { ownershipGeneration: 4 }, { fixedStep: 8 }]) {
        const f = fixture();
        Object.assign(f.contacts[0], change);
        expect(run(f)).toBeNull();
      }
      for (const change of [
        { body: 1 },
        { ownershipGeneration: 4 },
        { fixedStep: NaN },
        { seconds: 0 },
        { seconds: Infinity },
      ]) {
        const f = fixture();
        Object.assign(f.motion, change);
        expect(run(f)).toBeNull();
      }
      expect(run({ ...fixture(), contacts: [] })).toBeNull();
    });

    it('rejects moving, sensor, soft, unauthored or unclassified obstacles and self-contact', () => {
      const changes: Partial<NativeStaticImpactContact['obstacle']>[] = [
        { bodyType: 'dynamic' },
        { bodyType: 'kinematic' },
        { sensor: true },
        { response: 'soft' },
        { authored: false },
        { kind: 'unsupported' },
        { body: 0 },
        { collider: 11 },
        { collider: NaN },
      ];
      for (const change of changes) {
        const f = fixture();
        Object.assign(f.contacts[0].obstacle, change);
        expect(run(f)).toBeNull();
      }
    });

    it('rejects a momentarily resting movable object independently of its current zero velocity', () => {
      for (const bodyType of ['dynamic', 'kinematic'] as const) {
        const f = fixture();
        const resting = {
          ...f.contacts[0].obstacle,
          bodyType,
          kind: 'object' as const,
          linearVelocity: [0, 0, 0] as const,
        };
        f.contacts[0].obstacle = resting;
        expect(run(f)).toBeNull();
      }
      const fixed = fixture();
      fixed.contacts[0].obstacle.kind = 'object';
      expect(run(fixed)!.calculatedLoss).toBeGreaterThan(0);
    });

    it('requires actual finite pre-step motion and unit contact normals/quaternion', () => {
      for (const normal of [
        [0, 0, 0],
        [-2, 0, 0],
        [NaN, 0, 0],
      ] as const) {
        const f = fixture();
        f.contacts[0].normalIntoBody = normal;
        expect(run(f)).toBeNull();
      }
      for (const key of ['position', 'actualWorldCom', 'linearVelocity', 'angularVelocity'] as const) {
        const f = fixture();
        f.motion[key] = [Infinity, 0, 0];
        expect(run(f)).toBeNull();
      }
      const badRotation = fixture();
      badRotation.motion.rotation = [0, 0, 0, 2];
      expect(run(badRotation)).toBeNull();
      const badPoint = fixture();
      badPoint.contacts[0].point = [0, NaN, 0];
      expect(run(badPoint)).toBeNull();
    });

    it('refuses finite inputs whose intermediate point/mass arithmetic overflows', () => {
      const f = fixture();
      f.contacts[0].point = [Number.MAX_VALUE, Number.MAX_VALUE, 0];
      f.motion.angularVelocity = [0, 0, Number.MAX_VALUE];
      expect(run(f)).toBeNull();
      const underflow = fixture();
      underflow.owner.handling!.mass = Number.MIN_VALUE;
      expect(run(underflow)).toBeNull();
    });

    it('leaves missing or invalid source handling unsupported rather than applying a driving fallback', () => {
      const missing = fixture();
      missing.owner.handling = null;
      expect(run(missing)).toBeNull();
      for (const change of [
        { mass: 0 },
        { mass: NaN },
        { turnMass: 0 },
        { turnMass: Infinity },
        { collisionDamageMultiplier: -1 },
        { collisionDamageMultiplier: NaN },
        { centerOfMass: [NaN, 0, 0] as const },
      ]) {
        const f = fixture();
        Object.assign(f.owner.handling!, change);
        expect(run(f)).toBeNull();
      }
    });

    it('does not manufacture collision intensity from rest, tangential or separating motion', () => {
      for (const velocity of [
        [0, 0, 0],
        [0, 10, 0],
        [-10, 0, 0],
      ] as const) {
        const f = fixture();
        f.motion.linearVelocity = velocity;
        expect(run(f)).toMatchObject({ calculatedLoss: 0, healthAfter: 1000, intensity: 0 });
      }
    });

    it('exempts native upward building contacts using rotated chassis up and refuses the flipped branch', () => {
      const f = fixture();
      f.motion.rotation = [Math.sin(Math.PI / 8), 0, 0, Math.cos(Math.PI / 8)];
      f.motion.linearVelocity = [0, 0, -10];
      f.contacts[0].normalIntoBody = [0, 0, 1];
      expect(run(f)).toBeNull(); // dot(normal, carUp)=sqrt(0.5)>0.6
      const overturned = fixture();
      overturned.motion.rotation = [1, 0, 0, 0];
      expect(run(overturned)).toBeNull();
    });

    it('exempts the strongest upward building record before considering a weaker wall', () => {
      const f = fixture();
      const ground = structuredClone(f.contacts[0]);
      ground.normalIntoBody = [0, 0, 1];
      f.motion.linearVelocity = [10, 0, -20];
      f.contacts.push(ground);
      expect(run(f)).toBeNull();
    });

    it('preserves the first contact on equal intensities, including its building exemption', () => {
      const f = fixture();
      const ground = structuredClone(f.contacts[0]);
      ground.normalIntoBody = [0, 0, 1];
      f.motion.linearVelocity = [10, 0, -10];
      f.contacts.unshift(ground);
      expect(run(f)).toBeNull();
      f.contacts.reverse();
      expect(run(f)!.intensity).toBeCloseTo(294, 12);
    });

    it('rejects a vehicle-kind contact with a fixed bodyType and unclassified contacts outright', () => {
      const fixedVehicle = fixture();
      fixedVehicle.contacts[0].obstacle = { ...fixedVehicle.contacts[0].obstacle, bodyType: 'fixed', kind: 'vehicle' };
      expect(run(fixedVehicle)).toBeNull();
      const unclassified = fixture();
      unclassified.contacts[0].obstacle = { ...unclassified.contacts[0].obstacle, bodyType: 'dynamic', kind: 'unsupported' };
      expect(run(unclassified)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('uses the source ordinary static effective mass/elasticity/50 conversion, not Rapier force', () => {
      const f = fixture();
      const result = run(f)!;
      expect(result.intensity).toBeCloseTo(294, 12); //1.05*1400*10/50
      expect(result.calculatedLoss).toBeCloseTo(69.6, 12);
      expect(result.healthAfter).toBeCloseTo(930.4, 12);
      expect(result).toMatchObject({ body: 0, fixedStep: 7, ownershipGeneration: 3 });
    });

    it('uses actual Rapier COM for angular point speed and separate native COM for collision mass', () => {
      const f = fixture();
      f.motion.actualWorldCom = [0, -0.9, -0.1];
      f.motion.angularVelocity = [0, 0, 2];
      // Physical r=(0,1,0), so omega×r=(-2,0,0); native lever at this point remains zero.
      expect(run(f)).toMatchObject({ intensity: 235.2 });
      expect(run(f)!.calculatedLoss).toBeCloseTo(54.48, 12);
      f.contacts[0].point = [1, 0.1, -0.1];
      f.contacts[0].normalIntoBody = [0, -1, 0];
      f.motion.actualWorldCom = [1, 0.1, -0.1];
      f.motion.linearVelocity = [0, 10, 0];
      // No physical angular lever, but native lever=(1,0,0): M=1400*3400/(1400+3400).
      expect(run(f)!.intensity).toBeCloseTo(208.25, 12);
      expect(run(f)!.calculatedLoss).toBeCloseTo(47.55, 12);
    });

    it('transforms native handling COM by full pre-step rotation and translation', () => {
      const f = fixture();
      f.motion.position = [3, 5, 0];
      f.motion.rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
      f.motion.actualWorldCom = [2.9, 5, -0.1];
      f.contacts[0].point = [2.9, 5, -0.1];
      f.contacts[0].normalIntoBody = [1, 0, 0];
      f.motion.linearVelocity = [-10, 0, 0];
      expect(run(f)!.intensity).toBeCloseTo(294, 12);
    });

    it('applies the strict native0.6 building boundary without turning it into a generic ground filter', () => {
      const f = fixture();
      f.contacts[0].normalIntoBody = [0.8, 0, 0.6];
      f.motion.linearVelocity = [-8, 0, -6];
      expect(run(f)!.intensity).toBeCloseTo(294, 12);
      f.contacts[0].normalIntoBody = [0, 0, 1];
      f.motion.linearVelocity = [0, 0, -10];
      f.contacts[0].obstacle.kind = 'object';
      expect(run(f)!.intensity).toBeCloseTo(294, 12);
    });

    it('takes one maximum per body/step despite duplicate contacts and damages a later incoming impact without a cooldown', () => {
      const f = fixture();
      const offset = structuredClone(f.contacts[0]);
      offset.point = [0, 1.1, -0.1];
      f.contacts.push(offset, structuredClone(f.contacts[0]));
      const wrongOwner = structuredClone(f.contacts[0]);
      wrongOwner.ownershipGeneration = 2;
      f.contacts.push(wrongOwner);
      const first = run(f)!;
      expect(first.intensity).toBeCloseTo(294, 12);
      expect(first.calculatedLoss).toBeCloseTo(69.6, 12);
      f.motion.fixedStep = 8;
      for (const contact of f.contacts) contact.fixedStep = 8;
      const next = run(f, first.healthAfter)!;
      expect(next.healthAfter).toBeCloseTo(860.8, 12);
      // seconds is evidence validity only; no guessed N*dt conversion appears in this policy.
      f.motion.seconds = 1 / 120;
      expect(run(f, first.healthAfter)).toEqual(next);
    });

    it('accepts generation-encoded fractional Rapier handles and leaves all input/health ownership with the caller', () => {
      const f = fixture();
      f.owner.body = f.motion.body = f.contacts[0].body = Number.MIN_VALUE;
      const before = structuredClone(f);
      freeze(f);
      expect(run(f)!.healthAfter).toBeCloseTo(930.4, 12);
      expect(f).toEqual(before);
      expect(run(f, 800)!.healthAfter).toBeCloseTo(730.4, 12); // authoritative repair/replacement, no internal health copy
    });

    it('treats a movable vehicle contact with the same self-only intensity as an equal fixed contact', () => {
      // CPhysical::ApplyCollision (Physical.cpp:1000-1012): this body's speed,
      // mass and elasticity only — the obstacle's mass/velocity never enter.
      const kinematic = fixture();
      kinematic.contacts[0].obstacle = { ...kinematic.contacts[0].obstacle, bodyType: 'kinematic', kind: 'vehicle' };
      expect(run(kinematic)).toMatchObject({ intensity: 294, obstacleKind: 'vehicle' });
      expect(run(kinematic)!.healthAfter).toBeCloseTo(930.4, 12);
      const dynamicTwin = fixture();
      dynamicTwin.contacts[0].obstacle = { ...dynamicTwin.contacts[0].obstacle, bodyType: 'dynamic', kind: 'vehicle' };
      expect(run(dynamicTwin)!.intensity).toBeCloseTo(294, 12);
    });

    it('keeps the upward exemption building-only: an upward vehicle record still damages', () => {
      const f = fixture();
      f.motion.linearVelocity = [0, 0, -10];
      f.contacts[0].normalIntoBody = [0, 0, 1];
      f.contacts[0].obstacle = { ...f.contacts[0].obstacle, bodyType: 'kinematic', kind: 'vehicle' };
      expect(run(f)!.intensity).toBeCloseTo(294, 12);
    });

    it('applies max-selection then the building exemption across mixed building/vehicle batches', () => {
      const f = fixture();
      const ground = structuredClone(f.contacts[0]);
      ground.normalIntoBody = [0, 0, 1];
      const vehicle = structuredClone(f.contacts[0]);
      vehicle.normalIntoBody = [0, 0, 1];
      vehicle.obstacle = { ...vehicle.obstacle, bodyType: 'kinematic', kind: 'vehicle' };
      f.motion.linearVelocity = [0, 0, -20];
      // The strong record is the exempt upward building: the whole batch stays refused.
      ground.point = [0, 0.1, -0.1];
      ground.chassisCollider = 11;
      vehicle.point = [0, 3, -0.1];
      vehicle.chassisCollider = 12;
      f.contacts = [ground, vehicle];
      expect(run(f)).toBeNull();
      // Reversed strengths: the vehicle record wins the maximum and takes the damage.
      vehicle.point = [0, 0.1, -0.1];
      vehicle.chassisCollider = 11;
      ground.point = [0, 3, -0.1];
      ground.chassisCollider = 12;
      f.contacts = [ground, vehicle];
      const result = run(f)!;
      expect(result.intensity).toBeCloseTo(588, 6); // 1.05*1400*20/50 at a zero lever
      expect(result.obstacleKind).toBe('vehicle');
    });
  });
});

describe('proven ordinary player collision HP arithmetic', () => {
  describe('negative cases', () => {
    it('does nothing exactly at or below the strict mass threshold and with zero source damage multiplier', () => {
      const threshold = (1400 / 1500) * 25;
      for (const intensity of [0, threshold / 2, threshold]) {
        expect(nativePlayerCollisionHealth(1000, intensity, 1400, 0.6)).toEqual({
          calculatedLoss: 0,
          healthAfter: 1000,
        });
      }
      expect(nativePlayerCollisionHealth(0, 1000, 1400, 0)).toEqual({ calculatedLoss: 0, healthAfter: 0 });
    });

    it('rejects invalid/out-of-domain inputs and nonfinite arithmetic without replacing them with constants', () => {
      for (const args of [
        [NaN, 280, 1400, 0.6],
        [-1, 280, 1400, 0.6],
        [65536, 280, 1400, 0.6],
        [1000, Infinity, 1400, 0.6],
        [1000, -1, 1400, 0.6],
        [1000, 280, 0, 0.6],
        [1000, 280, 1400, -1],
        [1000, Number.MAX_VALUE, 1400, Number.MAX_VALUE],
      ] as const)
        expect(nativePlayerCollisionHealth(args[0], args[1], args[2], args[3])).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('converts the raw handling multiplier once and preserves collision damage through the burn threshold', () => {
      expect(nativePlayerCollisionHealth(1000, 280, 1400, 0.6)).toEqual({ calculatedLoss: 66, healthAfter: 934 });
      const low = nativePlayerCollisionHealth(255, 280, 1400, 0.6)!;
      expect(low.healthAfter).toBe(189);
      expect(nativePlayerCollisionHealth(1000, 240, 1200, 0.4)!.calculatedLoss).toBeCloseTo(44, 12);
    });

    it('replaces crossing-zero with1 only when uint16(previous health)>0, without inventing death or explosion', () => {
      expect(nativePlayerCollisionHealth(10, 280, 1400, 0.6)).toEqual({ calculatedLoss: 66, healthAfter: 1 });
      expect(nativePlayerCollisionHealth(1.1, 280, 1400, 0.6)!.healthAfter).toBe(1);
      expect(nativePlayerCollisionHealth(0.75, 280, 1400, 0.6)!.healthAfter).toBe(-65.25);
      expect(nativePlayerCollisionHealth(0, 280, 1400, 0.6)!.healthAfter).toBe(-66);
      expect(nativePlayerCollisionHealth(65535.5, 1e7, 1400, 0.6)!.healthAfter).toBe(1);
    });
  });
});
