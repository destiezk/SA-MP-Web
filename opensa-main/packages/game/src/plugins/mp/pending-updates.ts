import type { RemoteUpdate } from '@samp-web/client/samp-session.js';

export interface PendingEntry {
  update: RemoteUpdate;
  vehicleLifetime: null | PendingVehicleLifetime;
}

export interface PendingStats {
  /** Relayed shots dropped (oldest first) beyond {@link PENDING_BULLET_KEEP}. */
  bulletsDropped: number;
  /** Sync entries superseded by a later entry of the same key and removed. */
  coalesced: number;
  /** Compaction passes run (0 = the queue never outgrew the threshold, i.e. nothing was ever merged). */
  compactions: number;
  depth: number;
  peakDepth: number;
}

/** The vehicle lifetime a sync packet was received under (captured when it was queued). */
export interface PendingVehicleLifetime {
  generation: number | undefined;
  modelId: number | undefined;
  vehicleId: number;
}

/**
 * Queue depth that triggers a compaction. A visible tab drains the queue every
 * frame (the 2026-10-23 public runs saw about 130-300 updates/s, i.e. a handful
 * per frame), so this is only reached when the main thread stalls or rAF stops
 * (hidden tab). It is far above any per-frame depth seen in the archived runs.
 */
export const PENDING_COMPACT_THRESHOLD = 512;

/**
 * Relayed shots (packet 206) kept per compaction. RemoteEffects draws them from
 * a 24-entry tracer pool and stamps them with the drain time, so older shots
 * would only recycle that pool within one frame.
 */
export const PENDING_BULLET_KEEP = 48;

/**
 * FIFO of remote updates awaiting the next frame, bounded without a visibility
 * signal.
 *
 * Invariants (enforced by {@link compact}, locked by pending-updates.test.ts):
 *  1. Order: surviving entries keep their original relative order. Entries are
 *     only removed, never reordered or rewritten.
 *  2. Lifecycle is never dropped: streamIn, streamOut, death, enterVehicle and
 *     exitVehicle always survive. incomingBullet / incomingVehicleBullet are
 *     NOT queued at all (MpWorld ignores them; the app's health model reads
 *     them straight from the session bus), so they cannot grow this queue.
 *  3. Only position-type sync is merged, last write wins per key: foot (per
 *     player), vehicle and passenger (per player + vehicle lifetime), aim (per
 *     player), unoccupied and trailer (per vehicle lifetime). The LAST entry of
 *     each key always survives, so resume applies the latest state.
 *  4. A lifecycle entry of player P is a barrier: P's sync before it is never
 *     merged with P's sync after it (the stream-out / death / re-stream order
 *     stays observable).
 *  5. Depth after compaction = distinct live keys + lifecycle entries + at most
 *     {@link PENDING_BULLET_KEEP} shots. Compaction re-runs only once the depth
 *     doubled again, so the cost per push is amortised O(1).
 */
export class PendingUpdateQueue {
  get length(): number {
    return this.items.length;
  }
  private bulletsDropped = 0;
  private coalesced = 0;
  private compactions = 0;
  private items: PendingEntry[] = [];
  private peakDepth = 0;

  /** Depth right after the last compaction (shrinks as the queue drains). */
  private survivors = 0;

  clear(): void {
    this.items.length = 0;
    this.survivors = 0;
  }

  push(entry: PendingEntry): void {
    this.items.push(entry);
    if (this.items.length > this.peakDepth) {
      this.peakDepth = this.items.length;
    }
    if (this.items.length >= Math.max(PENDING_COMPACT_THRESHOLD, this.survivors * 2)) {
      this.compact();
    }
  }

  shift(): PendingEntry | undefined {
    const entry = this.items.shift();
    if (this.items.length < this.survivors) {
      this.survivors = this.items.length;
    }

    return entry;
  }

  stats(): PendingStats {
    return {
      bulletsDropped: this.bulletsDropped,
      coalesced: this.coalesced,
      compactions: this.compactions,
      depth: this.items.length,
      peakDepth: this.peakDepth,
    };
  }

  /** Back to front: the first entry seen for a key is its latest, every earlier one with the same key (and no barrier between) is superseded. */
  private compact(): void {
    const items = this.items;
    const keep = new Uint8Array(items.length);
    const seenByPlayer = new Map<number, Set<string>>();
    const seenVehicleScoped = new Set<string>();
    let bullets = 0;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const { update, vehicleLifetime } = items[i];
      switch (update.type) {
        case 'aim':
        case 'foot':
        case 'passenger':
        case 'vehicle': {
          const key = playerScopedKey(update, vehicleLifetime);
          let seen = seenByPlayer.get(update.playerId);
          if (seen === undefined) {
            seen = new Set();
            seenByPlayer.set(update.playerId, seen);
          }
          if (!seen.has(key)) {
            seen.add(key);
            keep[i] = 1;
          }
          break;
        }
        case 'death':
        case 'enterVehicle':
        case 'exitVehicle':
        case 'streamIn':
        case 'streamOut':
          seenByPlayer.delete(update.playerId);
          keep[i] = 1;
          break;
        case 'remoteBullet':
          if (bullets < PENDING_BULLET_KEEP) {
            bullets += 1;
            keep[i] = 1;
          }
          break;
        case 'trailer':
        case 'unoccupied': {
          const key = `${update.type}:${lifetimeKey(update.data.VehicleID, vehicleLifetime)}`;
          if (!seenVehicleScoped.has(key)) {
            seenVehicleScoped.add(key);
            keep[i] = 1;
          }
          break;
        }
        default:
          keep[i] = 1; // unknown future update types are kept, never silently dropped
      }
    }
    const kept: PendingEntry[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (keep[i] === 1) {
        kept.push(items[i]);
      } else if (items[i].update.type === 'remoteBullet') {
        this.bulletsDropped += 1;
      } else {
        this.coalesced += 1;
      }
    }
    this.items = kept;
    this.survivors = kept.length;
    this.compactions += 1;
  }
}

function lifetimeKey(vehicleId: number, lifetime: null | PendingVehicleLifetime): string {
  return `${vehicleId}:${lifetime?.generation ?? 'u'}:${lifetime?.modelId ?? 'u'}`;
}

function playerScopedKey(
  update: Extract<RemoteUpdate, { type: 'aim' | 'foot' | 'passenger' | 'vehicle' }>,
  lifetime: null | PendingVehicleLifetime,
): string {
  if (update.type === 'aim' || update.type === 'foot') {
    return update.type;
  }

  return `${update.type}:${lifetimeKey(update.data.VehicleID, lifetime)}`;
}
