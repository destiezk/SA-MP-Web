import type { LocalUnoccupiedVehicleState } from '@samp-web/client/samp-session.js';
import type { RemoteVehicle } from '@samp-web/client/samp-session.js';
import type { RemoteUnoccupiedSync } from '@samp-web/mp-sync/incoming-unoccupied.js';
import type { VehicleParams } from '@samp-web/netcode/index.js';

import { encodeUnoccupiedSync, fromWireBasis, quatFromZAngle } from '@samp-web/client/samp-session.js';
import { parseIncomingUnoccupiedSync } from '@samp-web/mp-sync/incoming-unoccupied.js';
import { Group, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { RemoteVehicleBody } from './remote-vehicle';

import { headingQuaternion, RemoteVehicleEntity } from './remote-vehicle';
import { DEFLATED_WHEEL_SCALE } from './vehicle-damage-status';

/** The yaw-90 heading (SA: 90° counter-clockwise about +Z) as a three quaternion. */
const YAW_90 = new Quaternion(0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4));

/** The server relay form: [PlayerID u16 prefix][client body] (no packet id). */
function relayBodyOf(state: LocalUnoccupiedVehicleState, playerId: number): Uint8Array {
  const body = encodeUnoccupiedSync(state);
  const relay = new Uint8Array(body.length + 2);
  relay[0] = playerId & 0xff;
  relay[1] = (playerId >> 8) & 0xff;
  relay.set(body, 2);

  return relay;
}

function streamInOf(overrides: Partial<RemoteVehicle> = {}): RemoteVehicle {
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
    ModelID: 405,
    Mods: new Array<number>(14).fill(0),
    Paintjob: 0,
    PanelDamage: 0,
    Position: { x: 1, y: 2, z: 3 },
    Siren: 0,
    TyreDamage: 0,
    VehicleID: 4,
    ...overrides,
  };
}

function unoccupiedOf(overrides: Partial<RemoteUnoccupiedSync> = {}): RemoteUnoccupiedSync {
  return {
    AngularVelocity: { x: 0, y: 0, z: 0 },
    Health: 1000,
    PlayerID: 3,
    Position: { x: 1, y: 2, z: 3 },
    Roll: { x: 1, y: 0, z: 0 },
    Rotation: { x: 0, y: 1, z: 0 },
    SeatID: 0,
    VehicleID: 9,
    Velocity: { x: 5, y: 0, z: 0 },
    ...overrides,
  };
}

describe('RemoteVehicleEntity unoccupied/trailer sync', () => {
  it('applies a rail seed once and never overwrites newer position or a claim', () => {
    const seed = { x: 10, y: 20, z: 30 };
    const rotation = { x: 0, y: 0, z: 0, w: 1 };
    const entity = new RemoteVehicleEntity(9);
    expect(entity.applyInitialRailPose(seed, rotation, 100)).toBe(false);
    entity.applyStreamIn(streamInOf(), 100);
    expect(entity.applyInitialRailPose(seed, rotation, 101)).toBe(true);
    expect(entity.applyInitialRailPose({ x: 99, y: 0, z: 0 }, rotation, 102)).toBe(false);
    entity.update(300);
    expect(entity.wrapper.position.toArray()).toEqual([10, 20, 30]);
    const moved = new RemoteVehicleEntity(10);
    moved.applyStreamIn(streamInOf(), 100);
    moved.applyPosition({ x: 50, y: 0, z: 0 }, 110);
    expect(moved.applyInitialRailPose(seed, rotation, 120)).toBe(false);
    const claimed = new RemoteVehicleEntity(11);
    claimed.applyStreamIn(streamInOf(), 100);
    claimed.claim();
    expect(claimed.applyInitialRailPose(seed, rotation, 120)).toBe(false);
  });
  describe('negative cases', () => {
    it('claimed vehicles ignore both relays (our own pushes never come back)', () => {
      const root = new Group();
      const entity = new RemoteVehicleEntity(9);
      root.add(entity.wrapper);
      entity.claim();
      entity.applyUnoccupiedSync(unoccupiedOf({ Position: { x: 100, y: 0, z: 0 } }), 1000);
      entity.applyTrailerSync(
        {
          PlayerID: 3,
          Position: { x: 100, y: 0, z: 0 },
          Quat: { w: 1, x: 0, y: 0, z: 0 },
          TurnVelocity: { x: 0, y: 0, z: 0 },
          VehicleID: 9,
          Velocity: { x: 0, y: 0, z: 0 },
        },
        1000,
      );
      entity.update(1100);
      expect(entity.wrapper.position.x).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('the identity basis renders the identity orientation; yaw-90 renders yaw-90', () => {
      const root = new Group();
      const entity = new RemoteVehicleEntity(9);
      root.add(entity.wrapper);
      entity.applyUnoccupiedSync(unoccupiedOf(), 1000);
      entity.update(1100);
      expect(entity.wrapper.quaternion.angleTo(new Quaternion())).toBeCloseTo(0, 5);

      // Rows of a yaw-90 rotation: X' = (0,-1,0), Y' = (1,0,0). A fresh entity
      // (the snapshot buffer interpolates BETWEEN pushes — one push only).
      const yawed = new RemoteVehicleEntity(9);
      root.add(yawed.wrapper);
      yawed.applyUnoccupiedSync(unoccupiedOf({ Roll: { x: 0, y: -1, z: 0 }, Rotation: { x: 1, y: 0, z: 0 } }), 1000);
      yawed.update(1100);
      const axis = new Quaternion().setFromAxisAngle(new Group().up.set(0, 0, 1), Math.PI / 2);
      expect(yawed.wrapper.quaternion.angleTo(axis)).toBeCloseTo(0, 5);
    });

    it('roundtrip: our 209 basis -> relay parse -> session fromWireBasis -> the rendered quaternion is the driven one', () => {
      const root = new Group();
      const entity = new RemoteVehicleEntity(9);
      root.add(entity.wrapper);
      const driven = quatFromZAngle(50); // an arbitrary far-from-axis yaw (DEGREES on the session API)
      const relay = relayBodyOf(
        { position: { x: 5, y: 6, z: 7 }, rotation: driven, vehicleId: 9, velocity: { x: 3, y: 0, z: 0 } },
        3,
      );
      const parsed = parseIncomingUnoccupiedSync(relay);
      expect(parsed).not.toBeNull();
      // The session speaks STANDARD quaternions both ways: it conjugates outgoing rotations
      // (`toWireQuat`, oracle-verified 2026-10-16) and converts the arriving GTA-form basis back
      // at its emit point (`fromWireBasis`) — the renderer applies what arrives verbatim.
      const standard = fromWireBasis(parsed!.Roll, parsed!.Rotation);
      entity.applyUnoccupiedSync({ ...parsed!, Roll: standard.roll, Rotation: standard.rotation }, 1000);
      entity.update(1000); // fresh sample: this test verifies the rotation roundtrip, not motion
      expect(entity.wrapper.position).toMatchObject({ x: 5, y: 6, z: 7 });
      const expected = new Quaternion(driven.x, driven.y, driven.z, driven.w);
      // The basis rows ride as float32: `angleTo` (2·acos|q·q'|) turns their ~1e-8 unit-length
      // error into ~2.4e-4 rad, so the bound is the wire precision, not the reconstruction.
      expect(entity.wrapper.quaternion.angleTo(expected)).toBeLessThan(1e-3);
    });

    it('trailer sync applies the wire quaternion verbatim', () => {
      const root = new Group();
      const entity = new RemoteVehicleEntity(10);
      root.add(entity.wrapper);
      const quat = quatFromZAngle(2.2);
      entity.applyTrailerSync(
        {
          PlayerID: 3,
          Position: { x: -8, y: 4, z: 2 },
          Quat: { w: quat.w, x: quat.x, y: quat.y, z: quat.z },
          TurnVelocity: { x: 0, y: 0, z: 0 },
          VehicleID: 10,
          Velocity: { x: 0, y: 0, z: 0 },
        },
        1000,
      );
      entity.update(1100);
      expect(entity.wrapper.position).toMatchObject({ x: -8, y: 4, z: 2 });
      const expected = new Quaternion(quat.x, quat.y, quat.z, quat.w);
      expect(entity.wrapper.quaternion.angleTo(expected)).toBeCloseTo(0, 5);
    });
  });
});

describe('RemoteVehicleEntity stream-in heading', () => {
  it('reads RPC 164 Angle as DEGREES (the wire unit; 90° faces +X→-Y per SA heading)', () => {
    const entity = new RemoteVehicleEntity(4);
    const root = new Group();
    root.add(entity.wrapper);
    entity.applyStreamIn(streamInOf({ Angle: 90 }), 1000);
    entity.update(1000);
    expect(Math.abs(entity.wrapper.quaternion.dot(YAW_90))).toBeCloseTo(1, 5);
    expect(entity.wrapper.position.x).toBeCloseTo(1);
  });

  it('headingQuaternion: 0° faces +Y (identity), 90° is a quarter turn about +Z, 180° flips', () => {
    expect(headingQuaternion(0)).toMatchObject({ w: 1, x: 0, y: 0, z: 0 });
    const quarter = headingQuaternion(90);
    expect(Math.abs(new Quaternion(quarter.x, quarter.y, quarter.z, quarter.w).dot(YAW_90))).toBeCloseTo(1, 5);
    expect(Math.abs(headingQuaternion(180).z)).toBeCloseTo(1, 5);
  });
});

// ---------------------------------------------------------------------------
// M5-10 script vehicle state: teleports, health flags, verbatim params/plate/damage.
// ---------------------------------------------------------------------------

function paramsOf(): VehicleParams {
  return {
    alarm: 0,
    bonnet: 0,
    boot: 0,
    doorBackLeft: -1,
    doorBackRight: -1,
    doorDriver: -1,
    doorPassenger: -1,
    doors: 0,
    engine: 1,
    lights: 1,
    objective: 0,
    siren: 0,
    windowBackLeft: -1,
    windowBackRight: -1,
    windowDriver: -1,
    windowPassenger: -1,
  };
}

describe('RemoteVehicleEntity script state (M5-10)', () => {
  describe('negative cases', () => {
    it('a claimed vehicle ignores position/zAngle teleports but still records health and params', () => {
      const entity = new RemoteVehicleEntity(9);
      entity.claim();
      entity.applyPosition({ x: 50, y: 0, z: 0 }, 1000);
      entity.applyZAngle(90, 1000);
      entity.setHealth(100);
      entity.setParams(paramsOf());
      entity.update(1100);

      expect(entity.wrapper.position.x).toBe(0);
      expect(entity.wrapper.quaternion.w).toBe(1);
      expect(entity.healthOf()).toBe(100);
      expect(entity.paramsOf()).toEqual(paramsOf());
    });

    it('does not overwrite a received params update with an older pool seed or a repeated stream-in poll', () => {
      const entity = new RemoteVehicleEntity(4);
      const latest = { ...paramsOf(), doors: 1, engine: 0 };
      entity.setParams(latest);
      entity.applyStreamIn(streamInOf({ Params: paramsOf() }), 1000);
      expect(entity.paramsOf()).toEqual(latest);
      entity.setParams({ ...latest, doors: -1, engine: -1 });
      entity.applyStreamIn(streamInOf({ Params: paramsOf() }), 1100);
      expect(entity.paramsOf()).toMatchObject({ doors: -1, engine: -1 });
    });

    it('does not carry old params into a newly constructed entity with the same numeric vehicle ID', () => {
      const old = new RemoteVehicleEntity(4);
      old.applyStreamIn(streamInOf({ Params: { ...paramsOf(), doors: 1, engine: 0 } }), 1000);
      const replacement = new RemoteVehicleEntity(4);
      replacement.applyStreamIn(streamInOf(), 1200);
      expect(replacement.paramsOf()).toBeNull();
      expect(old.paramsOf()).toMatchObject({ doors: 1, engine: 0 });
    });

    it('health above the smoke threshold neither smokes nor wrecks; nothing is stored before the first RPC', () => {
      const entity = new RemoteVehicleEntity(9);

      expect(entity.healthOf()).toBe(1000);
      expect(entity.isSmoking()).toBe(false);
      expect(entity.isWrecked()).toBe(false);
      expect(entity.paramsOf()).toBeNull();
      expect(entity.plateOf()).toBeNull();
      expect(entity.damageStatusOf()).toBeNull();
      expect(entity.interiorOf()).toBe(0);
      expect(entity.removedComponentsOf().size).toBe(0);
      entity.setHealth(251);
      expect(entity.isSmoking()).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('seeds params received before entity creation and retains live updates across passenger claim/release', () => {
      const entity = new RemoteVehicleEntity(4);
      const received = { ...paramsOf(), doors: 1, engine: 0 };
      entity.applyStreamIn(streamInOf({ Params: received }), 1000);
      expect(entity.paramsOf()).toEqual(received);
      entity.claim('passenger');
      entity.setParams({ ...received, doors: 0, engine: 1 });
      entity.release(1100);
      expect(entity.paramsOf()).toMatchObject({ doors: 0, engine: 1 });
    });

    it('seeds pool params even if a received pose already made pose seeding unnecessary', () => {
      const entity = new RemoteVehicleEntity(4);
      entity.applyUnoccupiedSync(
        unoccupiedOf({ Position: { x: 80, y: 0, z: 2 }, Velocity: { x: 0, y: 0, z: 0 } }),
        900,
      );
      entity.applyStreamIn(streamInOf({ Params: { ...paramsOf(), doors: 1, engine: 0 } }), 1000);
      entity.update(1100);
      expect(entity.paramsOf()).toMatchObject({ doors: 1, engine: 0 });
      expect(entity.wrapper.position.x).toBe(80);
    });

    it('applyPosition jumps (no slide from the previous pose), keeps the heading and re-pins the body', () => {
      const entity = new RemoteVehicleEntity(9);
      const holds: number[] = [];
      entity.attach({
        despawn: (): void => undefined,
        hold: (position): void => {
          holds.push(position.x);
        },
        object: new Group(),
        seatLocal: [-0.5, 0, 0],
      });
      // Rows of a yaw-90 rotation, pushed twice so the buffer interpolates (a slide would show).
      const yawed = { Roll: { x: 0, y: -1, z: 0 }, Rotation: { x: 1, y: 0, z: 0 } };
      entity.applyUnoccupiedSync(unoccupiedOf({ Position: { x: 0, y: 0, z: 0 }, ...yawed }), 1000);
      entity.applyUnoccupiedSync(unoccupiedOf({ Position: { x: 10, y: 0, z: 0 }, ...yawed }), 1100);
      entity.update(1100);

      entity.applyPosition({ x: 50, y: 5, z: 1 }, 1150);
      entity.update(1150);
      expect(entity.wrapper.position.x).toBeCloseTo(50);
      expect(entity.wrapper.position.y).toBeCloseTo(5);
      expect(entity.wrapper.quaternion.angleTo(YAW_90)).toBeCloseTo(0, 5);
      expect(holds[holds.length - 1]).toBeCloseTo(50); // the physics body followed the teleport
    });

    it('applyZAngle (DEGREES) turns in place keeping the position', () => {
      const entity = new RemoteVehicleEntity(9);
      entity.applyPosition({ x: 3, y: 4, z: 5 }, 1000);
      entity.applyZAngle(90, 1000);
      entity.update(1000);

      expect(entity.wrapper.position).toMatchObject({ x: 3, y: 4, z: 5 });
      expect(Math.abs(entity.wrapper.quaternion.dot(YAW_90))).toBeCloseTo(1, 5);
    });

    it('a teleport before any snapshot starts from the wrapper transform', () => {
      const entity = new RemoteVehicleEntity(9);
      entity.wrapper.position.set(7, 8, 9);
      entity.applyZAngle(90, 1000);
      entity.update(1000);

      expect(entity.wrapper.position).toMatchObject({ x: 7, y: 8, z: 9 });
      expect(Math.abs(entity.wrapper.quaternion.dot(YAW_90))).toBeCloseTo(1, 5);
    });

    it('a teleport supersedes the RPC 164 seed (the pool is re-polled every tick)', () => {
      const entity = new RemoteVehicleEntity(4);
      entity.applyStreamIn(streamInOf(), 1000);
      entity.applyPosition({ x: 20, y: 0, z: 0 }, 1100);
      entity.applyStreamIn(streamInOf(), 1200); // the pool diff re-applies the seed: must stay a no-op
      entity.update(1200);

      expect(entity.wrapper.position.x).toBeCloseTo(20);
    });

    it('health flows from stream-in / sync / RPC 147; ≤ 250 smokes, death wrecks and holds the pose', () => {
      const entity = new RemoteVehicleEntity(4);
      entity.applyStreamIn(streamInOf({ Health: 600, Interior: 3 }), 1000);
      expect(entity.healthOf()).toBe(600);
      expect(entity.interiorOf()).toBe(3);

      entity.setHealth(250);
      expect(entity.isSmoking()).toBe(true);
      expect(entity.isWrecked()).toBe(false);
      entity.applyDeath();
      expect(entity.isWrecked()).toBe(true);
      expect(entity.isSmoking()).toBe(false);
      expect(entity.healthOf()).toBe(0);
      entity.update(1100);
      expect(entity.wrapper.position.x).toBeCloseTo(1); // the wreck stays where it died

      entity.applyUnoccupiedSync(unoccupiedOf({ Health: 900 }), 1200);
      expect(entity.healthOf()).toBe(900);
      expect(entity.isWrecked()).toBe(false);
    });

    it('plate / damage status / interior / removed components are stored verbatim', () => {
      const entity = new RemoteVehicleEntity(4);
      const damage = { DoorStatus: 1, LightStatus: 2, PanelStatus: 3, TyreStatus: 4, VehicleID: 4 };
      entity.setPlate('OPENSA');
      entity.setDamageStatus(damage);
      entity.setInterior(7);
      entity.removeComponent(1010);
      entity.removeComponent(1010);
      entity.removeComponent(1087);

      expect(entity.plateOf()).toBe('OPENSA');
      expect(entity.damageStatusOf()).toEqual(damage);
      expect(entity.interiorOf()).toBe(7);
      expect([...entity.removedComponentsOf()]).toEqual([1010, 1087]);
      expect(new Vector3().copy(entity.wrapper.position).length()).toBe(0); // stored state never moves it
    });
  });
});

describe('RemoteVehicleEntity stalled-pose extrapolation', () => {
  const rootOf = (entity: RemoteVehicleEntity): Group => {
    const root = new Group();
    root.add(entity.wrapper);

    return root;
  };

  describe('negative cases', () => {
    it('never extrapolates a zero-velocity sync: the stalled pose stays exactly at the sample', () => {
      const entity = new RemoteVehicleEntity(9);
      const root = rootOf(entity);
      entity.applyStreamIn(streamInOf({ Position: { x: 1, y: 2, z: 3 }, VehicleID: 9 }), 1000);
      entity.applyUnoccupiedSync(
        unoccupiedOf({ Position: { x: 1, y: 2, z: 3 }, Velocity: { x: 0, y: 0, z: 0 } }),
        2000,
      );
      entity.update(3400);
      expect(entity.wrapper.position.x).toBe(1);
      expect(entity.wrapper.position.y).toBe(2);
      expect(entity.wrapper.position.z).toBe(3);
      entity.dispose();
      root.removeFromParent();
    });
  });

  describe('positive cases', () => {
    it('glides along the synced wire velocity (x50 m/s) while stale and caps the glide at 400 ms', () => {
      const entity = new RemoteVehicleEntity(9);
      const root = rootOf(entity);
      // Wire 0.1 per-frame units = 5 m/s.
      entity.applyStreamIn(streamInOf({ Position: { x: 1, y: 2, z: 3 }, VehicleID: 9 }), 1000);
      entity.applyUnoccupiedSync(
        unoccupiedOf({ Position: { x: 1, y: 2, z: 3 }, Velocity: { x: 0.1, y: 0, z: 0 } }),
        2000,
      );
      entity.update(2000); // fresh sample: exactly the synced pose
      expect(entity.wrapper.position.x).toBeCloseTo(1, 6);
      entity.update(2100); // 100 ms stale × 5 m/s
      expect(entity.wrapper.position.x).toBeCloseTo(1.5, 6);
      entity.update(3000); // 1000 ms stale: the 400 ms cap holds the glide at +2 m
      expect(entity.wrapper.position.x).toBeCloseTo(3, 6);
      entity.update(3100); // still capped
      expect(entity.wrapper.position.x).toBeCloseTo(3, 6);
      entity.dispose();
      root.removeFromParent();
    });

    it('replaces the glide each sync and zeroes it on a script teleport', () => {
      const entity = new RemoteVehicleEntity(9);
      const root = rootOf(entity);
      entity.applyStreamIn(streamInOf({ Position: { x: 1, y: 2, z: 3 }, VehicleID: 9 }), 1000);
      entity.applyUnoccupiedSync(
        unoccupiedOf({ Position: { x: 1, y: 2, z: 3 }, Velocity: { x: 0.1, y: 0, z: 0 } }),
        2000,
      );
      entity.update(2200);
      expect(entity.wrapper.position.x).toBeCloseTo(2, 6);
      entity.applyUnoccupiedSync(
        unoccupiedOf({ Position: { x: 1, y: 2, z: 3 }, Velocity: { x: 0, y: 0, z: 0 } }),
        2300,
      );
      entity.update(3000); // the newest sync has no velocity: no glide past it
      expect(entity.wrapper.position.x).toBe(1);
      entity.applyPosition({ x: 8, y: 2, z: 3 }, 2400); // script teleport drops the history
      entity.update(3000);
      expect(entity.wrapper.position.x).toBe(8);
      entity.dispose();
      root.removeFromParent();
    });
  });
});

describe('RemoteVehicleEntity damage status visuals', () => {
  /** A car-shaped body object with the four shared-convention wheel rigs under it. */
  function carBody(): { object: Group; spinners: { lb: Group; lf: Group; rb: Group; rf: Group } } {
    const object = new Group();
    object.name = 'RWVehicle';
    const spinners = {
      lb: wheelRig(object, 'wheel_lb_dummy'),
      lf: wheelRig(object, 'wheel_lf_dummy'),
      rb: wheelRig(object, 'wheel_rb_dummy'),
      rf: wheelRig(object, 'wheel_rf_dummy'),
    };

    return { object, spinners };
  }

  function wheelRig(root: Group, name: string): Group {
    const pivot = new Group();
    pivot.name = name;
    const spinner = new Group();
    spinner.name = `${name}_spin`;
    pivot.add(spinner);
    root.add(pivot);

    return spinner;
  }

  function bodyOf(object: Group): RemoteVehicleBody {
    return {
      despawn: (): void => undefined,
      hold: (): void => undefined,
      object,
      seatLocal: [-0.4, 0, 0] as [number, number, number],
    };
  }

  describe('negative cases', () => {
    it('stores a damage status without a body (no crash; verbatim readback unchanged)', () => {
      const entity = new RemoteVehicleEntity(4);
      const damage = { DoorStatus: 0, LightStatus: 0, PanelStatus: 0x10, TyreStatus: 0b1010, VehicleID: 4 };
      entity.setDamageStatus(damage);

      expect(entity.damageStatusOf()).toEqual(damage);
      expect(entity.decodedDamageStatusOf()?.burstTyres).toEqual({
        frontLeft: true,
        frontRight: true,
        rearLeft: false,
        rearRight: false,
      });
    });

    it('a pristine pool row (all damage bytes 0) seeds no damage status', () => {
      const entity = new RemoteVehicleEntity(4);
      entity.applyStreamIn(streamInOf(), 1000);

      expect(entity.damageStatusOf()).toBeNull();
      expect(entity.decodedDamageStatusOf()).toBeNull();
    });

    it('a stream-in seed never overwrites a damage status received by RPC 106 first', () => {
      const entity = new RemoteVehicleEntity(4);
      const viaRpc = { DoorStatus: 0, LightStatus: 0, PanelStatus: 0, TyreStatus: 0b1000, VehicleID: 4 };
      entity.setDamageStatus(viaRpc);
      entity.applyStreamIn(streamInOf({ PanelDamage: 0x2, TyreDamage: 0b0001 }), 1000);

      expect(entity.damageStatusOf()).toEqual(viaRpc);
    });
  });

  describe('positive cases', () => {
    it('a stream-in seed takes the pool row damage bytes (the session RPC 106 cache)', () => {
      const entity = new RemoteVehicleEntity(4);
      entity.applyStreamIn(streamInOf({ TyreDamage: 0b0001 }), 1000);

      expect(entity.damageStatusOf()).toMatchObject({ TyreStatus: 0b0001 });
      expect(entity.decodedDamageStatusOf()?.burstTyres.rearRight).toBe(true);
    });

    it('setDamageStatus squashes exactly the burst corners of the attached model', () => {
      const entity = new RemoteVehicleEntity(4);
      const { object, spinners } = carBody();
      entity.attach(bodyOf(object));
      entity.setDamageStatus({ DoorStatus: 0, LightStatus: 0, PanelStatus: 0, TyreStatus: 0b1010, VehicleID: 4 });

      expect(spinners.lf.scale.z).toBe(DEFLATED_WHEEL_SCALE);
      expect(spinners.rf.scale.z).toBe(DEFLATED_WHEEL_SCALE);
      expect(spinners.lb.scale.z).toBe(1);
      expect(spinners.rb.scale.z).toBe(1);
    });

    it('attach applies damage that arrived before the body loaded (repaints stay damaged)', () => {
      const entity = new RemoteVehicleEntity(4);
      entity.setDamageStatus({ DoorStatus: 0, LightStatus: 0, PanelStatus: 0, TyreStatus: 0b0001, VehicleID: 4 });
      const { object, spinners } = carBody();
      entity.attach(bodyOf(object));

      expect(spinners.rb.scale.z).toBe(DEFLATED_WHEEL_SCALE);
      expect(spinners.lf.scale.z).toBe(1);
      expect(spinners.rf.scale.z).toBe(1);
      expect(spinners.lb.scale.z).toBe(1);
    });

    it('a cleared burst bit restores the live body and a repaint of the cleared state stays pristine', () => {
      const entity = new RemoteVehicleEntity(4);
      entity.setDamageStatus({ DoorStatus: 0, LightStatus: 0, PanelStatus: 0, TyreStatus: 0b0010, VehicleID: 4 });
      const { object, spinners } = carBody();
      entity.attach(bodyOf(object));
      expect(spinners.rf.scale.z).toBe(DEFLATED_WHEEL_SCALE);

      entity.setDamageStatus({ DoorStatus: 0, LightStatus: 0, PanelStatus: 0, TyreStatus: 0b0000, VehicleID: 4 });
      expect(spinners.rf.scale.z).toBe(1); // the server repaired the car while the body was live

      const replacement = carBody(); // a later repaint builds a fresh body
      entity.attach(bodyOf(replacement.object));
      expect(replacement.spinners.rf.scale.z).toBe(1); // the cleared state re-applies
      entity.dispose();
    });
  });
});
