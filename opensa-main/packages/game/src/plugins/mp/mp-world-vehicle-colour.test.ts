import type { RemoteVehicle, VehicleEvent } from '@samp-web/client/samp-session.js';

import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import type { MpSessionSource } from './mp-world';
import type { RemoteVehicleBody } from './remote-vehicle';

import { MpWorld } from './mp-world';

interface Harness {
  /** Make the next loads reject (a missing model). */
  failLoads: { value: boolean };
  /** Hold loads until released (in-flight ordering). */
  hold: { value: boolean };
  /** `Colour1/Colour2` of each load, in order. */
  loadedColours: () => string[];
  /** Every loadVehicle call in order, with the body handed back. */
  loads: LoadedBody[];
  release: () => void;
  session: PoolSession;
  world: MpWorld;
}

interface LoadedBody {
  body: RemoteVehicleBody;
  /** `setCollisionEnabled` arguments in call order. */
  collisionCalls: boolean[];
  despawned: boolean;
  /** Number of `hold` pins. */
  holds: number;
  vehicle: RemoteVehicle;
}

/** Session stub: only the vehicle pool matters here. */
class PoolSession implements MpSessionSource {
  private readonly pool = new Map<number, RemoteVehicle>();

  localSeatingOf(): null {
    return null;
  }
  onRemoteUpdate(): () => void {
    return () => undefined;
  }
  setLocalState(): void {
    // not under test
  }
  setVehicleState(): void {
    // not under test
  }
  streamIn(vehicle: RemoteVehicle): void {
    this.pool.set(vehicle.VehicleID, vehicle);
  }
  streamOut(vehicleId: number): void {
    this.pool.delete(vehicleId);
  }
  vehiclesOf(): ReadonlyMap<number, RemoteVehicle> {
    return this.pool;
  }
}

function colourEvent(vehicleId: number, colour1: number, colour2: number): VehicleEvent {
  return { data: { Colour1: colour1, Colour2: colour2, VehicleID: vehicleId }, type: 'colour' };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function harness(): Harness {
  const session = new PoolSession();
  const loads: LoadedBody[] = [];
  const failLoads = { value: false };
  const hold = { value: false };
  const waiting: (() => void)[] = [];
  const world = new MpWorld({
    connection: session,
    createNametag: () => null,
    entityRoot: new Group(),
    loadPed: () => Promise.reject(new Error('no peds in this suite')),
    loadVehicle: (vehicle) => {
      if (failLoads.value) {
        return Promise.reject(new Error('model unavailable'));
      }
      const object = new Group();
      const row: LoadedBody = {
        body: {
          despawn: (): void => {
            row.despawned = true;
            object.removeFromParent();
          },
          hold: (): void => {
            row.holds += 1;
          },
          object,
          seatLocal: [-0.4, 0, 0],
          setCollisionEnabled: (enabled): void => {
            row.collisionCalls.push(enabled);
          },
        },
        collisionCalls: [],
        despawned: false,
        holds: 0,
        vehicle,
      };
      loads.push(row);
      if (hold.value) {
        return new Promise((resolve) => waiting.push(() => resolve(row.body)));
      }

      return Promise.resolve(row.body);
    },
    localState: () => null,
    localVehicle: () => null,
    playerInfoOf: () => null,
    seatLocalPlayer: () => undefined,
  });

  return {
    failLoads,
    hold,
    loadedColours: () => loads.map((row) => `${row.vehicle.Colour1}/${row.vehicle.Colour2}`),
    loads,
    release: (): void => {
      for (const resolve of waiting.splice(0)) resolve();
    },
    session,
    world,
  };
}

/** Stream vehicle 5 in and let its first body load settle. */
async function streamedHarness(colour1 = 12, colour2 = 84): Promise<Harness> {
  const h = harness();
  h.session.streamIn(vehicleRow(5, colour1, colour2));
  h.world.tick(1000);
  await flush();

  return h;
}

function vehicleRow(vehicleId: number, colour1: number, colour2: number, generation = 1): RemoteVehicle {
  return {
    Angle: 0,
    BodyColour1: 0xffffffff,
    BodyColour2: 0xffffffff,
    Colour1: colour1,
    Colour2: colour2,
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

describe('MpWorld vehicle colour change (RPC 96 SetColour)', () => {
  describe('negative cases', () => {
    it('ignores a colour event for a vehicle id that was never streamed in', async () => {
      const h = await streamedHarness();

      h.world.applyVehicleEvent(colourEvent(99, 1, 2), 1100);
      h.world.tick(1200);
      await flush();

      expect(h.world.vehicleEntityOf(99)).toBeNull();
      expect(h.loadedColours()).toEqual(['12/84']);
      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 12, colour2: 84 });
    });

    it.each([
      ['above the byte range', 256, 0],
      ['negative', -1, 0],
      ['fractional', 1.5, 2],
      ['NaN', Number.NaN, 2],
      ['Infinity', 3, Number.POSITIVE_INFINITY],
      ['a string smuggled through the worker clone', '7' as unknown as number, 2],
      ['undefined', undefined as unknown as number, 2],
    ])('ignores a colour pair that is %s and keeps the painted body', async (_label, colour1, colour2) => {
      const h = await streamedHarness();

      h.world.applyVehicleEvent(colourEvent(5, colour1, colour2), 1100);
      h.world.tick(1200);
      await flush();

      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 12, colour2: 84 });
      expect(h.world.vehicleEntityOf(5)?.needsRepaint()).toBe(false);
      expect(h.loads).toHaveLength(1);
      expect(h.loads[0]?.despawned).toBe(false);
    });

    it('does not reload when the colour event repeats the current paint', async () => {
      const h = await streamedHarness();

      h.world.applyVehicleEvent(colourEvent(5, 12, 84), 1100);
      h.world.tick(1200);
      await flush();

      expect(h.loads).toHaveLength(1);
    });

    it('treats every other event type as unhandled: no colour change, no repaint', async () => {
      const h = await streamedHarness();
      const unhandled = [
        { data: { Arg1: 1, Arg2: 0, EventType: 1, VehicleID: 5 }, type: 'paintjob' },
        { data: { Arg1: 1010, Arg2: 0, EventType: 2, VehicleID: 5 }, type: 'addComponent' },
        { data: { Arg1: 1, Arg2: 0, EventType: 4, VehicleID: 5 }, type: 'modShop' },
        { data: { Colour1: 1, Colour2: 2, VehicleID: 5 }, type: 'unknown' },
        { data: { health: 10, VehicleID: 5 }, type: 'health' },
        { data: { Component: 1010, VehicleID: 5 }, type: 'removeComponent' },
      ] as unknown as VehicleEvent[];

      for (const event of unhandled) h.world.applyVehicleEvent(event, 1100);
      h.world.tick(1200);
      await flush();

      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 12, colour2: 84 });
      expect(h.loads).toHaveLength(1);
    });

    it('drops an event that arrives before the stream-in; the stream-in row paints the car', async () => {
      const h = harness();

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 900);
      h.world.tick(950);
      h.session.streamIn(vehicleRow(5, 12, 84));
      h.world.tick(1000);
      await flush();

      expect(h.loadedColours()).toEqual(['12/84']);
      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 12, colour2: 84 });
    });

    it('keeps the car on its old paint when the repaint load fails, without retrying that colour', async () => {
      const h = await streamedHarness();
      h.failLoads.value = true;

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);
      h.world.tick(1200);
      await flush();
      h.world.tick(1300);
      await flush();

      const entity = h.world.vehicleEntityOf(5);
      expect(entity).not.toBeNull();
      expect(entity?.hasBody()).toBe(true);
      expect(entity?.needsRepaint()).toBe(false);
      expect(h.loads).toHaveLength(1);
      expect(h.loads[0]?.despawned).toBe(false);

      h.failLoads.value = false;
      h.world.applyVehicleEvent(colourEvent(5, 5, 6), 1400);
      h.world.tick(1500);
      await flush();
      expect(h.loadedColours()).toEqual(['12/84', '5/6']);
    });

    it('discards a repaint body that finishes loading after the vehicle streamed out', async () => {
      const h = await streamedHarness();
      h.hold.value = true;

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);
      h.world.tick(1200);
      h.session.streamOut(5);
      h.world.tick(1300);
      h.release();
      await flush();

      expect(h.world.vehicleEntityOf(5)).toBeNull();
      expect(h.loads[1]?.despawned).toBe(true);
    });

    it('does not revert a newer event when a lagging snapshot still holds the old row colours', async () => {
      const h = await streamedHarness();

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);
      h.session.streamIn(vehicleRow(5, 12, 84)); // the same, unchanged old row re-read
      h.world.tick(1200);
      await flush();
      h.world.tick(1300);
      await flush();

      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 3, colour2: 4 });
      expect(h.loadedColours()).toEqual(['12/84', '3/4']);
    });

    it('retries a newer colour when the repaint for an older one fails (event during the failing load)', async () => {
      const h = await streamedHarness();
      h.failLoads.value = true;
      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);
      h.world.tick(1200); // load for 3/4 starts and will reject
      h.world.applyVehicleEvent(colourEvent(5, 5, 6), 1250); // lands while it is in flight
      await flush();
      expect(h.world.vehicleEntityOf(5)?.hasBody()).toBe(true);
      expect(h.world.vehicleEntityOf(5)?.needsRepaint()).toBe(true); // still wants 5/6

      h.failLoads.value = false;
      h.world.tick(1300);
      await flush();

      expect(h.loadedColours()).toEqual(['12/84', '5/6']);
      expect(h.world.vehicleEntityOf(5)?.needsRepaint()).toBe(false);
    });

    it('ignores a colour event for a vehicle after it streamed out', async () => {
      const h = await streamedHarness();
      h.session.streamOut(5);
      h.world.tick(1100);

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1200);
      h.world.tick(1300);
      await flush();

      expect(h.world.vehicleEntityOf(5)).toBeNull();
      expect(h.loads).toHaveLength(1);
    });
  });

  describe('positive cases', () => {
    it('loads the first body in the stream-in colours', async () => {
      const h = await streamedHarness(12, 84);

      expect(h.loadedColours()).toEqual(['12/84']);
      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 12, colour2: 84 });
    });

    it('repaints a streamed car: reloads in the new colours, swaps the body and despawns the old one', async () => {
      const h = await streamedHarness();
      const wrapper = h.world.vehicleEntityOf(5)!.wrapper;
      const first = h.loads[0];
      expect(wrapper.children).toContain(first.body.object);

      // The pool row still holds the old colours (the worker snapshot lags the event).
      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);
      expect(h.world.vehicleEntityOf(5)?.needsRepaint()).toBe(true);
      h.world.tick(1200);
      await flush();

      expect(h.loadedColours()).toEqual(['12/84', '3/4']);
      expect(first.despawned).toBe(true);
      expect(wrapper.children).toEqual([h.loads[1].body.object]);
      expect(h.world.vehicleEntityOf(5)?.needsRepaint()).toBe(false);
      expect(h.session.vehiclesOf().get(5)?.Colour1).toBe(12);

      // A later snapshot of the same row must not revert or reload the new paint.
      h.world.tick(1300);
      await flush();
      expect(h.loads).toHaveLength(2);
    });

    it('follows a CHANGED pool row after an event found no entity (stale snapshot, then the patched one)', async () => {
      const h = harness();

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 900); // no entity yet: dropped
      h.session.streamIn(vehicleRow(5, 12, 84)); // stale snapshot, pre-event colours
      h.world.tick(1000);
      await flush();
      expect(h.loadedColours()).toEqual(['12/84']);

      h.session.streamIn(vehicleRow(5, 3, 4)); // the session patched the same lifetime (same generation)
      h.world.tick(1100);
      await flush();

      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 3, colour2: 4 });
      expect(h.loadedColours()).toEqual(['12/84', '3/4']);
      expect(h.loads[0]?.despawned).toBe(true);
    });

    it('restores the swapped body collision immediately, without waiting for the next frame', async () => {
      const h = await streamedHarness();
      h.world.tick(1050); // first body pinned and enabled
      const first = h.loads[0];
      expect(first.collisionCalls[first.collisionCalls.length - 1]).toBe(true);

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);
      h.world.tick(1200);
      await flush();

      const second = h.loads[1];
      expect(second.collisionCalls).toEqual([false, true]);
      expect(second.holds).toBe(1);
      expect(first.despawned).toBe(true);
    });

    it('does not enable collision on the first body until the next frame (only a swap restores at once)', async () => {
      const h = await streamedHarness();

      expect(h.loads[0]?.collisionCalls).toEqual([false]);
      expect(h.loads[0]?.holds).toBe(0);
    });

    it('accepts both ends of the palette index range', async () => {
      const h = await streamedHarness();

      h.world.applyVehicleEvent(colourEvent(5, 0, 255), 1100);
      h.world.tick(1200);
      await flush();

      expect(h.loadedColours()).toEqual(['12/84', '0/255']);
    });

    it('settles on the last colour when several events land between frames', async () => {
      const h = await streamedHarness();

      h.world.applyVehicleEvent(colourEvent(5, 1, 1), 1100);
      h.world.applyVehicleEvent(colourEvent(5, 2, 2), 1100);
      h.world.applyVehicleEvent(colourEvent(5, 3, 3), 1100);
      h.world.tick(1200);
      await flush();

      expect(h.loadedColours()).toEqual(['12/84', '3/3']);
    });

    it('repaints after an event that lands while the first body is still loading', async () => {
      const h = harness();
      h.hold.value = true;
      h.session.streamIn(vehicleRow(5, 12, 84));
      h.world.tick(1000);

      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1050);
      h.hold.value = false;
      h.release();
      await flush();
      h.world.tick(1100);
      await flush();

      expect(h.loadedColours()).toEqual(['12/84', '3/4']);
      expect(h.loads[0]?.despawned).toBe(true);
    });

    it('a re-stream after stream-out paints the new generation from its pool row', async () => {
      const h = await streamedHarness();
      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);
      h.world.tick(1200);
      await flush();
      h.session.streamOut(5);
      h.world.tick(1300);

      // The server re-streams with the recoloured BodyColour already folded into the row.
      h.session.streamIn(vehicleRow(5, 3, 4, 2));
      h.world.tick(1400);
      await flush();

      expect(h.loadedColours()).toEqual(['12/84', '3/4', '3/4']);
      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 3, colour2: 4 });
    });

    it('a same-tick re-stream (new generation) replaces the entity and ignores the old colour', async () => {
      const h = await streamedHarness();
      h.world.applyVehicleEvent(colourEvent(5, 3, 4), 1100);

      h.session.streamIn(vehicleRow(5, 9, 9, 2));
      h.world.tick(1200);
      await flush();

      expect(h.world.vehicleEntityOf(5)?.colourOf()).toEqual({ colour1: 9, colour2: 9 });
      expect(h.loadedColours()[h.loads.length - 1]).toBe('9/9');
    });
  });
});
