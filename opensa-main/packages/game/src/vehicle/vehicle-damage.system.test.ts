import { Object3D } from 'three';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { Impact, PhysicsWorld } from '../physics/physics-world';
import type { VehiclePart } from './vehicle-part';

import { Logger } from '../diagnostics/logger';
import { VehicleDamageSystem } from './vehicle-damage.system';

const SILENT_LOGGER = new Logger({ emit: (): undefined => undefined }, { showLogs: false });
const STRONG = 300000; // STRONG_HIT
const CAR_BODY = 7;

/** A gate that never passes (random() >= every threshold) / always passes (0 < every threshold). */
const NEVER = (): number => 1;
const ALWAYS = (): number => 0;

/** A fake physics world: a queued impact list (drained by takeImpacts) and an identity car body. */
function fakePhysics(): { external: Set<number>; impacts: Impact[]; world: PhysicsWorld } {
  const impacts: Impact[] = [];
  const external = new Set<number>();
  const world = {
    isVehicleExternallyDriven: (body: number): boolean => external.has(body),
    readBody: (): { position: Vec3; quaternion: [number, number, number, number] } => ({
      position: [0, 0, 0],
      quaternion: [0, 0, 0, 1], // identity → world point == car-local point
    }),
    takeImpacts: (): Impact[] => impacts.splice(0, impacts.length),
  } as unknown as PhysicsWorld;

  return { external, impacts, world };
}

function impact(force: number, point: null | Vec3): Impact {
  return { bodyA: CAR_BODY, bodyB: null, force, point };
}

function part(name: string, position: Vec3): VehiclePart {
  return { dam: new Object3D(), name, ok: new Object3D(), pivot: new Object3D(), position };
}

describe('VehicleDamageSystem', () => {
  let physics: ReturnType<typeof fakePhysics>;
  let system: VehicleDamageSystem;
  let bonnet: VehiclePart;
  let boot: VehiclePart;
  let bumpFront: VehiclePart;
  let world: Object3D;
  let carObject: Object3D;

  beforeEach(() => {
    physics = fakePhysics();
    system = new VehicleDamageSystem(physics.world, SILENT_LOGGER);
    bonnet = part('bonnet', [0, 2, 0]); // front
    boot = part('boot', [0, -2, 0]); // rear
    bumpFront = part('bump_front', [0, 3, 0]); // front-most panel
    world = new Object3D();
    carObject = new Object3D();
    world.add(carObject);
    carObject.add(bonnet.pivot, boot.pivot, bumpFront.pivot);
    bonnet.dam.visible = false;
    boot.dam.visible = false;
    bumpFront.dam.visible = false;
    system.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
  });

  it('diagnostics report collision eligibility and ladder states without consuming randomness', () => {
    let rolls = 0;
    const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, () => {
      rolls += 1;

      return 1;
    });
    gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet] });
    physics.impacts.push(impact(STRONG - 1, [0, 2, 0]));
    gated.update(0.016);
    for (let i = 0; i < 3; i += 1) {
      physics.impacts.push(impact(STRONG, [0, 2, 0]));
      gated.update(0.016);
    }
    const snapshot = gated.snapshot(CAR_BODY)!;
    expect(snapshot.contacts.map((c) => [c.outcome, c.before, c.after])).toEqual([
      ['weak', null, null],
      ['processed', 'ok', 'damaged'],
      ['processed', 'damaged', 'openedDamaged'],
      ['processed', 'openedDamaged', 'openedDamaged'],
    ]);
    expect(snapshot.contacts[1]).toMatchObject({ force: STRONG, part: 'bonnet', point: [0, 2, 0] });
    expect(snapshot.states).toContainEqual({ name: 'bonnet', state: 'openedDamaged' });
    expect(rolls).toBe(1);
    snapshot.contacts[1].point![0] = 900;
    snapshot.states[0].state = 'ok';
    expect(gated.snapshot(CAR_BODY)!.contacts[1].point![0]).toBe(0);
    expect(gated.snapshot(CAR_BODY)!.states[0].state).toBe('openedDamaged');
    expect(rolls).toBe(1);
    expect(gated.snapshot(999)).toBeNull();
  });

  it('bounds retained diagnostics and forgets them with the vehicle', () => {
    for (let i = 0; i < 70; i += 1) physics.impacts.push(impact(i, [0, 2, 0]));
    system.update(0.016);
    expect(system.snapshot(CAR_BODY)!.contacts).toHaveLength(64);
    expect(system.snapshot(CAR_BODY)!.contacts[0].force).toBe(6);
    system.remove(CAR_BODY);
    expect(system.snapshot(CAR_BODY)).toBeNull();
  });

  describe('negative cases', () => {
    it('does not locally deform or detach an externally driven passenger chassis', () => {
      physics.external.add(CAR_BODY);
      for (let i = 0; i < 2; i += 1) {
        physics.impacts.push(impact(STRONG * 2, [0, 2, 0]));
        system.update(0.016);
      }
      expect(bonnet.ok.visible).toBe(true);
      expect(bonnet.dam.visible).toBe(false);
      expect(bonnet.pivot.parent).toBe(carObject);
    });

    it('ignores a weak impact (below the strong-hit threshold)', () => {
      physics.impacts.push(impact(STRONG - 1, [0, 2, 0]));
      system.update(0.016);
      expect(bonnet.ok.visible).toBe(true);
      expect(bonnet.dam.visible).toBe(false);
    });

    it('ignores an impact with no contact point', () => {
      physics.impacts.push(impact(STRONG * 2, null));
      system.update(0.016);
      expect(bonnet.dam.visible).toBe(false);
    });

    it('ignores an impact on a body it does not own', () => {
      physics.impacts.push({ bodyA: 999, bodyB: 998, force: STRONG * 2, point: [0, 2, 0] });
      system.update(0.016);
      expect(bonnet.dam.visible).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('deforms the part nearest the hit (swaps ok→dam)', () => {
      physics.impacts.push(impact(STRONG, [0, 2, 0])); // at the bonnet
      system.update(0.016);
      expect(bonnet.ok.visible).toBe(false);
      expect(bonnet.dam.visible).toBe(true);
      expect(boot.dam.visible).toBe(false); // the rear panel is untouched
    });

    it('walks a door up the native ladder before it pops (bonnet: damaged → openedDamaged → off)', () => {
      const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, ALWAYS); // the 1-in-8 gate always passes
      gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
      physics.impacts.push(impact(STRONG, [0, 2, 0]));
      gated.update(0.016); // damaged
      expect(bonnet.dam.visible).toBe(true);
      expect(bonnet.pivot.parent).toBe(carObject);
      physics.impacts.push(impact(STRONG, [0, 2, 0]));
      gated.update(0.016); // openedDamaged — still on the car (native keeps swinging it)
      expect(bonnet.dam.visible).toBe(true);
      expect(bonnet.pivot.parent).toBe(carObject);
      physics.impacts.push(impact(STRONG, [0, 2, 0]));
      gated.update(0.016); // missing — off
      expect(bonnet.pivot.parent).toBe(world);
    });

    it('a failing detach gate keeps an openedDamaged door attached (the native 1-in-8 roll)', () => {
      const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, NEVER);
      gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
      for (let i = 0; i < 5; i += 1) {
        physics.impacts.push(impact(STRONG, [0, 2, 0]));
        gated.update(0.016);
      }
      expect(bonnet.dam.visible).toBe(true);
      expect(bonnet.pivot.parent).toBe(carObject);
    });

    it('detaches a panel off its damaged state when the gate passes (native SetPanelDamage off-state)', () => {
      const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, ALWAYS);
      gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
      physics.impacts.push(impact(STRONG, [0, 3, 0])); // at the bumper
      gated.update(0.016); // damaged
      expect(bumpFront.dam.visible).toBe(true);
      expect(bumpFront.pivot.parent).toBe(carObject);
      physics.impacts.push(impact(STRONG, [0, 3, 0]));
      gated.update(0.016); // openedDamaged = off for panels
      expect(bumpFront.pivot.parent).toBe(world);
      expect(bonnet.pivot.parent).toBe(carObject); // the bonnet stays
    });

    it('changes a part state at most once per frame (deform XOR detach)', () => {
      // Two strong hits on the bonnet in one update: it should deform, not deform AND detach.
      physics.impacts.push(impact(STRONG, [0, 2, 0]), impact(STRONG, [0, 2, 0]));
      system.update(0.016);
      expect(bonnet.dam.visible).toBe(true);
      expect(bonnet.pivot.parent).toBe(carObject); // not detached this frame
    });

    it('removes a detached part once its fall time expires', () => {
      const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, ALWAYS);
      gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
      for (let i = 0; i < 3; i += 1) {
        physics.impacts.push(impact(STRONG, [0, 2, 0]));
        gated.update(0.016); // damaged → openedDamaged → off
      }
      gated.update(2); // past FALL_TTL
      expect(bonnet.pivot.parent).toBeNull();
    });
  });

  describe('applyWireAction (the RPC 106 route)', () => {
    describe('negative cases', () => {
      it('an unknown body answers false and touches nothing', () => {
        expect(system.applyWireAction(CAR_BODY + 1, 'bonnet', 'deform')).toBe(false);
        expect(bonnet.ok.visible).toBe(true);
        expect(bonnet.dam.visible).toBe(false);
      });

      it('a part the model does not carry answers false', () => {
        expect(system.applyWireAction(CAR_BODY, 'windscreen', 'detach')).toBe(false);
      });

      it('an already detached part answers false — the rig cannot re-attach it, so restore fails too', () => {
        expect(system.applyWireAction(CAR_BODY, 'bonnet', 'detach')).toBe(true);
        system.update(2); // past FALL_TTL (also drops the part from the vehicle)
        expect(system.applyWireAction(CAR_BODY, 'bonnet', 'restore')).toBe(false);
        expect(bonnet.ok.visible).toBe(true); // untouched
      });
    });

    describe('positive cases', () => {
      it('deform presents the _dam mesh and registers the part as damaged', () => {
        expect(system.applyWireAction(CAR_BODY, 'bonnet', 'deform')).toBe(true);
        expect(bonnet.ok.visible).toBe(false);
        expect(bonnet.dam.visible).toBe(true);
      });

      it('detach reparents the pivot into the world and starts the fall', () => {
        expect(system.applyWireAction(CAR_BODY, 'boot', 'detach')).toBe(true);
        system.update(0.016);
        expect(boot.pivot.parent).toBe(world); // knocked loose under the streaming root
        expect(system.applyWireAction(CAR_BODY, 'boot', 'deform')).toBe(false); // gone from the vehicle
      });

      it('restore clears a wire deform (the ok state swaps back)', () => {
        system.applyWireAction(CAR_BODY, 'bonnet', 'deform');
        expect(system.applyWireAction(CAR_BODY, 'bonnet', 'restore')).toBe(true);
        expect(bonnet.ok.visible).toBe(true);
        expect(bonnet.dam.visible).toBe(false);
      });

      it('a wire deform seeds the local machine: strong hits continue the native ladder, not a restart', () => {
        const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, ALWAYS);
        gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
        expect(gated.applyWireAction(CAR_BODY, 'bonnet', 'deform')).toBe(true); // wire: damaged
        physics.impacts.push(impact(STRONG, [0, 2, 0]));
        gated.update(0.016); // damaged → openedDamaged (seeded, not a fresh deform)
        expect(bonnet.dam.visible).toBe(true);
        expect(bonnet.pivot.parent).toBe(carObject);
        physics.impacts.push(impact(STRONG, [0, 2, 0]));
        gated.update(0.016); // openedDamaged → off
        expect(bonnet.pivot.parent).toBe(world);
      });

      it('a wire restore resets the machine: the next hit deforms again instead of advancing', () => {
        const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, ALWAYS);
        gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
        gated.applyWireAction(CAR_BODY, 'bonnet', 'deform');
        expect(gated.applyWireAction(CAR_BODY, 'bonnet', 'restore')).toBe(true);
        physics.impacts.push(impact(STRONG, [0, 2, 0]));
        gated.update(0.016); // ok → damaged
        expect(bonnet.dam.visible).toBe(true);
        expect(bonnet.pivot.parent).toBe(carObject);
      });

      it('a wire deform on a panel lets one qualifying hit tear it off (native panel off-state)', () => {
        const gated = new VehicleDamageSystem(physics.world, SILENT_LOGGER, ALWAYS);
        gated.add({ body: CAR_BODY, object: carObject, parts: [bonnet, boot, bumpFront] });
        expect(gated.applyWireAction(CAR_BODY, 'bump_front', 'deform')).toBe(true);
        physics.impacts.push(impact(STRONG, [0, 3, 0]));
        gated.update(0.016); // damaged → openedDamaged = off for panels
        expect(bumpFront.pivot.parent).toBe(world);
      });

      it('a detached part whose meshes were hidden keeps a visible mesh on its falling pivot', () => {
        // A wire 'missing' status presentation hides both meshes before the detach arrives.
        bonnet.ok.visible = false;
        bonnet.dam.visible = false;
        expect(system.applyWireAction(CAR_BODY, 'bonnet', 'detach')).toBe(true);
        expect(bonnet.dam.visible).toBe(true); // the component flies off visible
        expect(bonnet.pivot.parent).toBe(world);
      });
    });
  });
});
