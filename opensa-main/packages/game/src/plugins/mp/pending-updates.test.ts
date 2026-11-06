import type { RemoteUpdate } from '@samp-web/client/samp-session.js';

import { describe, expect, it } from 'vitest';

import {
  PENDING_BULLET_KEEP,
  PENDING_COMPACT_THRESHOLD,
  type PendingEntry,
  PendingUpdateQueue,
} from './pending-updates';

type SyncType = 'aim' | 'foot' | 'passenger' | 'trailer' | 'unoccupied' | 'vehicle';

function bullet(seq: number): PendingEntry {
  return entry({ data: { seq }, playerId: 9, type: 'remoteBullet' });
}

/** Push a burst large enough to force compaction, then return what is left. */
function burst(queue: PendingUpdateQueue, make: (i: number) => PendingEntry, count = PENDING_COMPACT_THRESHOLD): void {
  for (let i = 0; i < count; i += 1) {
    queue.push(make(i));
  }
}

function drain(queue: PendingUpdateQueue): PendingEntry[] {
  const out: PendingEntry[] = [];
  while (queue.length > 0) {
    out.push(queue.shift()!);
  }

  return out;
}

/** Minimal typed-by-intent fixtures: the queue reads only `type`, `playerId`, `data.VehicleID` and the lifetime. */
function entry(update: unknown, lifetime?: { generation?: number; modelId?: number; vehicleId: number }): PendingEntry {
  return {
    update: update as RemoteUpdate,
    vehicleLifetime:
      lifetime === undefined
        ? null
        : { generation: lifetime.generation, modelId: lifetime.modelId, vehicleId: lifetime.vehicleId },
  };
}

function lifecycle(
  type: 'death' | 'enterVehicle' | 'exitVehicle' | 'streamIn' | 'streamOut',
  playerId: number,
): PendingEntry {
  return entry({ data: {}, playerId, type });
}

function sync(type: SyncType, playerId: number, seq: number, vehicleId = 5, generation = 1): PendingEntry {
  const data = { PlayerID: playerId, Position: { x: seq, y: 0, z: 0 }, seq, VehicleID: vehicleId };
  const vehicleScoped = type !== 'aim' && type !== 'foot';

  return entry({ data, playerId, type }, vehicleScoped ? { generation, modelId: 411, vehicleId } : undefined);
}

function tag(e: PendingEntry): string {
  const update = e.update as unknown as { data?: { seq?: number }; playerId: number; type: string };

  return `${update.type}:${update.playerId}:${update.data?.seq ?? ''}`;
}

describe('PendingUpdateQueue', () => {
  describe('negative cases', () => {
    it('never merges or reorders anything below the threshold (normal visible play)', () => {
      const queue = new PendingUpdateQueue();
      const pushed = [sync('foot', 1, 1), sync('foot', 1, 2), lifecycle('death', 1), sync('foot', 1, 3)];
      for (const e of pushed) {
        queue.push(e);
      }

      expect(drain(queue)).toEqual(pushed);
      expect(queue.stats().compactions).toBe(0);
      expect(queue.stats().coalesced).toBe(0);
    });

    it('never drops streamIn, streamOut or death, whatever the volume', () => {
      const queue = new PendingUpdateQueue();
      for (let round = 0; round < 400; round += 1) {
        queue.push(lifecycle('streamIn', 1));
        queue.push(sync('foot', 1, round));
        queue.push(lifecycle('death', 1));
        queue.push(lifecycle('streamOut', 1));
      }
      const types = drain(queue).map((e) => e.update.type);

      expect(types.filter((t) => t === 'streamIn')).toHaveLength(400);
      expect(types.filter((t) => t === 'death')).toHaveLength(400);
      expect(types.filter((t) => t === 'streamOut')).toHaveLength(400);
    });

    it('never drops enter/exit vehicle announcements', () => {
      const queue = new PendingUpdateQueue();
      for (let i = 0; i < 300; i += 1) {
        queue.push(entry({ data: { vehicleId: 5 }, playerId: 1, type: 'enterVehicle' }));
        queue.push(entry({ data: { vehicleId: 5 }, playerId: 1, type: 'exitVehicle' }));
      }
      const types = drain(queue).map((e) => e.update.type);

      expect(types.filter((t) => t === 'enterVehicle')).toHaveLength(300);
      expect(types.filter((t) => t === 'exitVehicle')).toHaveLength(300);
    });

    it.each(['streamIn', 'streamOut', 'death', 'enterVehicle', 'exitVehicle'] as const)(
      'does not merge a player sync across that player %s barrier',
      (type) => {
        const queue = new PendingUpdateQueue();
        queue.push(sync('foot', 1, 1));
        queue.push(lifecycle(type, 1));
        queue.push(sync('foot', 1, 2));
        burst(queue, (i) => sync('foot', 100 + (i % 3), i));

        const mine = drain(queue)
          .filter((e) => (e.update as { playerId: number }).playerId === 1)
          .map(tag);

        expect(mine).toEqual(['foot:1:1', `${type}:1:`, 'foot:1:2']);
      },
    );

    it.each(['streamIn', 'streamOut', 'death', 'enterVehicle', 'exitVehicle'] as const)(
      'does not merge a vehicle or aim sync across that player %s barrier either',
      (type) => {
        const queue = new PendingUpdateQueue();
        queue.push(sync('vehicle', 1, 1, 5, 1));
        queue.push(sync('aim', 1, 2));
        queue.push(lifecycle(type, 1));
        queue.push(sync('vehicle', 1, 3, 5, 1));
        queue.push(sync('aim', 1, 4));
        burst(queue, (i) => sync('foot', 100 + (i % 3), i), PENDING_COMPACT_THRESHOLD - 5);

        const mine = drain(queue)
          .filter((e) => (e.update as { playerId: number }).playerId === 1)
          .map(tag);

        expect(mine).toEqual(['vehicle:1:1', 'aim:1:2', `${type}:1:`, 'vehicle:1:3', 'aim:1:4']);
      },
    );

    it('does not merge vehicle syncs of the same vehicle and generation but a different model', () => {
      const queue = new PendingUpdateQueue();
      const data = (seq: number): object => ({ PlayerID: 1, seq, VehicleID: 5 });
      queue.push(entry({ data: data(1), playerId: 1, type: 'vehicle' }, { generation: 1, modelId: 411, vehicleId: 5 }));
      queue.push(entry({ data: data(2), playerId: 1, type: 'vehicle' }, { generation: 1, modelId: 560, vehicleId: 5 }));
      burst(queue, (i) => sync('foot', 100 + (i % 3), i), PENDING_COMPACT_THRESHOLD - 2);

      expect(drain(queue).slice(0, 2).map(tag)).toEqual(['vehicle:1:1', 'vehicle:1:2']);
    });

    it('does not keep a stale threshold after the queue drained (survivors reset in shift)', () => {
      const queue = new PendingUpdateQueue();
      for (let i = 0; i < PENDING_COMPACT_THRESHOLD * 6; i += 1) {
        queue.push(sync('foot', i, i)); // a large live key set: threshold doubles to thousands
      }
      drain(queue);
      let maxDepth = 0;
      for (let i = 0; i < 20_000; i += 1) {
        queue.push(sync('foot', i % 16, i));
        maxDepth = Math.max(maxDepth, queue.length);
      }

      expect(maxDepth).toBeLessThanOrEqual(PENDING_COMPACT_THRESHOLD);
    });

    it('does not keep a stale threshold after clear() (survivors reset in clear)', () => {
      const queue = new PendingUpdateQueue();
      for (let i = 0; i < PENDING_COMPACT_THRESHOLD * 6; i += 1) {
        queue.push(sync('foot', i, i));
      }
      queue.clear();
      let maxDepth = 0;
      for (let i = 0; i < 20_000; i += 1) {
        queue.push(sync('foot', i % 16, i));
        maxDepth = Math.max(maxDepth, queue.length);
      }

      expect(maxDepth).toBeLessThanOrEqual(PENDING_COMPACT_THRESHOLD);
    });

    it('does not let another player lifecycle event split this player merge window', () => {
      const queue = new PendingUpdateQueue();
      queue.push(sync('foot', 1, 1));
      queue.push(lifecycle('death', 2));
      queue.push(sync('foot', 1, 2));
      burst(queue, (i) => sync('foot', 100 + (i % 3), i));

      const mine = drain(queue)
        .filter((e) => (e.update as { playerId: number }).playerId === 1)
        .map(tag);

      expect(mine).toEqual(['foot:1:2']);
    });

    it('does not merge different keys: foot vs vehicle vs aim, different players, different vehicles or lifetimes', () => {
      const queue = new PendingUpdateQueue();
      const distinct = [
        sync('foot', 1, 1),
        sync('aim', 1, 2),
        sync('vehicle', 1, 3, 5, 1),
        sync('vehicle', 1, 4, 6, 1),
        sync('vehicle', 1, 5, 5, 2),
        sync('passenger', 1, 6, 5, 1),
        sync('foot', 2, 7),
        sync('unoccupied', 3, 8, 5, 1),
        sync('trailer', 3, 9, 5, 1),
        sync('unoccupied', 3, 10, 5, 2),
      ];
      for (const e of distinct) {
        queue.push(e);
      }
      burst(queue, (i) => sync('foot', 1000 + i, i), PENDING_COMPACT_THRESHOLD);
      const survivors = drain(queue).slice(0, distinct.length);

      expect(survivors).toEqual(distinct);
    });

    it('does not compact on every push once the live key set itself exceeds the threshold', () => {
      const queue = new PendingUpdateQueue();
      const distinctKeys = PENDING_COMPACT_THRESHOLD * 4;
      for (let i = 0; i < distinctKeys; i += 1) {
        queue.push(sync('foot', i, i));
      }

      expect(queue.length).toBe(distinctKeys);
      expect(queue.stats().compactions).toBeLessThanOrEqual(4);
    });

    it('does not keep more than PENDING_BULLET_KEEP relayed shots, and keeps the newest', () => {
      const queue = new PendingUpdateQueue();
      burst(queue, (i) => bullet(i), PENDING_COMPACT_THRESHOLD);
      const left = drain(queue).map(tag);

      expect(left).toHaveLength(PENDING_BULLET_KEEP);
      expect(left[left.length - 1]).toBe(`remoteBullet:9:${PENDING_COMPACT_THRESHOLD - 1}`);
      expect(queue.stats().bulletsDropped).toBe(PENDING_COMPACT_THRESHOLD - PENDING_BULLET_KEEP);
    });

    it('clear() empties the queue and a later burst still compacts', () => {
      const queue = new PendingUpdateQueue();
      burst(queue, (i) => sync('foot', 1, i));
      queue.clear();

      expect(queue.length).toBe(0);

      burst(queue, (i) => sync('foot', 1, i));

      expect(queue.length).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('keeps the latest sync per key, in the original relative order', () => {
      const queue = new PendingUpdateQueue();
      queue.push(sync('foot', 1, 1));
      queue.push(sync('foot', 2, 2));
      queue.push(sync('vehicle', 3, 3, 5, 1));
      queue.push(sync('foot', 1, 4));
      queue.push(sync('vehicle', 3, 5, 5, 1));
      queue.push(sync('aim', 1, 6));
      queue.push(sync('aim', 1, 7));
      burst(queue, (i) => sync('foot', 500, i), PENDING_COMPACT_THRESHOLD - 7); // the 512th push compacts

      const survivors = drain(queue).map(tag);

      expect(survivors.slice(0, 4)).toEqual(['foot:2:2', 'foot:1:4', 'vehicle:3:5', 'aim:1:7']);
      expect(survivors.filter((t) => t.startsWith('foot:500:'))).toHaveLength(1);
    });

    it('merges vehicle-scoped relays per vehicle lifetime regardless of the simulating player', () => {
      const queue = new PendingUpdateQueue();
      queue.push(sync('unoccupied', 1, 1, 5, 1));
      queue.push(sync('unoccupied', 2, 2, 5, 1));
      queue.push(sync('trailer', 1, 3, 5, 1));
      queue.push(sync('trailer', 2, 4, 5, 1));
      burst(queue, (i) => sync('foot', 500, i));

      expect(drain(queue).slice(0, 2).map(tag)).toEqual(['unoccupied:2:2', 'trailer:2:4']);
    });

    it('stays bounded for a long hidden interval: 10 minutes at 130 sync/s over 16 players', () => {
      const queue = new PendingUpdateQueue();
      const total = 10 * 60 * 130;
      for (let i = 0; i < total; i += 1) {
        queue.push(sync(i % 5 === 0 ? 'vehicle' : 'foot', i % 16, i, 5 + ((i % 16) % 4)));
      }

      expect(total).toBe(78_000);
      expect(queue.stats().peakDepth).toBeLessThanOrEqual(PENDING_COMPACT_THRESHOLD);
      expect(queue.stats().peakDepth).toBe(PENDING_COMPACT_THRESHOLD);
      expect(queue.length).toBeLessThanOrEqual(PENDING_COMPACT_THRESHOLD * 2);
    });

    it('after the burst, the last write of every player is what the drain ends with', () => {
      const queue = new PendingUpdateQueue();
      const last = new Map<number, number>();
      for (let i = 0; i < 20_000; i += 1) {
        queue.push(sync('foot', i % 16, i));
        last.set(i % 16, i);
      }
      const finalByPlayer = new Map<number, number>();
      for (const e of drain(queue)) {
        const update = e.update as unknown as { data: { seq: number }; playerId: number };
        finalByPlayer.set(update.playerId, update.data.seq);
      }

      expect(finalByPlayer).toEqual(last);
    });

    it('accounts for removed entries in stats (coalesced and bulletsDropped are separate)', () => {
      const queue = new PendingUpdateQueue();
      burst(queue, (i) => (i % 2 === 0 ? sync('foot', 1, i) : bullet(i)));
      const stats = queue.stats();

      expect(stats.compactions).toBeGreaterThan(0);
      expect(stats.coalesced).toBeGreaterThan(0);
      expect(stats.bulletsDropped).toBeGreaterThan(0);
      expect(stats.depth).toBe(queue.length);
    });
  });
});
