import type { LocalPlayerState, RemoteUpdate, RemoteVehicle } from '@samp-web/client/samp-session.js';

import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import type { MpSessionSource, RemotePlayerInfo } from './mp-world';
import type { LoadedPed } from './remote-ped-rig';
import type { RemoteVehicleBody } from './remote-vehicle';

import { MpWorld } from './mp-world';
import { PENDING_COMPACT_THRESHOLD } from './pending-updates';

/** Session stub: captures the update subscriber (the worker->main message path) and serves a vehicle pool. */
class Session implements MpSessionSource {
  private cb: ((update: RemoteUpdate) => void) | null = null;
  private readonly pool = new Map<number, RemoteVehicle>();

  localSeatingOf(): null {
    return null;
  }
  onRemoteUpdate(cb: (update: RemoteUpdate) => void): () => void {
    this.cb = cb;

    return () => {
      this.cb = null;
    };
  }
  receive(update: RemoteUpdate): void {
    this.cb?.(update);
  }
  setLocalState(state: LocalPlayerState): void {
    void state; // not under test
  }
  setVehicleState(): void {
    // not under test
  }
  streamInVehicle(vehicle: RemoteVehicle): void {
    this.pool.set(vehicle.VehicleID, vehicle);
  }
  vehiclesOf(): ReadonlyMap<number, RemoteVehicle> {
    return this.pool;
  }
}

function foot(playerId: number, x: number): RemoteUpdate {
  return {
    data: {
      AnimationFlags: 0,
      AnimationID: 0,
      HealthArmour: { x: 100, y: 0 },
      Keys: 0,
      LeftRight: 0,
      PlayerID: playerId,
      Position: { x, y: 0, z: 13 },
      Rotation: { w: 1, x: 0, y: 0, z: 0 },
      SpecialAction: 0,
      SurfingData: { id: 0, offset: { x: 0, y: 0, z: 0 }, type: 0 },
      UpDown: 0,
      Velocity: { x: 0, y: 0, z: 0 },
      WeaponAdditionalKey: 0,
    },
    playerId,
    type: 'foot',
  };
}

function harness(): { entityRoot: Group; pedLoads: { count: number }; session: Session; world: MpWorld } {
  const session = new Session();
  const pedLoads = { count: 0 };
  const entityRoot = new Group();
  const world = new MpWorld({
    connection: session,
    createNametag: (): null => null,
    entityRoot,
    loadPed: (): Promise<LoadedPed> => {
      pedLoads.count += 1;

      return Promise.resolve({ object: new Group(), rig: null });
    },
    loadVehicle: (): Promise<RemoteVehicleBody> =>
      Promise.resolve({
        despawn: (): void => undefined,
        hold: (): void => undefined,
        object: new Group(),
        seatLocal: [0, 0, 0],
      }),
    localState: (): null => null,
    localVehicle: (): null => null,
    playerInfoOf: (playerId): RemotePlayerInfo => ({ color: null, name: `player${playerId}`, skin: null }),
    seatLocalPlayer: (): void => undefined,
  });

  return { entityRoot, pedLoads, session, world };
}

function vehicleFixture(vehicleId: number, generation: number): RemoteVehicle {
  return {
    Angle: 0,
    BodyColour1: 0,
    BodyColour2: 0,
    Colour1: 12,
    Colour2: 84,
    DoorDamage: 0,
    Health: 1000,
    Interior: 0,
    LightDamage: 0,
    ModelID: 560,
    Mods: new Array<number>(14).fill(0),
    Paintjob: 0,
    PanelDamage: 0,
    Position: { x: 0, y: 0, z: 13 },
    Siren: 0,
    StreamGeneration: generation,
    TyreDamage: 0,
    VehicleID: vehicleId,
  };
}

function vehicleSync(playerId: number, vehicleId: number, x: number): RemoteUpdate {
  return {
    data: {
      AdditionalKeyWeapon: 0,
      HasTrailer: false,
      Health: 1000,
      HydraThrustAngle: 0,
      Keys: 0,
      LandingGear: 0,
      LeftRight: 0,
      PlayerHealthArmour: { x: 100, y: 0 },
      PlayerID: playerId,
      Position: { x, y: 0, z: 13 },
      Rotation: { w: 1, x: 0, y: 0, z: 0 },
      Siren: 0,
      TrailerID: 0,
      UpDown: 0,
      VehicleID: vehicleId,
      Velocity: { x: 0, y: 0, z: 0 },
    },
    playerId,
    type: 'vehicle',
  };
}

const streamIn = (playerId: number, x: number): RemoteUpdate => ({
  data: {
    Angle: 0,
    Col: { a: 255, b: 0, g: 0, r: 255 },
    FightingStyle: 4,
    isDL: false,
    PlayerID: playerId,
    Pos: { x, y: 0, z: 13 },
    SkillLevel: new Array<number>(11).fill(0),
    Skin: 287,
    Team: 255,
  },
  playerId,
  type: 'streamIn',
});

describe('MpWorld pending queue budget', () => {
  describe('negative cases', () => {
    it('does not merge anything during normal per-frame play', () => {
      const h = harness();
      for (let frame = 0; frame < 1000; frame += 1) {
        for (let player = 0; player < 16; player += 1) {
          h.session.receive(foot(player, frame));
        }
        h.world.tick(1000 + frame * 16);
      }

      expect(h.world.pendingStats().compactions).toBe(0);
      expect(h.world.pendingStats().peakDepth).toBe(16);
    });

    it('does not let hidden-tab sync grow without bound (10 minutes, 78,000 updates)', () => {
      const h = harness();
      for (let i = 0; i < 78_000; i += 1) {
        h.session.receive(foot(i % 16, i));
      }

      expect(h.world.pendingStats().peakDepth).toBeLessThanOrEqual(PENDING_COMPACT_THRESHOLD);
      expect(h.world.pendingStats().depth).toBeLessThanOrEqual(PENDING_COMPACT_THRESHOLD * 2);
    });

    it('does not spawn a ghost for a remote that streamed out while hidden', () => {
      const h = harness();
      h.session.receive(foot(7, 1));
      h.session.receive({ playerId: 7, type: 'streamOut' });
      for (let i = 0; i < 5000; i += 1) {
        h.session.receive(foot(100 + (i % 8), i));
      }
      h.world.tick(1000);

      expect(h.world.playerEntityOf(7)).toBeNull();
      expect(h.world.playerEntityOf(100)).not.toBeNull();
    });

    it('does not queue incoming combat at all: 200,000 shots leave depth 0 and tick is a no-op', () => {
      const h = harness();
      const shot = (type: 'incomingBullet' | 'incomingVehicleBullet'): RemoteUpdate =>
        ({ data: {}, playerId: 4, receivedAtMs: 0, type, vehicleId: 5 }) as unknown as RemoteUpdate;
      for (let i = 0; i < 100_000; i += 1) {
        h.session.receive(shot('incomingBullet'));
        h.session.receive(shot('incomingVehicleBullet'));
      }

      expect(h.world.pendingStats().depth).toBe(0);
      expect(h.world.pendingStats().peakDepth).toBe(0);
      expect(h.world.pendingStats().compactions).toBe(0);
      expect(() => h.world.tick(1000)).not.toThrow();
    });

    it('does not merge across a stream-out: the remote is created, removed and created again', async () => {
      const h = harness();
      h.session.receive(foot(7, 1));
      h.session.receive({ playerId: 7, type: 'streamOut' });
      h.session.receive(foot(7, 2));
      for (let i = 0; i < 600; i += 1) {
        h.session.receive(foot(100 + (i % 8), i));
      }
      h.world.tick(1000);
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve(); // let the first incarnation's load settle so the second may load
      }
      h.world.tick(1100);

      expect(h.pedLoads.count).toBe(8 + 2); // 8 bystanders + two incarnations of player 7
      expect(h.world.playerEntityOf(7)).not.toBeNull();
    });

    it('keeps the corpse where it fell when death is the last event (pre-death sync merged)', () => {
      const h = harness();
      for (let i = 0; i < 2000; i += 1) {
        h.session.receive(foot(3, i));
      }
      h.session.receive({ playerId: 3, type: 'death' });
      h.world.tick(1000);
      h.world.tick(1200);

      expect(h.world.playerEntityOf(3)!.wrapper.position.x).toBe(1999);
    });

    it('does not resurrect a vehicle lifetime: queued sync of an old generation is still rejected after compaction', () => {
      const h = harness();
      h.session.streamInVehicle(vehicleFixture(5, 1));
      h.world.tick(1000);
      for (let i = 0; i < 3000; i += 1) {
        h.session.receive(vehicleSync(3, 5, 100 + i));
      }
      h.session.streamInVehicle(vehicleFixture(5, 2));
      h.world.tick(1100);
      h.world.tick(1200);

      expect(h.world.pendingStats().compactions).toBeGreaterThan(0);
      expect(h.world.vehiclePoseOf(5)!.position.x).toBe(0);
      expect(h.world.playerEntityOf(3)).toBeNull();
    });

    it('dispose() empties the queue and stops listening', () => {
      const h = harness();
      for (let i = 0; i < 100; i += 1) {
        h.session.receive(foot(1, i));
      }
      h.world.dispose();
      h.session.receive(foot(1, 1));

      expect(h.world.pendingStats().depth).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('resume applies the latest state of every remote after a long hidden interval', () => {
      const h = harness();
      const last = new Map<number, number>();
      for (let i = 0; i < 78_000; i += 1) {
        h.session.receive(foot(i % 16, i));
        last.set(i % 16, i);
      }
      h.world.tick(1000);
      h.world.tick(1200);

      expect(h.entityRoot.children).toHaveLength(16);
      for (const [playerId, x] of last) {
        expect(h.world.playerEntityOf(playerId)!.wrapper.position.x).toBe(x);
      }
    });

    it('respawn sync after a death ends alive at the respawn pose (the death barrier itself is queue-level only)', () => {
      const h = harness();
      for (let i = 0; i < 2000; i += 1) {
        h.session.receive(foot(3, i));
      }
      h.session.receive({ playerId: 3, type: 'death' });
      h.session.receive(foot(3, 5000));
      h.world.tick(1000);
      h.world.tick(1200);

      expect(h.world.playerEntityOf(3)!.wrapper.position.x).toBe(5000);
    });

    it('keeps the stream-out then re-stream order: the remote returns at its new pose', () => {
      const h = harness();
      h.session.receive(streamIn(7, 10));
      for (let i = 0; i < 3000; i += 1) {
        h.session.receive(foot(7, 10 + i));
      }
      h.session.receive({ playerId: 7, type: 'streamOut' });
      h.session.receive(streamIn(7, 500));
      for (let i = 0; i < 3000; i += 1) {
        h.session.receive(foot(7, 500 + i));
      }
      h.world.tick(1000);
      h.world.tick(1200);

      expect(h.world.playerEntityOf(7)!.wrapper.position.x).toBe(500 + 2999);
    });

    it('a driver whose latest sync is foot ends on foot with the vehicle at the last driven pose', () => {
      const h = harness();
      h.session.streamInVehicle(vehicleFixture(5, 1));
      h.world.tick(1000);
      for (let i = 0; i < 2000; i += 1) {
        h.session.receive(vehicleSync(3, 5, 10 + i));
      }
      h.session.receive(foot(3, 77));
      h.world.tick(1100);
      h.world.tick(1300);

      expect(h.world.vehiclePoseOf(5)!.position.x).toBe(10 + 1999);
      expect(h.world.playerEntityOf(3)!.wrapper.position.x).toBe(77);
    });
  });
});
