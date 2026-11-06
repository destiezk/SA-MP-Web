import type { Vec3 } from '../../interfaces/world-adapter.interface';

/**
 * Sanity bound for a spawn/camera coordinate: the SA-MP "no bounds" magnitude
 * (see WORLD_BOUNDS_RESET_LIMIT in world-bounds.ts). It rejects NaN/garbage that
 * would otherwise start a cold-destination preparation at a nonsense cell; it is
 * not a game rule and never moves a legitimate server value.
 */
export const SPAWN_COORD_LIMIT = 20000;

const HISTORY_LIMIT = 8;
const SOURCE_MATCH_EPSILON = 1e-3;

export type SpawnPositionSource = 'class' | 'none' | 'setSpawnInfo' | 'unknown';

export interface SpawnTraceEntry {
  /** ms from the spawn effect to the first valid server position (RPC 12/13) of this life; null = none yet. */
  firstServerPositionMs: null | number;
  life: number;
  /** Where we placed the character at the spawn effect; null = no usable spawn info (nothing placed). */
  position: null | Vec3;
  /** Distance between the placement and the first server position, metres. */
  serverJumpM: null | number;
  /** The FIRST valid server position of this life (the one the timing and jump refer to). */
  serverPosition: null | Vec3;
  serverPositions: number;
  source: SpawnPositionSource;
  spawnAtMs: number;
}

export interface SpawnTraceSnapshot {
  last: null | SpawnTraceEntry;
  spawns: number;
}

/**
 * Diagnostic record of where each local spawn put the character and how long the
 * server took to send the first real position (SetPlayerPos). Read-only for the page.
 */
export class SpawnPlacementTrace {
  private entries: SpawnTraceEntry[] = [];
  private lastClass: null | Vec3 = null;
  private lastSetSpawnInfo: null | Vec3 = null;
  private lastWriter: 'class' | 'setSpawnInfo' | null = null;
  private spawns = 0;

  /** The spawn effect: records the life and returns the usable target (null = place nothing). */
  beginSpawn(nowMs: number, spawn: unknown): null | Vec3 {
    const position = spawnPositionOf(spawn);
    this.spawns++;
    this.entries.push({
      firstServerPositionMs: null,
      life: this.spawns,
      position: position === null ? null : [...position],
      serverJumpM: null,
      serverPosition: null,
      serverPositions: 0,
      source: position === null ? 'none' : this.sourceOf(position),
      spawnAtMs: nowMs,
    });
    if (this.entries.length > HISTORY_LIMIT) this.entries.shift();

    return position;
  }

  history(): readonly SpawnTraceEntry[] {
    return this.entries.map(copy);
  }

  /** RPC 128 reply (the selected class's spawn). */
  noteClass(spawn: unknown): void {
    this.lastClass = spawnPositionOf(spawn);
    this.lastWriter = 'class';
  }

  /** RPC 12/13 SetPlayerPos; counts only after a spawn and only when valid. */
  noteServerPosition(nowMs: number, position: unknown): void {
    const entry = this.entries[this.entries.length - 1];
    const valid = spawnPositionOf(position);
    if (entry === undefined || valid === null) return;
    entry.serverPositions++;
    if (entry.firstServerPositionMs === null) {
      entry.serverPosition = valid;
      entry.firstServerPositionMs = Math.max(0, nowMs - entry.spawnAtMs);
      entry.serverJumpM =
        entry.position === null ? null : Math.hypot(...(valid.map((v, i) => v - entry.position![i]) as Vec3));
    }
  }

  /** RPC 68 SetSpawnInfo. */
  noteSetSpawnInfo(spawn: unknown): void {
    this.lastSetSpawnInfo = spawnPositionOf(spawn);
    this.lastWriter = 'setSpawnInfo';
  }

  reset(): void {
    this.entries = [];
    this.lastClass = null;
    this.lastSetSpawnInfo = null;
    this.lastWriter = null;
    this.spawns = 0;
  }

  snapshot(): SpawnTraceSnapshot {
    const last = this.entries[this.entries.length - 1];

    return { last: last === undefined ? null : copy(last), spawns: this.spawns };
  }

  private sourceOf(position: Vec3): SpawnPositionSource {
    const order: ('class' | 'setSpawnInfo')[] =
      this.lastWriter === 'setSpawnInfo' ? ['setSpawnInfo', 'class'] : ['class', 'setSpawnInfo'];
    for (const source of order) {
      if (near(source === 'class' ? this.lastClass : this.lastSetSpawnInfo, position)) return source;
    }

    return 'unknown';
  }
}

/** A finite, in-bounds GTA position as a fresh Vec3, or null (absent, wrong type, NaN, garbage). */
export function spawnPositionOf(value: unknown): null | Vec3 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { x, y, z } = value as Record<string, unknown>;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
  const position: Vec3 = [x, y, z];
  if (!position.every((v) => Number.isFinite(v) && Math.abs(v) <= SPAWN_COORD_LIMIT)) return null;

  return position;
}

/**
 * Which point the visual streaming rings centre on. The native renderer requests
 * models around the camera (gta-reversed Renderer.cpp: ConstructRenderList and
 * RequestObjectsInFrustum set ms_vecCameraPosition = TheCamera.GetPosition()), while
 * this client streamed around the player only. A script camera (RPC 157/82/81)
 * therefore decides the focus; collision and placement keep following the player.
 */
export function streamingFocusOf(player: Vec3, scriptCamera: null | Vec3): Vec3 {
  if (scriptCamera === null) return player;
  if (!scriptCamera.every((v) => Number.isFinite(v) && Math.abs(v) <= SPAWN_COORD_LIMIT)) return player;

  return scriptCamera;
}

function copy(entry: SpawnTraceEntry): SpawnTraceEntry {
  return {
    ...entry,
    position: entry.position === null ? null : [...entry.position],
    serverPosition: entry.serverPosition === null ? null : [...entry.serverPosition],
  };
}

function near(a: null | Vec3, b: Vec3): boolean {
  return a !== null && a.every((v, i) => Math.abs(v - b[i]) <= SOURCE_MATCH_EPSILON);
}
