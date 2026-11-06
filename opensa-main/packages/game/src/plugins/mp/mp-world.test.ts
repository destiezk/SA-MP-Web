import type {
  ChatBubbleEvent,
  LocalPlayerState,
  LocalVehicleState,
  RemoteUpdate,
  RemoteVehicle,
} from '@samp-web/client/samp-session.js';
import type { VehicleParams } from '@samp-web/netcode/index.js';

import { Group, type Object3D, Quaternion, Sprite, SpriteMaterial, Texture, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { MpSessionSource, RemotePlayerInfo } from './mp-world';
import type { LoadedPed } from './remote-ped-rig';
import type { DecodedVehicleDamageStatus } from './vehicle-damage-status';

import { MpWorld } from './mp-world';

type TestRaycast = NonNullable<ConstructorParameters<typeof MpWorld>[0]['raycastWorld']>;

interface HarnessOptions {
  /** The live camera the nametag LOS/screen size read (absent = the local player stands in). */
  camera?: { x: number; y: number; z: number };
  /** Leave out the bubble builder (bubbles tracked, not drawn). */
  bubbles?: false;
  /** Hold every ped load until `resolvePeds()` (in-flight ordering). */
  deferPeds?: boolean;
  /** Skins whose ped load rejects. */
  failSkins?: ReadonlySet<null | number>;
  ownedPeds?: boolean;
  /** World rays for the nametag LOS (absent = LOS reads clear). */
  raycast?: TestRaycast;
}

interface WorldHarness {
  /** The 0xRRGGBBAA colours handed to the bubble builder, in order. */
  bubbleColors: number[];
  /** Bubble texts whose sprite texture got disposed, in order. */
  disposedBubbles: string[];
  entityRoot: Group;
  /** Pool overrides consulted before the default `playerInfoOf` answer (skin/name/colour changes). */
  info: Map<number, RemotePlayerInfo>;
  loadedSkins: (null | number)[];
  loadedVehicles: RemoteVehicle[];
  /** Decoded RPC 106 payloads routed to the host for CLAIMED vehicles, in order. */
  localDamageStatuses: { decoded: DecodedVehicleDamageStatus; vehicleId: number }[];
  /** Mutable local driving state the world reads each tick (null = on foot). */
  localVehicle: { value: LocalVehicleState | null };
  peds: Group[];
  releasedPeds: Group[];
  /** Release the deferred ped loads, in request order. */
  resolvePeds: () => void;
  session: StubSession;
  world: MpWorld;
}

/** Session stub: captures the update subscriber so tests can inject sync packets. */
class StubSession implements MpSessionSource {
  showNameTags = true;

  /** PlayerInit SetNameTagDrawDistance / DisableNameTagLOS (inverted) as the welcome delivered them. */
  drawDistance = 70;
  losEnabled = true;

  nameTagsEnabled(): boolean {
    return this.showNameTags;
  }

  nameTagDrawDistance(): number {
    return this.drawDistance;
  }

  nameTagLosEnabled(): boolean {
    return this.losEnabled;
  }
  localStates: LocalPlayerState[] = [];
  seatings: { seat: number; vehicleId: number }[] = [];
  vehicleStates: (LocalVehicleState | null)[] = [];
  private localSeating: null | { seat: number; vehicleId: number } = null;
  private remoteCb: ((update: RemoteUpdate) => void) | null = null;
  private readonly vehiclePool = new Map<number, RemoteVehicle>();

  forceSeating(seating: null | { seat: number; vehicleId: number }): void {
    this.localSeating = seating;
  }

  localSeatingOf(): null | { seat: number; vehicleId: number } {
    return this.localSeating;
  }

  onRemoteUpdate(cb: (update: RemoteUpdate) => void): () => void {
    this.remoteCb = cb;

    return () => {
      this.remoteCb = null;
    };
  }

  receive(update: RemoteUpdate): void {
    this.remoteCb?.(update);
  }

  setLocalState(state: LocalPlayerState): void {
    this.localStates.push(state);
  }

  setVehicleState(state: LocalVehicleState | null): void {
    this.vehicleStates.push(state);
  }

  streamInVehicle(vehicle: RemoteVehicle): void {
    this.vehiclePool.set(vehicle.VehicleID, vehicle);
  }

  streamOutVehicle(vehicleId: number): void {
    this.vehiclePool.delete(vehicleId);
  }

  vehiclesOf(): ReadonlyMap<number, RemoteVehicle> {
    return this.vehiclePool;
  }
}

/** A packet-203 relay whose camera front is the given GTA Z-up direction. */
function aimUpdate(playerId: number, frontX: number, frontY: number): RemoteUpdate {
  return {
    data: {
      AimZ: 1,
      AspectRatio: 133,
      CamFrontVector: { x: frontX, y: frontY, z: 0 },
      CamMode: 53,
      CamPos: { x: 0, y: 0, z: 14 },
      PlayerID: playerId,
      ZoomWepState: 64,
    },
    playerId,
    type: 'aim',
  };
}

/** An RPC 59 SetPlayerChatBubble payload (colour 0x112233ff when packed). */
function bubbleEvent(playerId: number, text: string, expireMs: number, drawDistance = 50): ChatBubbleEvent {
  return {
    Col: { a: 0xff, b: 0x33, g: 0x22, r: 0x11 },
    DrawDistance: drawDistance,
    ExpireTime: expireMs,
    PlayerID: playerId,
    Text: text,
  };
}

/** A canvas-less chat bubble sprite; its texture reports disposal into the harness. */
function bubbleSprite(text: string, color: number, harness_: WorldHarness): Sprite {
  harness_.bubbleColors.push(color);
  const texture = new Texture();
  texture.addEventListener('dispose', () => {
    harness_.disposedBubbles.push(text);
  });
  const sprite = new Sprite(new SpriteMaterial({ map: texture }));
  sprite.name = `bubble:${text}`;

  return sprite;
}

/** A packet-206 relay: one accepted round from `from` to `to` (GTA Z-up). */
function bulletUpdate(playerId: number, fromX: number, toX: number): RemoteUpdate {
  return {
    data: {
      HitID: 0,
      HitPos: { x: toX, y: 0, z: 14 },
      HitType: 0,
      Offset: { x: 1, y: 0, z: 0 },
      Origin: { x: fromX, y: 0, z: 14 },
      PlayerID: playerId,
      WeaponID: 24,
    },
    playerId,
    type: 'remoteBullet',
  };
}

/** Drain the microtask queue far enough for a rejected load's `.then().catch()` chain to settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
  }
}

function footUpdate(playerId: number, x: number, zAngle: number): RemoteUpdate {
  const half = zAngle / 2;

  return {
    data: {
      AnimationFlags: 0,
      AnimationID: 0,
      HealthArmour: { x: 100, y: 0 },
      Keys: 0,
      LeftRight: 0,
      PlayerID: playerId,
      Position: { x, y: 0, z: 13 },
      Rotation: { w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) },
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

function harness(knownPlayer = true, options: HarnessOptions = {}): WorldHarness {
  const session = new StubSession();
  const entityRoot = new Group();
  const localVehicle: { value: LocalVehicleState | null } = { value: null };
  const pendingPeds: (() => void)[] = [];
  const harness_: WorldHarness = {
    bubbleColors: [],
    disposedBubbles: [],
    entityRoot,
    info: new Map(),
    loadedSkins: [],
    loadedVehicles: [],
    localDamageStatuses: [],
    localVehicle,
    peds: [],
    releasedPeds: [],
    resolvePeds: (): void => {
      for (const resolve of pendingPeds.splice(0)) {
        resolve();
      }
    },
    session,
    world: new MpWorld({
      ...(options.camera === undefined ? {} : { cameraPosition: () => options.camera! }),
      ...(options.raycast === undefined ? {} : { raycastWorld: options.raycast }),
      claimedVehicleDamageStatus: (vehicleId, decoded): void => {
        harness_.localDamageStatuses.push({ decoded, vehicleId });
      },
      connection: session,
      createBubble:
        options.bubbles === false ? undefined : (text, color): Sprite => bubbleSprite(text, color, harness_),
      createNametag: (name): Object3D => {
        const tag = new Group();
        tag.name = `tag:${name}`;

        return tag;
      },
      entityRoot,
      loadPed: (skin): Promise<LoadedPed> => {
        harness_.loadedSkins.push(skin);
        if (options.failSkins?.has(skin) === true) {
          return Promise.reject(new Error(`no ped for skin ${skin}`));
        }
        const ped = new Group();
        ped.name = `ped:${skin}`;
        harness_.peds.push(ped);
        const loaded: LoadedPed = {
          object: ped,
          ...(options.ownedPeds
            ? {
                release: (): void => {
                  harness_.releasedPeds.push(ped);
                },
              }
            : {}),
          rig: null,
        };
        if (options.deferPeds === true) {
          return new Promise((resolve) => {
            pendingPeds.push(() => resolve(loaded));
          });
        }

        return Promise.resolve(loaded);
      },
      loadVehicle: (
        vehicle,
      ): Promise<{ despawn: () => void; hold: () => void; object: Group; seatLocal: [number, number, number] }> => {
        harness_.loadedVehicles.push(vehicle);
        const object = new Group();
        const handle = {
          despawn: (): void => {
            object.removeFromParent();
          },
          hold: (): void => undefined,
          object,
          seatLocal: [-0.5, 0.2, -0.1] as [number, number, number],
        };

        return Promise.resolve(handle);
      },
      localState: () => ({ position: { x: 1, y: 2, z: 3 } }),
      localVehicle: () => localVehicle.value,
      playerInfoOf: (playerId) =>
        harness_.info.get(playerId) ??
        (knownPlayer
          ? { color: playerId === 3 ? 0xff0000ff : null, name: `player${playerId}`, skin: playerId === 3 ? 287 : null }
          : null),
      seatLocalPlayer: (seating): void => {
        session.seatings.push(seating);
      },
    }),
  };

  return harness_;
}

function paramsFixture(): VehicleParams {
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

/** A packet-211 relay: `playerId` rides `vehicleId` in SA-MP seat `seat` (the union's low 6 bits). */
function passengerUpdate(playerId: number, vehicleId: number, seat: number, x: number): RemoteUpdate {
  return {
    data: {
      DriveBySeatAdditionalKeyWeapon: seat & 0x3f, // seat only — no drive-by/weapon bits
      HealthArmour: { x: 100, y: 0 },
      Keys: 0,
      LeftRight: 0,
      PlayerID: playerId,
      Position: { x, y: 0, z: 13 }, // the passenger's client reports the vehicle's position
      UpDown: 0,
      VehicleID: vehicleId,
    },
    playerId,
    type: 'passenger',
  };
}

function streamInFixture(vehicleId: number, modelId: number): RemoteVehicle {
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
    ModelID: modelId,
    Mods: new Array<number>(14).fill(0),
    Paintjob: 0,
    PanelDamage: 0,
    Position: { x: 0, y: 0, z: 13 },
    Siren: 0,
    TyreDamage: 0,
    VehicleID: vehicleId,
  };
}

/** An RPC 32 PlayerStreamIn relay at `(x, y, 13)` facing `angleDeg` (the wire's DEGREES). */
function streamInUpdate(playerId: number, x: number, y: number, angleDeg: number): RemoteUpdate {
  return {
    data: {
      Angle: angleDeg,
      Col: { a: 255, b: 0, g: 0, r: 255 },
      FightingStyle: 4,
      isDL: false,
      PlayerID: playerId,
      Pos: { x, y, z: 13 },
      SkillLevel: new Array<number>(11).fill(0),
      Skin: 287,
      Team: 255,
    },
    playerId,
    type: 'streamIn',
  };
}

function vehicleUpdate(playerId: number, vehicleId: number, x: number): RemoteUpdate {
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

/** The rendered wrapper of server vehicle 5 (the fixture id the vehicle suites share). */
function vehicleWrapperOf(h: WorldHarness): Object3D {
  const wrapper = h.entityRoot.children.find((child) => child.name === 'RemoteVehicle:5');

  expect(wrapper).toBeDefined();

  return wrapper!;
}

describe('MpWorld', () => {
  describe('negative cases', () => {
    it('keeps a null-info remote through the O2 grace window, then reaps once it lapses', async () => {
      // 2026-10-19 reaper hardening: null pool info alone must NOT reap a young
      // entity (the old remove-on-null killed 30 Hz-fed entities every tick —
      // the reap/re-create load stampede); after INFO_GRACE_MS without a pool
      // entry the entity still goes.
      const gone = harness(false);
      gone.session.receive(footUpdate(3, 10, 0));
      gone.world.tick(1000);
      expect(gone.entityRoot.children.length).toBe(1); // young + null info: kept

      gone.session.receive(footUpdate(3, 12, 0)); // sync keeps flowing
      gone.world.tick(2000);
      expect(gone.entityRoot.children.length).toBe(1); // still young, still fed
      await Promise.resolve(); // ped load resolution
      gone.world.tick(3000);
      expect(gone.entityRoot.children.length).toBe(1);

      gone.world.tick(3000 + 10_000); // age since last sync = 10 s + 1 tick past it
      expect(gone.entityRoot.children.length).toBe(0); // grace lapsed, pool never came
    });

    it('a null-info remote fed at 30 Hz loads exactly ONE ped (no reap/re-create stampede)', async () => {
      const h = harness(false, { deferPeds: true });
      // The old cycle: create on relay → reap on null info next tick → the next
      // relay re-creates → a fresh loadPed per relay. Hardened: the entity
      // survives and the loading set dedupes the rest.
      for (let i = 0; i < 5; i += 1) {
        h.session.receive(footUpdate(3, 10 + i, 0));
        h.world.tick(1000 + i * 100);
      }
      expect(h.entityRoot.children.length).toBe(1);
      expect(h.loadedSkins).toEqual([null]); // ONE load across five relays
      h.resolvePeds();
      await flush();
      expect(h.peds[0].parent).toBeDefined(); // the single ped attached
    });

    it('does not stack a second load for the same id while one is in flight', async () => {
      const h = harness(true, { deferPeds: true });
      h.session.receive(footUpdate(3, 0, 0));
      h.world.tick(1000); // skin 287 requested (held)
      h.info.set(3, { color: 0xff0000ff, name: 'player3', skin: 50 }); // changed while the first load is held
      h.world.tick(1100);
      h.world.tick(1200);
      expect(h.loadedSkins).toEqual([287]);
      h.resolvePeds();
      await flush();
      expect(h.peds[0].parent).toBeNull(); // the requested skin became stale
      expect(h.loadedSkins).toEqual([287, 50]); // retry begins only after settlement
      h.resolvePeds();
      await flush();
      h.world.tick(1300);
      expect(h.loadedSkins).toEqual([287, 50]);
      expect(h.peds[1].parent).toBe(h.world.playerEntityOf(3)!.wrapper);
    });

    it('does not attach an old load to a replacement entity with the same id and null skin', async () => {
      const h = harness(false, { deferPeds: true });
      h.session.receive(streamInUpdate(3, 10, 0, 0));
      h.world.tick(1000);
      const previous = h.world.playerEntityOf(3)!;
      h.session.receive({ playerId: 3, type: 'streamOut' });
      h.session.receive(streamInUpdate(3, 20, 0, 0));
      h.world.tick(1100);
      const replacement = h.world.playerEntityOf(3)!;
      expect(replacement).not.toBe(previous);
      expect(h.loadedSkins).toEqual([null]);

      h.resolvePeds();
      await flush();
      expect(h.peds[0].parent).toBeNull();
      expect(h.loadedSkins).toEqual([null, null]);
      h.resolvePeds();
      await flush();
      expect(h.peds[1].parent).toBe(replacement.wrapper);
      expect(previous.wrapper.parent).toBeNull();
    });

    it('releases exclusive resources when a pending ped completes after world disposal', async () => {
      const h = harness(true, { deferPeds: true, ownedPeds: true });
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(1000);
      h.world.dispose();
      expect(h.releasedPeds).toEqual([]);
      h.resolvePeds();
      await flush();
      expect(h.releasedPeds).toEqual([h.peds[0]]);
      h.world.dispose();
      expect(h.releasedPeds).toHaveLength(1);
    });

    it('does not attach a completed load after world disposal', async () => {
      const h = harness(true, { deferPeds: true });
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(1000);
      h.world.dispose();
      h.resolvePeds();
      await flush();

      expect(h.peds[0].parent).toBeNull();
      expect(h.entityRoot.children).toHaveLength(0);
      expect(h.loadedSkins).toEqual([287]);
    });

    it('re-streams a ped after RPC 163 + RPC 32 (the /vw world-exit + re-entry cycle)', async () => {
      // 2026-10-17 finding 3 regression lock: the server re-sends RPC 32 on
      // virtual-world re-entry (probe-verified against open.mp) — the renderer
      // must dispose on stream-out and come BACK on the fresh stream-in.
      const h = harness();
      h.session.receive(streamInUpdate(7, 10, 0, 0));
      h.world.tick(1000);
      await Promise.resolve(); // ped load resolution
      h.world.tick(1100);
      expect(h.entityRoot.children.length).toBe(1);

      h.session.receive({ playerId: 7, type: 'streamOut' });
      h.world.tick(1200);
      expect(h.entityRoot.children.length).toBe(0);

      // Re-entry: a FRESH RPC 32 (new pose/angle) + resumed foot sync.
      h.session.receive(streamInUpdate(7, 40, 5, 90));
      h.world.tick(2000);
      await Promise.resolve();
      h.world.tick(2100);
      expect(h.entityRoot.children.length).toBe(1);
      h.session.receive(footUpdate(7, 42, 90));
      h.world.tick(2200);
      expect(h.entityRoot.children.length).toBe(1);
      const ped = h.entityRoot.children[0];
      expect(ped.position.x).toBeGreaterThan(39); // seeded at 40, interpolating toward 42
    });

    it('drops a remote whose sync went stale (the 30 s safety net behind RPC 163 stream-out)', async () => {
      const stale = harness();
      stale.session.receive(footUpdate(4, 10, 0));
      stale.world.tick(1000);
      await Promise.resolve();
      stale.world.tick(1000 + 29_000);
      expect(stale.entityRoot.children.length).toBe(1); // an unfocused remote stops syncing — still standing
      stale.world.tick(1000 + 30_001);

      expect(stale.entityRoot.children.length).toBe(0);
    });

    it('despawns the vehicle when the server streams it out (RPC 165)', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      await Promise.resolve(); // body load resolution
      h.world.tick(1000);
      const vehicleWrappers = h.entityRoot.children.filter((child) => child.name === 'RemoteVehicle:5');
      expect(vehicleWrappers).toHaveLength(1);

      h.session.streamOutVehicle(5);
      h.world.tick(1100);
      expect(h.entityRoot.children.filter((child) => child.name === 'RemoteVehicle:5')).toHaveLength(0);
    });

    it('does not push a vehicle state while the local player is on foot', () => {
      const h = harness();
      h.world.tick(1000);
      h.world.tick(1100);
      expect(h.session.vehicleStates).toEqual([null, null]);
    });
  });

  describe('positive cases', () => {
    it('releases exclusive remote models on skin replacement, stream-out and disconnect', async () => {
      const h = harness(true, { ownedPeds: true });
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(1000);
      await flush();
      h.info.set(3, { color: null, name: 'changed', skin: 120 });
      h.world.tick(1100);
      await flush();
      expect(h.releasedPeds).toEqual([h.peds[0]]);
      h.session.receive({ playerId: 3, type: 'streamOut' });
      h.world.tick(1150);
      expect(h.releasedPeds).toEqual([h.peds[0], h.peds[1]]);
      h.session.receive(streamInUpdate(3, 20, 0, 0));
      h.world.tick(1200);
      await flush();
      h.world.dispose();
      expect(h.releasedPeds).toEqual(h.peds);
    });

    it('spawns a ped per remote player and loads the streamed skin', async () => {
      const h = harness();
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(1000);
      await Promise.resolve();
      h.world.tick(1000);

      expect(h.entityRoot.children.length).toBe(1);
      expect(h.loadedSkins).toEqual([287]);
      expect(h.peds[0].parent).toBeDefined(); // attached under the entity wrapper
    });

    it('keeps one null-info entity while fresh sync continues past the grace window', async () => {
      const h = harness(false);
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(1000);
      await flush();
      const entity = h.world.playerEntityOf(3)!;
      for (const now of [10_000, 19_000, 28_000, 37_000]) {
        h.session.receive(footUpdate(3, 12, 0));
        h.world.tick(now);
        expect(h.world.playerEntityOf(3)).toBe(entity);
      }
      expect(h.loadedSkins).toEqual([null]);
      h.world.tick(47_000);
      expect(h.world.playerEntityOf(3)).toBeNull();
    });

    it('upgrades a null-info remote once its pool entry arrives and still reaps stale sync', async () => {
      const h = harness(false);
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(1000);
      await flush();
      const entity = h.world.playerEntityOf(3)!;
      h.info.set(3, { color: 0xff0000ff, name: 'known', skin: 50 });
      h.world.tick(9000);
      await flush();
      h.world.tick(20_000);
      expect(h.world.playerEntityOf(3)).toBe(entity);
      expect(entity.wrapper.name).toBe('RemotePlayer:known');
      expect(h.loadedSkins).toEqual([null, 50]);
      h.world.tick(31_001);
      expect(h.world.playerEntityOf(3)).toBeNull();
    });

    it('pushes the local state every tick and interpolates remote movement', () => {
      const h = harness();
      h.session.receive(footUpdate(3, 0, 0));
      h.world.tick(1000);
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(1100); // newest snapshot landed: still rendering the previous pose
      expect(h.entityRoot.children[0].position.x).toBeCloseTo(0);
      h.world.tick(1150); // halfway between the two snapshots: x = 5
      expect(h.entityRoot.children[0].position.x).toBeCloseTo(5, 0);
      expect(h.session.localStates.length).toBe(3);
    });

    it('reuses one entity when the same player sends vehicle sync', async () => {
      const h = harness();
      h.session.receive(footUpdate(3, 0, 0));
      h.world.tick(1000);
      h.session.streamInVehicle(streamInFixture(411, 411));
      h.session.receive(vehicleUpdate(3, 411, 40));
      h.world.tick(1100);
      await Promise.resolve();
      h.world.tick(1200);

      const players = h.entityRoot.children.filter((child) => child.name.startsWith('RemotePlayer'));
      expect(players).toHaveLength(1);
      expect(players[0].position.x).toBeCloseTo(40 - 0.5, 0); // seated at the vehicle's driver seat
    });

    it('spawns a server vehicle from the stream-in pool and places it at the RPC 164 pose', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      await Promise.resolve(); // body load resolution
      h.world.tick(1000);

      expect(h.loadedVehicles.map((vehicle) => vehicle.ModelID)).toEqual([495]);
      const vehicle = h.entityRoot.children.find((child) => child.name === 'RemoteVehicle:5')!;
      expect(vehicle).toBeDefined();
      expect(vehicle.position.x).toBeCloseTo(0);
      expect(vehicle.position.z).toBeCloseTo(13);
    });

    it('interpolates a remote-driven vehicle between sync packets and seats the driver', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(vehicleUpdate(3, 5, 0));
      h.world.tick(1000);
      await Promise.resolve();
      h.session.receive(vehicleUpdate(3, 5, 10));
      h.world.tick(1100); // newest snapshot landed: still rendering the previous pose
      const vehicle = h.entityRoot.children.find((child) => child.name === 'RemoteVehicle:5')!;
      expect(vehicle.position.x).toBeCloseTo(0);
      h.world.tick(1150); // halfway: x = 5
      expect(vehicle.position.x).toBeCloseTo(5, 0);

      const driver = h.entityRoot.children.find((child) => child.name.startsWith('RemotePlayer'))!;
      expect(driver).toBeDefined();
      expect(driver.position.x).toBeCloseTo(5 - 0.5, 0); // seat offset [−0.5, 0.2] at yaw 0
      expect(driver.position.y).toBeCloseTo(0.2, 0);
    });

    it('unseats the driver when they send foot sync again (exited the car)', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(vehicleUpdate(3, 5, 8));
      h.world.tick(1000);
      await Promise.resolve();
      h.session.receive(footUpdate(3, 8, 0));
      h.world.tick(1100);

      const driver = h.entityRoot.children.find((child) => child.name.startsWith('RemotePlayer'))!;
      expect(driver.position.x).toBeCloseTo(8); // own interpolation again, not the seat anchor
    });

    it('forwards the local driving state to the session every tick', () => {
      const h = harness();
      h.world.tick(1000);
      h.localVehicle.value = { position: { x: 2, y: 3, z: 4 }, vehicleId: 5 };
      h.world.tick(1100);
      h.localVehicle.value = null; // exited: back on foot
      h.world.tick(1200);
      expect(h.session.vehicleStates).toEqual([null, { position: { x: 2, y: 3, z: 4 }, vehicleId: 5 }, null]);
    });

    it('fires the forced-seating hook once per RPC 70 change', () => {
      const h = harness();
      h.world.tick(1000);
      h.session.forceSeating({ seat: 0, vehicleId: 5 });
      h.world.tick(1100);
      h.world.tick(1200); // unchanged seating: hook does not fire again
      expect(h.session.seatings).toEqual([{ seat: 0, vehicleId: 5 }]);
    });
  });

  describe('local driving claims (physics twin)', () => {
    it('claiming hides the entity and ignores driver sync while the twin drives', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      await Promise.resolve(); // body load resolution
      h.world.tick(1000);
      const vehicle = vehicleWrapperOf(h);
      expect(vehicle.visible).toBe(true);

      h.world.claimVehicle(5);
      h.session.receive(vehicleUpdate(3, 5, 40)); // stale/echoed driver sync for the claimed car
      h.world.tick(1100);

      expect(h.world.isVehicleClaimed(5)).toBe(true);
      expect(vehicle.visible).toBe(false); // the twin renders instead
      expect(vehicle.position.x).toBeCloseTo(0); // RPC 164 seed pose held — sync was ignored
    });

    it('release re-seeds the entity at the twin pose and sync resumes from there', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      h.world.claimVehicle(5);
      h.world.releaseVehicle(5, { position: { x: 25, y: 1, z: 13 } });
      h.world.tick(1100);
      const vehicle = vehicleWrapperOf(h);

      expect(h.world.isVehicleClaimed(5)).toBe(false);
      expect(vehicle.visible).toBe(true);
      expect(vehicle.position.x).toBeCloseTo(25); // reappeared exactly where driving stopped

      h.session.receive(vehicleUpdate(3, 5, 60));
      h.world.tick(1200); // newest snapshot landed: still rendering the resume pose
      expect(vehicle.position.x).toBeCloseTo(25);
      h.world.tick(1400); // interpolation span passed: at the server pose
      expect(vehicle.position.x).toBeCloseTo(60); // server sync owns the pose again
    });

    it('release without a resume pose reappears at the last rendered transform', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      const vehicle = vehicleWrapperOf(h);
      vehicle.position.set(7, 0, 13); // where the hidden wrapper last rendered

      h.world.claimVehicle(5);
      h.world.releaseVehicle(5);
      h.world.tick(1100);

      expect(vehicle.visible).toBe(true);
      expect(vehicle.position.x).toBeCloseTo(7);
    });

    it('dropping a claim on an unclaimed vehicle is a no-op', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      h.world.releaseVehicle(5); // never claimed
      h.world.tick(1100);
      const vehicle = vehicleWrapperOf(h);

      expect(vehicle.visible).toBe(true);
    });

    it('the claim ends when the server streams the vehicle out (RPC 165)', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      h.world.claimVehicle(5);
      expect(h.world.isVehicleClaimed(5)).toBe(true);

      h.session.streamOutVehicle(5);
      h.world.tick(1100);
      expect(h.world.isVehicleClaimed(5)).toBe(false); // the host exits its twin on this
    });

    it('exposes the rendered pose for twin spawning', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(vehicleUpdate(3, 5, 12));
      h.world.tick(1000);

      const pose = h.world.vehiclePoseOf(5);
      expect(pose).not.toBeNull();
      expect(pose!.position.x).toBeCloseTo(12);
      expect(pose!.position.z).toBeCloseTo(13);
      expect(h.world.vehiclePoseOf(999)).toBeNull(); // not streamed in
    });

    it('writes the pose into a caller-provided sample (per-frame callers allocate nothing)', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(vehicleUpdate(3, 5, 12));
      h.world.tick(1000);

      const out = { position: new Vector3(), rotation: new Quaternion() };
      expect(h.world.vehiclePoseOf(5, out)).toBe(out);
      expect(out.position.x).toBeCloseTo(12);
      expect(out.position.z).toBeCloseTo(13);
      expect(h.world.vehiclePoseOf(999, out)).toBeNull();
    });
  });

  describe('local passenger claims', () => {
    describe('negative cases', () => {
      it('keeps receiving driver poses and health after the remote driver skin fails to load', async () => {
        const h = harness(true, { failSkins: new Set([287]) });
        h.session.streamInVehicle(streamInFixture(5, 560));
        h.session.receive(vehicleUpdate(3, 5, 0));
        h.world.tick(1000);
        await flush();
        expect(h.world.playerEntityOf(3)).toBeNull();
        h.world.claimVehicle(5, 'passenger');
        const next = vehicleUpdate(3, 5, 10);
        if (next.type !== 'vehicle') throw new Error('expected driver fixture');
        next.data.Health = 200;
        h.session.receive(next);
        h.world.tick(1100);
        h.world.tick(1150);
        expect(h.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(5);
        expect(h.world.vehicleEntityOf(5)!.healthOf()).toBe(200);
        expect(h.world.playerEntityOf(3)).toBeNull();
      });

      it('keeps driverless passenger pose fallback after a remote rider skin fails to load', async () => {
        const h = harness(true, { failSkins: new Set([287]) });
        h.session.streamInVehicle(streamInFixture(5, 560));
        h.session.receive(passengerUpdate(3, 5, 1, 0));
        h.world.tick(1000);
        await flush();
        expect(h.world.playerEntityOf(3)).toBeNull();
        h.world.claimVehicle(5, 'passenger');
        h.session.receive(passengerUpdate(3, 5, 1, 10));
        h.world.tick(1100);
        h.world.tick(1150);
        expect(h.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(5);
      });

      describe('queued vehicle receipt lifetimes', () => {
        const types = ['vehicle', 'passenger', 'unoccupied', 'trailer'] as const;
        const update = (type: (typeof types)[number], x: number): RemoteUpdate => {
          if (type === 'vehicle') return vehicleUpdate(3, 5, x);
          if (type === 'passenger') return passengerUpdate(3, 5, 1, x);
          const common = { PlayerID: 3, Position: { x, y: 0, z: 13 }, VehicleID: 5, Velocity: { x: 0, y: 0, z: 0 } };
          if (type === 'trailer')
            return {
              data: { ...common, Quat: { w: 1, x: 0, y: 0, z: 0 }, TurnVelocity: { x: 0, y: 0, z: 0 } },
              playerId: 3,
              type,
            };

          return {
            data: {
              ...common,
              AngularVelocity: { x: 0, y: 0, z: 0 },
              Health: 1000,
              Roll: { x: 1, y: 0, z: 0 },
              Rotation: { x: 0, y: 1, z: 0 },
              SeatID: 0,
            },
            playerId: 3,
            type,
          };
        };
        describe('negative cases', () => {
          it.each(types)(
            'drops queued old %s x100 before same-id generation2 can be moved from its seed x0',
            (type) => {
              const h = harness();
              h.session.streamInVehicle({ ...streamInFixture(5, 560), StreamGeneration: 1 });
              h.world.tick(1000);
              const previous = h.world.vehicleEntityOf(5);
              h.world.claimVehicle(5, 'passenger');
              h.session.receive(update(type, 100));
              h.session.streamInVehicle({ ...streamInFixture(5, 560), StreamGeneration: 2 });
              h.world.tick(1100);
              h.world.tick(1200);
              expect(h.world.vehicleEntityOf(5)).not.toBe(previous);
              expect(h.world.isVehicleClaimed(5)).toBe(false);
              expect(h.world.vehiclePoseOf(5)!.position.x).toBe(0);
              expect(h.world.playerEntityOf(3)).toBeNull();
            },
          );
          it('captures scalar lifetime values before the original pool row is mutated', () => {
            const h = harness();
            const remote = { ...streamInFixture(5, 560), StreamGeneration: 1 };
            h.session.streamInVehicle(remote);
            h.world.tick(1000);
            h.session.receive(vehicleUpdate(3, 5, 100));
            remote.StreamGeneration = 2;
            h.world.tick(1100);
            h.world.tick(1200);
            expect(h.world.vehiclePoseOf(5)!.position.x).toBe(0);
          });
          it('rejects a queued known-lifetime vehicle after streamout instead of spawning its old seated ped', () => {
            const h = harness();
            h.session.streamInVehicle({ ...streamInFixture(5, 560), StreamGeneration: 1 });
            h.world.tick(1000);
            h.session.receive(vehicleUpdate(3, 5, 100));
            h.session.streamOutVehicle(5);
            h.world.tick(1100);
            expect(h.world.vehicleEntityOf(5)).toBeNull();
            expect(h.world.playerEntityOf(3)).toBeNull();
          });
          it('prefers a versioned first stream seed over a preceding packet with an unknown lifetime', () => {
            const h = harness();
            h.session.receive(vehicleUpdate(3, 5, 100));
            h.session.streamInVehicle({ ...streamInFixture(5, 560), StreamGeneration: 1 });
            h.world.tick(1000);
            h.world.tick(1100);
            expect(h.world.vehiclePoseOf(5)!.position.x).toBe(0);
          });
          it('rejects a queued old model even when the legacy pool has no generation', () => {
            const h = harness();
            h.session.streamInVehicle(streamInFixture(5, 560));
            h.world.tick(1000);
            h.session.receive(vehicleUpdate(3, 5, 100));
            h.session.streamInVehicle(streamInFixture(5, 411));
            h.world.tick(1100);
            h.world.tick(1200);
            expect(h.world.vehiclePoseOf(5)!.position.x).toBe(0);
          });
        });
        describe('positive cases', () => {
          it.each(types)(
            'applies current %s received after replacement while rejecting only the old queued generation',
            (type) => {
              const h = harness();
              h.session.streamInVehicle({ ...streamInFixture(5, 560), StreamGeneration: 1 });
              h.world.tick(1000);
              h.session.receive(update(type, 100));
              h.session.streamInVehicle({ ...streamInFixture(5, 560), StreamGeneration: 2 });
              h.session.receive(update(type, 5));
              h.world.tick(1100);
              h.world.tick(1200);
              expect(h.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(5);
            },
          );
          it('preserves packet-before-pool legacy behavior and accepts later identifiable versioned packets', () => {
            const legacy = harness();
            legacy.session.receive(vehicleUpdate(3, 5, 100));
            legacy.session.streamInVehicle(streamInFixture(5, 560));
            legacy.world.tick(1000);
            legacy.world.tick(1100);
            expect(legacy.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(100);
            const current = harness();
            current.session.receive(vehicleUpdate(3, 5, 100));
            current.session.streamInVehicle({ ...streamInFixture(5, 560), StreamGeneration: 1 });
            current.world.tick(1000);
            current.session.receive(vehicleUpdate(3, 5, 5));
            current.world.tick(1100);
            current.world.tick(1200);
            expect(current.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(5);
          });
        });
      });

      it('retires an identical same-id stream lifetime and its claim even when its pose and model do not change', async () => {
        const h = harness();
        const initial = { ...streamInFixture(5, 560), StreamGeneration: 1 };
        h.session.streamInVehicle(initial);
        h.world.tick(1000);
        await flush();
        const previous = h.world.vehicleEntityOf(5)!;
        h.world.claimVehicle(5, 'driver');
        h.session.streamInVehicle({ ...initial, StreamGeneration: 2 });
        h.world.tick(1100);
        await flush();
        expect(h.world.vehicleEntityOf(5)).not.toBe(previous);
        expect(previous.wrapper.parent).toBeNull();
        expect(previous.wrapper.children).toHaveLength(0);
        expect(h.world.isVehicleClaimed(5)).toBe(false);
        expect(h.loadedVehicles).toHaveLength(2);
        const replacement = h.world.vehicleEntityOf(5)!;
        h.world.tick(1200);
        expect(h.world.vehicleEntityOf(5)).toBe(replacement);
        expect(h.loadedVehicles).toHaveLength(2);
      });

      it('replaces the chassis and drops its old claim when a different model reuses the id between ticks', async () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 560));
        h.world.tick(1000);
        await flush();
        const previous = h.world.vehicleEntityOf(5)!;
        h.world.claimVehicle(5, 'passenger');
        h.session.streamInVehicle({
          ...streamInFixture(5, 411),
          Health: 600,
          Position: { x: 40, y: 2, z: 13 },
        });
        h.world.tick(1100);
        await flush();
        expect(h.world.vehicleEntityOf(5)).not.toBe(previous);
        expect(previous.wrapper.parent).toBeNull();
        expect(previous.wrapper.children).toHaveLength(0);
        expect(h.world.isVehicleClaimed(5)).toBe(false);
        expect(h.loadedVehicles.map((vehicle) => vehicle.ModelID)).toEqual([560, 411]);
        expect(h.world.vehicleEntityOf(5)!.healthOf()).toBe(600);
        expect(h.world.vehiclePoseOf(5)!.position).toMatchObject({ x: 40, y: 2, z: 13 });
        expect(vehicleWrapperOf(h).visible).toBe(true);
      });

      it('does not turn a presentation claim into outgoing driver state or a stale twin resume', () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 560));
        h.session.receive(vehicleUpdate(3, 5, 0));
        h.world.tick(1000);
        h.world.claimVehicle(5, 'passenger');
        h.session.receive(vehicleUpdate(3, 5, 10));
        h.world.tick(1100);
        h.world.tick(1150);
        expect(h.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(5);
        expect(h.session.vehicleStates.every((state) => state === null)).toBe(true);

        h.world.releaseVehicle(5, { position: { x: -100, y: -100, z: -100 } });
        expect(h.world.isVehicleClaimed(5)).toBe(false);
        expect(vehicleWrapperOf(h).visible).toBe(true);
        expect(h.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(5);
        h.world.tick(1200);
        expect(h.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(10);
      });

      it('drops passenger claims on stream-out and does not apply them to a reused id', () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 560));
        h.world.tick(1000);
        h.world.claimVehicle(5, 'passenger');
        const previous = h.world.vehicleEntityOf(5);
        h.session.streamOutVehicle(5);
        h.world.tick(1100);
        expect(h.world.isVehicleClaimed(5)).toBe(false);
        expect(h.world.vehiclePoseOf(5)).toBeNull();
        h.session.streamInVehicle(streamInFixture(5, 411));
        h.world.tick(1200);
        expect(h.world.vehicleEntityOf(5)).not.toBe(previous);
        expect(vehicleWrapperOf(h).visible).toBe(true);
        h.world.claimVehicle(5, 'passenger');
        h.world.dispose();
        expect(h.world.isVehicleClaimed(5)).toBe(false);
        expect(h.world.vehicleEntityOf(5)).toBeNull();
      });
    });

    describe('positive cases', () => {
      it('keeps received turns interpolated and seats the actual remote driver on the hidden chassis', async () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 560));
        h.session.receive(vehicleUpdate(3, 5, 0));
        h.world.tick(1000);
        await flush();
        h.world.claimVehicle(5, 'passenger');
        h.world.vehicleEntityOf(5)!.setTwinPose({ x: -100, y: -100, z: -100 });
        const next = vehicleUpdate(3, 5, 10);
        if (next.type !== 'vehicle') throw new Error('expected driver fixture');
        next.data.Rotation = { w: Math.SQRT1_2, x: 0, y: 0, z: Math.SQRT1_2 };
        next.data.Health = 240;
        h.session.receive(next);
        h.session.receive(passengerUpdate(4, 5, 2, 999));
        h.world.tick(1100);
        h.world.tick(1150);

        const pose = h.world.vehiclePoseOf(5)!;
        const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 4);
        expect(pose.position.x).toBeCloseTo(5);
        expect(pose.rotation.angleTo(turn)).toBeCloseTo(0);
        expect(vehicleWrapperOf(h).visible).toBe(false);
        expect(h.world.vehicleEntityOf(5)!.healthOf()).toBe(240);
        const expectedSeat = new Vector3(-0.5, 0.2, -0.1).applyQuaternion(turn).add(pose.position);
        const driver = h.world.playerEntityOf(3)!;
        expect(driver.age(1150)).toBe(50);
        expect(driver.wrapper.position.distanceTo(expectedSeat)).toBeCloseTo(0);
        expect(driver.wrapper.quaternion.angleTo(turn)).toBeCloseTo(0);
      });

      it('retains passenger mode before first stream-in and follows script pose through hidden interiors', () => {
        const h = harness();
        h.world.claimVehicle(5, 'passenger');
        h.session.streamInVehicle(streamInFixture(5, 560));
        h.world.tick(1000);
        expect(h.world.vehicleEntityOf(5)!.isDriverClaimed()).toBe(false);
        h.world.applyVehicleEvent({ data: { InteriorID: 5, VehicleID: 5 }, type: 'interior' }, 1050);
        h.world.applyVehicleEvent(
          { data: { position: { x: 30, y: 4, z: 1000 }, VehicleID: 5 }, type: 'position' },
          1100,
        );
        h.world.applyVehicleEvent({ data: { angle: 90, VehicleID: 5 }, type: 'zAngle' }, 1100);
        h.world.tick(1100);
        expect(h.world.vehiclePoseOf(5)!.position).toMatchObject({ x: 30, y: 4, z: 1000 });
        expect(h.world.vehiclePoseOf(5)!.rotation.z).toBeCloseTo(Math.SQRT1_2);
        h.world.releaseVehicle(5);
        expect(vehicleWrapperOf(h).visible).toBe(false);
        h.world.applyVehicleEvent({ data: { InteriorID: 0, VehicleID: 5 }, type: 'interior' }, 1200);
        expect(vehicleWrapperOf(h).visible).toBe(true);
      });
    });
  });

  describe('remote passengers (packet 211 relays)', () => {
    const playerWrapper = (h: WorldHarness, id: number): Object3D => {
      const wrapper = h.entityRoot.children.find((child) => child.name === `RemotePlayer:player${id}`);

      expect(wrapper).toBeDefined();

      return wrapper!;
    };

    it('a passenger relay does not move a claimed vehicle (the twin owns the pose)', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      await Promise.resolve(); // body load resolution
      h.world.claimVehicle(5);
      h.session.receive(passengerUpdate(3, 5, 1, 40)); // relayed even while our twin drives
      h.world.tick(1100);

      expect(vehicleWrapperOf(h).position.x).toBeCloseTo(0); // held at the RPC 164 seed
    });

    it('seats a passenger at the relayed seat while the driver sync moves the car', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(vehicleUpdate(4, 5, 0)); // remote driver
      h.session.receive(passengerUpdate(3, 5, 1, 0)); // rides the FRONT PASSENGER seat
      h.world.tick(1000);
      await Promise.resolve(); // ped load resolution
      h.session.receive(vehicleUpdate(4, 5, 10));
      h.session.receive(passengerUpdate(3, 5, 1, 10));
      h.world.tick(1100); // newest snapshots landed: still rendering the previous pose
      h.world.tick(1150); // halfway: vehicle x = 5

      expect(vehicleWrapperOf(h).position.x).toBeCloseTo(5, 0);
      const driver = playerWrapper(h, 4);
      expect(driver.position.x).toBeCloseTo(5 - 0.5, 0); // driver seat offset [−0.5, 0.2] at yaw 0
      expect(driver.position.y).toBeCloseTo(0.2, 0);
      const passenger = playerWrapper(h, 3);
      expect(passenger.position.x).toBeCloseTo(5 + 0.5, 0); // seat 1 mirrors to the +X side
      expect(passenger.position.y).toBeCloseTo(0.2, 0);
    });

    it('seats a rear passenger behind the front row (no rear dummy → fallback offset)', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(vehicleUpdate(4, 5, 0));
      h.session.receive(passengerUpdate(3, 5, 2, 0)); // rear-left seat
      h.world.tick(1000);
      await Promise.resolve();
      h.world.tick(1200); // single-snapshot hold clamps to the seed pose

      const passenger = playerWrapper(h, 3);
      expect(passenger.position.x).toBeCloseTo(-0.5, 0); // even seats stay on the driver (−X) side
      expect(passenger.position.y).toBeCloseTo(0.2 - 1.2, 0); // one rear row behind the front seats
    });

    it('seeds a driverless ride from passenger positions (parked/NPC-driven car)', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495)); // seeded at x = 0
      h.session.receive(passengerUpdate(3, 5, 1, 0));
      h.world.tick(1000);
      h.session.receive(passengerUpdate(3, 5, 1, 12));
      h.world.tick(1100); // newest snapshot landed: still rendering the previous pose
      expect(vehicleWrapperOf(h).position.x).toBeCloseTo(0);
      h.world.tick(1150); // halfway between the two relayed positions

      expect(vehicleWrapperOf(h).position.x).toBeCloseTo(6, 0);
      expect(playerWrapper(h, 3).position.x).toBeCloseTo(6 + 0.5, 0); // riding the interpolated pose
    });

    it('unseats the passenger when their foot sync resumes (exited the car)', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(vehicleUpdate(4, 5, 8));
      h.session.receive(passengerUpdate(3, 5, 1, 8));
      h.world.tick(1000);
      await Promise.resolve();
      h.session.receive(footUpdate(3, 8, 0));
      h.world.tick(1100);

      expect(playerWrapper(h, 3).position.x).toBeCloseTo(8); // own interpolation again, not the seat anchor
    });

    it('keeps a long-riding passenger alive (211 replaces their foot sync)', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.session.receive(passengerUpdate(3, 5, 1, 0));
      h.world.tick(1000);
      await Promise.resolve();
      for (let t = 1500; t <= 1000 + 10_001; t += 500) {
        h.session.receive(passengerUpdate(3, 5, 1, 0));
        h.world.tick(t); // every relay refreshes the staleness clock
      }

      expect(playerWrapper(h, 3)).toBeDefined(); // past the plain-stale window, still riding
    });

    it('seats a passenger on the live twin pose while the local player drives (claimed)', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      await Promise.resolve(); // body load resolution
      h.world.claimVehicle(5);
      h.localVehicle.value = {
        position: { x: 30, y: 2, z: 13 },
        rotation: { w: 1, x: 0, y: 0, z: 0 },
        vehicleId: 5,
      };
      h.session.receive(passengerUpdate(3, 5, 1, 0));
      h.world.tick(1100);

      const passenger = playerWrapper(h, 3);
      expect(passenger.position.x).toBeCloseTo(30 + 0.5, 0); // twin pose + mirrored seat offset
      expect(passenger.position.y).toBeCloseTo(2 + 0.2, 0);
      expect(vehicleWrapperOf(h).position.x).toBeCloseTo(0); // the hidden entity never moved
    });
  });

  describe('remote weapon FX (aim pose, tracers, death)', () => {
    const playerWrapper = (h: WorldHarness): Object3D => {
      const wrapper = h.entityRoot.children.find((child) => child.name.startsWith('RemotePlayer'));

      expect(wrapper).toBeDefined();

      return wrapper!;
    };

    it('poses the aimer to face the aim direction (foot sync keeps positioning)', () => {
      const h = harness();
      h.session.receive(footUpdate(3, 0, Math.PI / 2)); // walking north-west, say
      h.world.tick(1000);
      h.session.receive(aimUpdate(3, 1, 0)); // aiming east
      h.world.tick(2000); // far past the previous render: the aim pose snapped in

      const wrapper = playerWrapper(h);
      const forward = new Vector3(0, 1, 0).applyQuaternion(wrapper.quaternion);
      expect(Math.atan2(-forward.x, forward.y)).toBeCloseTo(-Math.PI / 2); // faces east now
      expect(wrapper.position.x).toBeCloseTo(0); // position still the foot sync's
      expect(wrapper.getObjectByName('RemoteAimMarker')!.visible).toBe(true);
    });

    it('draws a tracer for a relayed bullet even with no entity for the shooter', () => {
      const h = harness();
      h.session.receive(bulletUpdate(9, 0, 10));
      h.world.tick(1000);

      const tracers = h.entityRoot.getObjectByName('RemoteTracers');
      expect(tracers).toBeDefined();
      const flying = tracers!.children.filter((child) => child.visible);
      expect(flying).toHaveLength(1);
      expect(flying[0].position.x).toBeCloseTo(5); // midpoint of origin → hit
      expect(flying[0].position.z).toBeCloseTo(14); // GTA Z-up used as-is (native entity root)
    });

    it('recycles the tracer pool across shots (no growth)', () => {
      const h = harness();
      h.session.receive(bulletUpdate(9, 0, 10));
      h.world.tick(1000);
      h.world.tick(1200); // 200 ms later: the first tracer finished fading
      const tracers = h.entityRoot.getObjectByName('RemoteTracers')!;
      expect(tracers.children.filter((child) => child.visible)).toHaveLength(0);

      h.session.receive(bulletUpdate(9, 20, 30));
      h.world.tick(1300);
      const flying = tracers.children.filter((child) => child.visible);
      expect(flying).toHaveLength(1);
      expect(tracers.children.length).toBe(24); // the pool never grew
      expect(flying[0].position.x).toBeCloseTo(25);
    });

    it('topples a remote on death and stands them back up on respawn sync', () => {
      const h = harness();
      h.session.receive(footUpdate(3, 0, 0));
      h.world.tick(1000);
      h.session.receive({ playerId: 3, type: 'death' });
      h.world.tick(2000); // the death drains: the fall starts
      h.world.tick(2500); // the 500 ms fall completes
      const wrapper = playerWrapper(h);
      const up = new Vector3(0, 0, 1).applyQuaternion(wrapper.quaternion);
      expect(up.z).toBeCloseTo(0); // lying flat
      expect(up.y).toBeCloseTo(-1); // on its back

      h.session.receive(footUpdate(3, 40, Math.PI / 2)); // respawned elsewhere
      h.world.tick(3000); // newest snapshot just landed: previous pose rendered, upright
      const stoodUp = new Vector3(0, 0, 1).applyQuaternion(wrapper.quaternion);
      expect(stoodUp.z).toBeCloseTo(1);
      h.world.tick(5000); // interpolation span passed: at the respawn pose
      expect(wrapper.position.x).toBeCloseTo(40);
    });

    it('does not spawn an entity for aim or death alone (no pose to override)', () => {
      const h = harness();
      h.session.receive(aimUpdate(5, 1, 0));
      h.session.receive({ playerId: 5, type: 'death' });
      h.world.tick(1000);

      expect(h.entityRoot.children.filter((child) => child.name.startsWith('RemotePlayer'))).toHaveLength(0);
    });
  });

  describe('stream in / stream out (RPC 32 / 163)', () => {
    describe('negative cases', () => {
      it('a stream-out for a remote we never rendered is a no-op', () => {
        const h = harness();
        h.session.receive({ playerId: 3, type: 'streamOut' });
        h.world.tick(1000);

        expect(h.entityRoot.children).toHaveLength(0);
      });

      it('disposes the ped at once on stream-out (no stale ghost)', async () => {
        const h = harness();
        h.session.receive(streamInUpdate(3, 5, 6, 0));
        h.world.tick(1000);
        await Promise.resolve();
        expect(h.world.playerEntityOf(3)).not.toBeNull();

        h.session.receive({ playerId: 3, type: 'streamOut' });
        h.world.tick(1100);
        expect(h.world.playerEntityOf(3)).toBeNull();
        expect(h.entityRoot.children.filter((child) => child.name.startsWith('RemotePlayer'))).toHaveLength(0);
      });

      it('a failed ped load blocks the id only until its stream-out (a re-stream retries the new skin)', async () => {
        const h = harness(true, { failSkins: new Set([287]) });
        h.session.receive(streamInUpdate(3, 0, 0, 0));
        h.world.tick(1000);
        await flush();
        expect(h.world.playerEntityOf(3)).toBeNull();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1100);
        expect(h.world.playerEntityOf(3)).toBeNull(); // still blocked

        h.session.receive({ playerId: 3, type: 'streamOut' });
        h.info.set(3, { color: null, name: 'player3', skin: 50 });
        h.session.receive(streamInUpdate(3, 0, 0, 0));
        h.world.tick(1200);
        expect(h.world.playerEntityOf(3)).not.toBeNull();
        expect(h.loadedSkins).toEqual([287, 50]);
      });
    });

    describe('positive cases', () => {
      it('spawns the ped at the stream-in pose (Angle in DEGREES) before any sync packet', async () => {
        const h = harness();
        h.session.receive(streamInUpdate(3, 5, 6, 90));
        h.world.tick(1000);
        await Promise.resolve();

        const wrapper = h.world.playerEntityOf(3)!.wrapper;
        expect(wrapper.position.x).toBeCloseTo(5);
        expect(wrapper.position.y).toBeCloseTo(6);
        const yaw90 = new Quaternion(0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4));
        expect(Math.abs(wrapper.quaternion.dot(yaw90))).toBeCloseTo(1, 5);
        expect(h.peds[0].parent).toBe(wrapper);
      });

      it('a streamed-in remote outlives the stale window without any sync (the seed counts as fresh)', () => {
        const h = harness();
        h.session.receive(streamInUpdate(3, 5, 6, 0));
        h.world.tick(1000);
        h.world.tick(1000 + 29_000);
        expect(h.world.playerEntityOf(3)).not.toBeNull();

        h.world.tick(1000 + 30_001);
        expect(h.world.playerEntityOf(3)).toBeNull(); // the safety net still applies
      });

      it('a stream-in for a remote already rendered jumps it to the new pose', () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        h.session.receive(streamInUpdate(3, 40, 0, 0));
        h.world.tick(1100);

        expect(h.world.playerEntityOf(3)!.wrapper.position.x).toBeCloseTo(40);
      });
    });
  });

  describe('enter/exit vehicle announcements (RPC 26 / 154)', () => {
    describe('negative cases', () => {
      it('announcements for a remote we do not render are dropped (no entity spawns)', () => {
        const h = harness();
        h.session.receive({ data: { passenger: false, vehicleId: 5 }, playerId: 3, type: 'enterVehicle' });
        h.session.receive({ data: { vehicleId: 5 }, playerId: 3, type: 'exitVehicle' });
        h.world.tick(1000);

        expect(h.world.playerEntityOf(3)).toBeNull();
      });
    });

    describe('positive cases', () => {
      it('tracks the announced vehicle until the remote is seated; an exit clears it', () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.session.receive({ data: { passenger: false, vehicleId: 5 }, playerId: 3, type: 'enterVehicle' });
        h.world.tick(1000);
        const entity = h.world.playerEntityOf(3)!;
        expect(entity.enteringVehicleOf()).toBe(5);

        h.session.streamInVehicle(streamInFixture(5, 495));
        h.session.receive(vehicleUpdate(3, 5, 0));
        h.world.tick(1100);
        expect(entity.enteringVehicleOf()).toBeNull(); // seated: the announcement played out

        h.session.receive({ data: { passenger: true, vehicleId: 5 }, playerId: 3, type: 'enterVehicle' });
        h.session.receive({ data: { vehicleId: 5 }, playerId: 3, type: 'exitVehicle' });
        h.world.tick(1200);
        expect(entity.enteringVehicleOf()).toBeNull();
      });
    });
  });

  describe('pool changes reach live entities (skin / name / colour / RPC 80)', () => {
    describe('negative cases', () => {
      it('does not reload the ped while the pool skin is unchanged', async () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        await Promise.resolve();
        h.world.tick(1100);
        h.world.tick(1200);

        expect(h.loadedSkins).toEqual([287]);
      });

      it('a failed skin reload keeps the previous ped (no retry until the pool skin changes again)', async () => {
        const h = harness(true, { failSkins: new Set([999]) });
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        await Promise.resolve();
        const entity = h.world.playerEntityOf(3)!;
        h.info.set(3, { color: 0xff0000ff, name: 'player3', skin: 999 });
        h.world.tick(1100);
        await flush();
        h.world.tick(1200);

        expect(h.world.playerEntityOf(3)).toBe(entity);
        expect(h.peds[0].parent).toBe(entity.wrapper);
        expect(h.loadedSkins).toEqual([287, 999]);
      });

      it('drops a stale ped load that lands after a newer skin request', async () => {
        const h = harness(true, { deferPeds: true });
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000); // skin 287 requested (held)
        h.info.set(3, { color: 0xff0000ff, name: 'player3', skin: 50 });
        h.world.tick(1100); // skin 50 waits behind skin 287
        expect(h.loadedSkins).toEqual([287]);
        h.resolvePeds();
        await flush(); // stale 287 drops; skin 50 starts
        h.resolvePeds();
        await flush();

        const entity = h.world.playerEntityOf(3)!;
        expect(h.loadedSkins).toEqual([287, 50]);
        expect(h.peds[0].parent).toBeNull(); // the stale 287 ped was discarded
        expect(h.peds[1].parent).toBe(entity.wrapper);
      });
    });

    describe('positive cases', () => {
      it('reloads the ped when the pool skin changes and swaps the model', async () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        await flush();
        const entity = h.world.playerEntityOf(3)!;
        expect(h.peds[0].parent).toBe(entity.wrapper);

        h.info.set(3, { color: 0xff0000ff, name: 'player3', skin: 50 });
        h.world.tick(1100);
        await flush();
        expect(h.loadedSkins).toEqual([287, 50]);
        expect(h.peds[0].parent).toBeNull(); // the old model left the wrapper
        expect(h.peds[1].parent).toBe(entity.wrapper);
        h.world.tick(1200);
        expect(h.loadedSkins).toEqual([287, 50]); // settled: no further reload
      });

      it('rebuilds the nametag on a name/colour change and applies the RPC 80 visibility', () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        const entity = h.world.playerEntityOf(3)!;
        expect(entity.wrapper.getObjectByName('tag:player3')).toBeDefined();

        h.info.set(3, { color: 0x00ff00ff, name: 'renamed', nametagHidden: true, skin: 287 });
        h.world.tick(1100);
        expect(entity.wrapper.name).toBe('RemotePlayer:renamed');
        expect(entity.wrapper.getObjectByName('tag:player3')).toBeUndefined();
        const tag = entity.wrapper.getObjectByName('tag:renamed')!;
        expect(tag.visible).toBe(false);

        h.info.set(3, { color: 0x00ff00ff, name: 'renamed', nametagHidden: false, skin: 287 });
        h.world.tick(1200);
        expect(tag.visible).toBe(true);
        expect(h.loadedSkins).toEqual([287]); // a name change never reloads the ped
      });
    });
  });

  describe('script vehicle events (RPC 147/159/160/24/123/106/136/65/57)', () => {
    describe('negative cases', () => {
      it('ignores events for a vehicle that is not streamed in (the pool patch seeds its spawn)', () => {
        const h = harness();
        h.world.applyVehicleEvent({ data: { position: { x: 50, y: 0, z: 13 }, VehicleID: 5 }, type: 'position' }, 1000);
        h.world.applyVehicleEvent({ data: { health: 10, VehicleID: 5 }, type: 'health' }, 1000);
        h.world.tick(1000);

        expect(h.world.vehicleEntityOf(5)).toBeNull();
      });

      it('velocity names no vehicle (it targets the one WE drive) and is ignored here', () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 495));
        h.world.tick(1000);
        h.world.applyVehicleEvent({ data: { Type: 0, Velocity: { x: 9, y: 0, z: 0 } }, type: 'velocity' }, 1000);
        h.world.tick(1100);

        expect(h.world.vehiclePoseOf(5)!.position.x).toBeCloseTo(0);
      });

      it('a claimed vehicle ignores position/zAngle (the twin owns the pose) but records health', () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 495));
        h.world.tick(1000);
        h.world.claimVehicle(5);
        h.world.applyVehicleEvent({ data: { position: { x: 50, y: 0, z: 13 }, VehicleID: 5 }, type: 'position' }, 1000);
        h.world.applyVehicleEvent({ data: { angle: 90, VehicleID: 5 }, type: 'zAngle' }, 1000);
        h.world.applyVehicleEvent({ data: { health: 200, VehicleID: 5 }, type: 'health' }, 1000);
        h.world.tick(1100);

        const entity = h.world.vehicleEntityOf(5)!;
        expect(entity.wrapper.position.x).toBeCloseTo(0);
        expect(entity.wrapper.quaternion.w).toBeCloseTo(1);
        expect(entity.healthOf()).toBe(200);
        expect(entity.isSmoking()).toBe(true);
      });
    });

    describe('positive cases', () => {
      it('position teleports the entity (a jump, not a slide from the previous pose)', () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 495));
        h.session.receive(vehicleUpdate(3, 5, 0));
        h.world.tick(1000);
        h.world.applyVehicleEvent({ data: { position: { x: 50, y: 2, z: 13 }, VehicleID: 5 }, type: 'position' }, 1100);
        h.world.tick(1100);

        const pose = h.world.vehiclePoseOf(5)!;
        expect(pose.position.x).toBeCloseTo(50);
        expect(pose.position.y).toBeCloseTo(2);
      });

      it('zAngle (DEGREES) turns the entity in place', () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 495));
        h.session.receive(vehicleUpdate(3, 5, 12));
        h.world.tick(1000);
        h.world.applyVehicleEvent({ data: { angle: 90, VehicleID: 5 }, type: 'zAngle' }, 1100);
        h.world.tick(1100);

        const pose = h.world.vehiclePoseOf(5)!;
        expect(pose.position.x).toBeCloseTo(12);
        const yaw90 = new Quaternion(0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4));
        expect(Math.abs(pose.rotation.dot(yaw90))).toBeCloseTo(1, 5);
      });

      it('health/death drive the smoking and wrecked flags; the rest is stored verbatim', () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 495));
        h.session.receive(vehicleUpdate(3, 5, 12));
        h.world.tick(1000);
        const entity = h.world.vehicleEntityOf(5)!;
        expect(entity.healthOf()).toBe(1000);

        h.world.applyVehicleEvent({ data: { health: 250, VehicleID: 5 }, type: 'health' }, 1100);
        expect(entity.isSmoking()).toBe(true);
        expect(entity.isWrecked()).toBe(false);
        h.world.applyVehicleEvent({ data: { VehicleID: 5 }, type: 'death' }, 1100);
        expect(entity.isWrecked()).toBe(true);
        expect(entity.isSmoking()).toBe(false);
        h.world.tick(1200);
        expect(entity.wrapper.position.x).toBeCloseTo(12); // the wreck holds its pose

        const damage = { DoorStatus: 1, LightStatus: 2, PanelStatus: 3, TyreStatus: 4, VehicleID: 5 };
        h.world.applyVehicleEvent({ data: { params: paramsFixture(), VehicleID: 5 }, type: 'params' }, 1200);
        h.world.applyVehicleEvent({ data: { plate: 'OPENSA', VehicleID: 5 }, type: 'plate' }, 1200);
        h.world.applyVehicleEvent({ data: damage, type: 'damageStatus' }, 1200);
        h.world.applyVehicleEvent({ data: { InteriorID: 7, VehicleID: 5 }, type: 'interior' }, 1200);
        h.world.applyVehicleEvent({ data: { Component: 1010, VehicleID: 5 }, type: 'removeComponent' }, 1200);
        expect(entity.paramsOf()).toEqual(paramsFixture());
        expect(entity.plateOf()).toBe('OPENSA');
        expect(entity.damageStatusOf()).toEqual(damage);
        expect(entity.interiorOf()).toBe(7);
        expect([...entity.removedComponentsOf()]).toEqual([1010]);
      });
    });
  });

  describe('chat bubbles (RPC 59)', () => {
    describe('negative cases', () => {
      it('a bubble for a remote we do not render is tracked but draws nothing', () => {
        const h = harness();
        h.world.applyChatBubble(bubbleEvent(3, 'hello', 5000), 1000);
        h.world.tick(1000);

        expect(h.world.playerEntityOf(3)).toBeNull();
        expect(h.bubbleColors).toEqual([]);
      });

      it('an already-expired bubble (ExpireTime 0) attaches no sprite', () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        h.world.applyChatBubble(bubbleEvent(3, 'blink', 0), 1000);

        expect(h.world.playerEntityOf(3)!.hasBubble()).toBe(false);
      });

      it('without a bubble builder the bubble is tracked only', () => {
        const h = harness(true, { bubbles: false });
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        h.world.applyChatBubble(bubbleEvent(3, 'hello', 5000), 1000);
        h.world.tick(1100);

        expect(h.world.playerEntityOf(3)!.hasBubble()).toBe(false);
      });
    });

    describe('positive cases', () => {
      it('hangs the sprite above the nametag and removes (disposing) it at expiry', () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        h.world.applyChatBubble(bubbleEvent(3, 'hello', 3000), 1000);
        const entity = h.world.playerEntityOf(3)!;
        const sprite = entity.wrapper.getObjectByName('bubble:hello')!;
        expect(sprite.position.z).toBeGreaterThan(1.6);
        expect(h.bubbleColors).toEqual([0x112233ff]);

        h.world.tick(3999);
        expect(entity.hasBubble()).toBe(true);
        h.world.tick(4000);
        expect(entity.hasBubble()).toBe(false);
        expect(entity.wrapper.getObjectByName('bubble:hello')).toBeUndefined();
        expect(h.disposedBubbles).toEqual(['hello']);
      });

      it('a new bubble replaces (and disposes) the previous one at once', () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        h.world.applyChatBubble(bubbleEvent(3, 'first', 5000), 1000);
        h.world.applyChatBubble(bubbleEvent(3, 'second', 5000), 1100);
        h.world.tick(1100);

        const entity = h.world.playerEntityOf(3)!;
        expect(entity.wrapper.getObjectByName('bubble:first')).toBeUndefined();
        expect(entity.wrapper.getObjectByName('bubble:second')).toBeDefined();
        expect(h.disposedBubbles).toEqual(['first']);
      });

      it('culls the bubble past its DrawDistance from the local player', () => {
        const h = harness(); // the local player stands at (1, 2, 3); the remote at (10, 0, 13): ~13.6 away
        h.session.receive(footUpdate(3, 10, 0));
        h.world.tick(1000);
        h.world.applyChatBubble(bubbleEvent(3, 'far', 5000, 10), 1000);
        h.world.tick(1100);
        const entity = h.world.playerEntityOf(3)!;
        expect(entity.wrapper.getObjectByName('bubble:far')!.visible).toBe(false);

        h.world.applyChatBubble(bubbleEvent(3, 'near', 5000, 20), 1200);
        h.world.tick(1200);
        expect(entity.wrapper.getObjectByName('bubble:near')!.visible).toBe(true);
      });

      it('a stream-out takes the bubble with the entity', () => {
        const h = harness();
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1000);
        h.world.applyChatBubble(bubbleEvent(3, 'bye', 5000), 1000);
        h.session.receive({ playerId: 3, type: 'streamOut' });
        h.world.tick(1100);

        expect(h.disposedBubbles).toEqual(['bye']);
        h.session.receive(footUpdate(3, 0, 0));
        h.world.tick(1200);
        expect(h.world.playerEntityOf(3)!.hasBubble()).toBe(false); // the store forgot it too
      });
    });
  });
});

describe('MpWorld global nametag permission', () => {
  describe('negative cases', () => {
    it('hides tags before first rendering while retaining the actual remote entity and ped', async () => {
      const h = harness();
      h.session.showNameTags = false;
      h.session.receive(footUpdate(3, 0, 0));
      h.world.tick(1000);
      const entity = h.world.playerEntityOf(3)!;
      const tag = entity.wrapper.getObjectByName('tag:player3')!;
      expect(tag.visible).toBe(false);
      expect(entity.wrapper.parent).toBe(h.entityRoot);
      await flush();
      expect(h.peds[0].parent).toBe(entity.wrapper);
      expect(entity.wrapper.visible).toBe(true);
      h.world.dispose();
    });

    it('does not let per-player show or rebuilt labels override a disabled global welcome', () => {
      const h = harness();
      h.session.showNameTags = false;
      h.info.set(3, { color: 0xff0000ff, name: 'player3', nametagHidden: false, skin: 287 });
      h.session.receive(footUpdate(3, 0, 0));
      h.world.tick(1000);
      const entity = h.world.playerEntityOf(3)!;
      expect(entity.wrapper.getObjectByName('tag:player3')!.visible).toBe(false);
      h.info.set(3, { color: 0x00ff00ff, name: 'renamed', nametagHidden: false, skin: 50 });
      h.world.tick(1100);
      expect(entity.wrapper.getObjectByName('tag:renamed')!.visible).toBe(false);
      h.info.set(3, { color: 0x00ff00ff, name: 'renamed', nametagHidden: true, skin: 50 });
      h.world.tick(1200);
      h.info.set(3, { color: 0x00ff00ff, name: 'renamed', nametagHidden: false, skin: 50 });
      h.world.tick(1300);
      expect(entity.wrapper.getObjectByName('tag:renamed')!.visible).toBe(false);
      h.world.dispose();
    });
  });

  describe('positive cases', () => {
    it('preserves per-player hide and show when the global welcome allows tags', () => {
      const h = harness();
      h.session.receive(footUpdate(3, 0, 0));
      h.world.tick(1000);
      const entity = h.world.playerEntityOf(3)!;
      const tag = entity.wrapper.getObjectByName('tag:player3')!;
      expect(tag.visible).toBe(true);
      h.info.set(3, { color: 0xff0000ff, name: 'player3', nametagHidden: true, skin: 287 });
      h.world.tick(1100);
      expect(tag.visible).toBe(false);
      h.info.set(3, { color: 0xff0000ff, name: 'player3', nametagHidden: false, skin: 287 });
      h.world.tick(1200);
      expect(tag.visible).toBe(true);
      h.world.dispose();
    });
  });
});

describe('MpWorld session boundaries without render frames', () => {
  describe('negative cases', () => {
    it('drops queued old updates, claims and failed model ids before a reused id arrives', async () => {
      const h = harness(true, { failSkins: new Set([99]), ownedPeds: true });
      h.info.set(3, { color: null, name: 'old', skin: 99 });
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(100);
      await flush();
      h.world.claimVehicle(7);
      h.session.receive(footUpdate(4, 999, 0));
      h.world.resetSession();
      expect(h.world.pendingStats().depth).toBe(0);
      expect(h.world.isVehicleClaimed(7)).toBe(false);
      expect(h.world.playerEntityOf(3)).toBeNull();
      h.info.set(3, { color: null, name: 'new', skin: 0 });
      h.session.receive(footUpdate(3, 20, 0));
      h.world.tick(200);
      await flush();
      expect(h.world.playerEntityOf(4)).toBeNull();
      expect(h.world.playerEntityOf(3)?.hasModel()).toBe(true);
      h.world.dispose();
    });

    it('discards an old deferred ped while allowing the same id to load immediately in the new session', async () => {
      const h = harness(true, { deferPeds: true, ownedPeds: true });
      h.session.receive(footUpdate(3, 10, 0));
      h.world.tick(100);
      h.world.resetSession();
      h.session.receive(footUpdate(3, 20, 0));
      h.world.tick(200);
      expect(h.peds.length).toBe(2);
      h.resolvePeds();
      await flush();
      expect(h.releasedPeds).toEqual([h.peds[0]]);
      expect(h.world.playerEntityOf(3)?.hasModel()).toBe(true);
      h.world.dispose();
      expect(h.releasedPeds).toEqual(h.peds);
    });
  });

  describe('positive cases', () => {
    it('clears rendered cars and reapplies a same-id seating in the next session', async () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(7, 560));
      h.session.forceSeating({ seat: 0, vehicleId: 7 });
      h.world.tick(100);
      await flush();
      const previous = h.world.vehicleEntityOf(7);
      h.world.resetSession();
      expect(h.world.vehicleEntityOf(7)).toBeNull();
      h.world.tick(200);
      await flush();
      expect(h.world.vehicleEntityOf(7)).not.toBe(previous);
      expect(h.session.seatings.length).toBe(2);
      h.world.dispose();
    });
  });
});

describe('MpWorld nametag rules (samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R1-R3, R6)', () => {
  /** Local (1,2,3) → remote (x,0,13): distance √((x−1)² + 104). */
  const distanceTo = (x: number): number => Math.hypot(x - 1, 2, 10);
  const stateOf = (h: WorldHarness, id = 3) => h.world.nametagDiagnostics().find((row) => row.id === id)!;
  const place = (h: WorldHarness, x = 1): { entity: ReturnType<MpWorld['playerEntityOf']>; tag: Object3D } => {
    h.session.receive(footUpdate(3, x, 0));
    h.world.tick(1000);
    const entity = h.world.playerEntityOf(3)!;

    return { entity, tag: entity.wrapper.getObjectByName('tag:player3')! };
  };

  describe('negative cases', () => {
    it('hides the tag beyond the received draw radius and skips the LOS ray there (R1 before R2)', () => {
      const calls: number[] = [];
      const h = harness(true, { raycast: () => (calls.push(1), null) });
      h.session.drawDistance = 20;
      const { tag } = place(h, 100);
      expect(tag.visible).toBe(false);
      expect(stateOf(h)).toMatchObject({ losBlocked: false, permission: true, tagVisible: false, withinRadius: false });
      expect(calls).toEqual([]);
      h.world.dispose();
    });

    it('hides the tag while a static world hit lies between the camera and the anchor (R2)', () => {
      const h = harness(true, { raycast: () => ({ toi: 4 }) });
      const { tag } = place(h);
      expect(tag.visible).toBe(false);
      expect(stateOf(h)).toMatchObject({ losBlocked: true, losEnabled: true, tagVisible: false, withinRadius: true });
      h.world.dispose();
    });

    it('lets RPC 80 hide an in-range, line-clear tag (the per-player permission still wins)', () => {
      const h = harness(true, { raycast: () => null });
      h.info.set(3, { color: 0xff0000ff, name: 'player3', nametagHidden: true, skin: 287 });
      const { tag } = place(h);
      expect(tag.visible).toBe(false);
      expect(stateOf(h)).toMatchObject({ permission: false, tagVisible: false, withinRadius: true });
      h.world.dispose();
    });

    it('drops the diagnostic row with the stream-out', () => {
      const h = harness();
      place(h);
      expect(h.world.nametagDiagnostics()).toHaveLength(1);
      h.world.resetSession();
      expect(h.world.nametagDiagnostics()).toEqual([]);
      h.world.dispose();
    });
  });

  describe('positive cases', () => {
    it('shows the tag on both sides of the radius boundary as the received radius moves (R1)', () => {
      const h = harness();
      const { tag } = place(h);
      h.session.drawDistance = distanceTo(1) - 0.5;
      h.world.tick(1100);
      expect(tag.visible).toBe(false);
      h.session.drawDistance = distanceTo(1) + 0.5;
      h.world.tick(1200);
      expect(tag.visible).toBe(true);
      expect(stateOf(h).distance).toBeCloseTo(distanceTo(1), 5);
      h.world.dispose();
    });

    it('ignores dynamic bodies (vehicles) in the LOS ray: the tag stays visible (R2 flags solid=1 vehicle=0)', () => {
      const origins: number[][] = [];
      const h = harness(true, {
        raycast: (origin) => {
          origins.push([...origin]);

          return origins.length === 1 ? { body: 9, toi: 2 } : null;
        },
      });
      const { tag } = place(h);
      expect(tag.visible).toBe(true);
      expect(stateOf(h).losBlocked).toBe(false);
      // The second cast starts just beyond the vehicle hit, on the same ray.
      expect(origins.length).toBeGreaterThanOrEqual(2);
      expect(origins[1][2]).toBeGreaterThan(origins[0][2]);
      h.world.dispose();
    });

    it('still blocks when a static hit follows a skipped vehicle on the same ray', () => {
      let n = 0;
      const h = harness(true, { raycast: () => (n++ === 0 ? { body: 9, toi: 1 } : { toi: 1 }) });
      const { tag } = place(h);
      expect(tag.visible).toBe(false);
      h.world.dispose();
    });

    it('runs no LOS test at all when the server disabled it: the tag draws through walls (R2)', () => {
      let calls = 0;
      const h = harness(true, { raycast: () => (calls++, { toi: 1 }) });
      h.session.losEnabled = false;
      const { tag } = place(h);
      expect(tag.visible).toBe(true);
      expect(calls).toBe(0);
      expect(stateOf(h)).toMatchObject({
        losBlocked: false,
        losEnabled: false,
        spriteVisible: true,
        tagVisible: true,
      });
      expect(stateOf(h).spriteScaleY).toBe(1); // the harness tag is a plain Group: no screen-size handle, scale untouched
      h.world.dispose();
    });

    it('casts from the live camera to the anchor, not from the local player', () => {
      const casts: { origin: number[]; toi: number }[] = [];
      const h = harness(true, {
        camera: { x: 40, y: -9, z: 21 },
        raycast: (origin, _dir, toi) => {
          casts.push({ origin: [...origin], toi });

          return null;
        },
      });
      place(h);
      const row = stateOf(h);
      expect(casts[0].origin).toEqual([40, -9, 21]);
      expect(casts[0].toi).toBeCloseTo(row.cameraDistance, 5);
      h.world.dispose();
    });

    it('raises the fallback anchor by 0.2 + 0.0475 × distance above the fixed tag height (R3)', () => {
      const h = harness();
      place(h);
      const row = stateOf(h);
      expect(row.anchorWorld.x).toBeCloseTo(1, 5);
      expect(row.anchorWorld.z).toBeCloseTo(13 + 1.6 + 0.2 + 0.0475 * row.distance, 5);
      h.session.receive(footUpdate(3, 61, 0));
      h.world.tick(2000);
      h.world.tick(2300);
      const far = stateOf(h);
      expect(far.distance).toBeGreaterThan(row.distance);
      expect(far.anchorWorld.z - 14.6).toBeCloseTo(0.2 + 0.0475 * far.distance, 5);
      h.world.dispose();
    });

    it('reports the relayed health/armour and the native fill width, clamped (R6)', () => {
      const h = harness();
      const update = footUpdate(3, 1, 0);
      if (update.type === 'foot') update.data.HealthArmour = { x: 52, y: 30 };
      h.session.receive(update);
      h.world.tick(1000);
      expect(stateOf(h)).toMatchObject({ armour: 30, health: 52 });
      expect(stateOf(h).barFillPx).toBeCloseTo(52 / 2.6, 5);
      const over = footUpdate(3, 1, 0);
      if (over.type === 'foot') over.data.HealthArmour = { x: 250, y: 0 };
      h.session.receive(over);
      h.world.tick(1100);
      expect(stateOf(h).barFillPx).toBeCloseTo(100 / 2.6, 5);
      const dead = footUpdate(3, 1, 0);
      if (dead.type === 'foot') dead.data.HealthArmour = { x: 0, y: 0 };
      h.session.receive(dead);
      h.world.tick(1200);
      expect(stateOf(h).barFillPx).toBe(0);
      h.world.dispose();
    });
  });
});

describe('MpWorld.applyLocalTowPose', () => {
  describe('negative cases', () => {
    it('no-ops for a vehicle that never streamed in', () => {
      const h = harness();
      expect(() => h.world.applyLocalTowPose(7, new Vector3(1, 2, 3), new Quaternion(0, 0, 0, 1), 1000)).not.toThrow();
      expect(h.world.vehiclePoseOf(7)).toBeNull();
      h.world.dispose();
    });

    it('does not move a driver-claimed vehicle (the physics twin owns its pose)', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 560));
      h.world.tick(1000);
      h.world.claimVehicle(5);
      h.world.applyLocalTowPose(5, new Vector3(50, 0, 13), new Quaternion(0, 0, 0, 1), 1100);
      h.world.tick(1200);
      expect(h.world.vehiclePoseOf(5)!.position.x).not.toBe(50);
      h.world.dispose();
    });
  });

  describe('positive cases', () => {
    it('drives the streamed unclaimed trailer copy to the rigid pose the driver streams in 210', () => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 435));
      h.world.tick(1000);
      h.world.applyLocalTowPose(5, new Vector3(50, 0, 13), new Quaternion(0, 0, 0, 1), 1100);
      h.world.tick(1200);
      const pose = h.world.vehiclePoseOf(5)!;
      expect(pose.position.x).toBeCloseTo(50, 5);
      expect(pose.position.z).toBeCloseTo(13, 5);
      expect(pose.rotation.w).toBeCloseTo(1, 5);
      h.world.dispose();
    });
  });

  describe('claimed-vehicle damage status routing (RPC 106)', () => {
    /** Stream vehicle 5 in and settle its body load, then claim it for the twin. */
    const claimedFixture = async (): Promise<WorldHarness> => {
      const h = harness();
      h.session.streamInVehicle(streamInFixture(5, 495));
      h.world.tick(1000);
      await Promise.resolve(); // body load resolution
      h.world.tick(1000);
      h.world.claimVehicle(5);

      return h;
    };

    describe('negative cases', () => {
      it('an RPC 106 for an unclaimed remote routes nothing to the host', async () => {
        const h = harness();
        h.session.streamInVehicle(streamInFixture(5, 495));
        h.world.tick(1000);
        await Promise.resolve();
        h.world.tick(1000);
        h.world.applyVehicleEvent(
          {
            data: {
              DoorStatus: 0x22,
              LightStatus: 3,
              PanelStatus: 0x11,
              TyreStatus: 4,
              VehicleID: 5,
            },
            type: 'damageStatus',
          },
          1200,
        );
        expect(h.localDamageStatuses).toEqual([]);
      });

      it('an RPC 106 for an unrendered vehicle id routes nothing', () => {
        const h = harness();
        h.world.applyVehicleEvent(
          {
            data: {
              DoorStatus: 0,
              LightStatus: 0,
              PanelStatus: 0,
              TyreStatus: 0,
              VehicleID: 9,
            },
            type: 'damageStatus',
          },
          1200,
        );
        expect(h.localDamageStatuses).toEqual([]);
      });
    });

    describe('positive cases', () => {
      it('the claimed twin receives the exact decoded /vdmg shape', async () => {
        const h = await claimedFixture();
        h.world.applyVehicleEvent(
          {
            data: {
              DoorStatus: 0x22,
              LightStatus: 3,
              PanelStatus: 0x11,
              TyreStatus: 4,
              VehicleID: 5,
            },
            type: 'damageStatus',
          },
          1200,
        );
        expect(h.localDamageStatuses).toEqual([
          {
            decoded: {
              burstTyres: { frontLeft: false, frontRight: false, rearLeft: true, rearRight: false },
              doors: { bonnet: 'damaged', boot: 'ok', frontLeft: 'ok', frontRight: 'ok' },
              lightsBroken: { frontLeft: true, frontRight: false, rearLeft: false, rearRight: false },
              panels: {
                frontBumper: 'ok',
                frontLeft: 'opened',
                frontRight: 'opened',
                rearBumper: 'ok',
                rearLeft: 'ok',
                rearRight: 'ok',
                windscreen: 'ok',
              },
            },
            vehicleId: 5,
          },
        ]);
      });

      it('a released vehicle routes nothing again (the claim ended)', async () => {
        const h = await claimedFixture();
        h.world.releaseVehicle(5, { position: { x: 25, y: 1, z: 13 } });
        h.world.applyVehicleEvent(
          {
            data: {
              DoorStatus: 0,
              LightStatus: 0,
              PanelStatus: 0,
              TyreStatus: 0,
              VehicleID: 5,
            },
            type: 'damageStatus',
          },
          1300,
        );
        expect(h.localDamageStatuses).toEqual([]);
      });
    });
  });
});
