import { describe, expect, it } from 'vitest';

import { SPAWN_COORD_LIMIT, SpawnPlacementTrace, spawnPositionOf, streamingFocusOf } from './spawn-placement';

describe('spawnPositionOf (negative first)', () => {
  it('rejects absent and non-object input', () => {
    for (const bad of [null, undefined, 0, 'x', true, [], () => 1]) expect(spawnPositionOf(bad)).toBeNull();
  });

  it('rejects a missing, non-numeric or non-finite component', () => {
    expect(spawnPositionOf({ x: 1, y: 2 })).toBeNull();
    expect(spawnPositionOf({ x: '1', y: 2, z: 3 })).toBeNull();
    expect(spawnPositionOf({ x: Number.NaN, y: 2, z: 3 })).toBeNull();
    expect(spawnPositionOf({ x: 1, y: Number.POSITIVE_INFINITY, z: 3 })).toBeNull();
    expect(spawnPositionOf({ x: 1, y: 2, z: Number.NEGATIVE_INFINITY })).toBeNull();
  });

  it('rejects garbage beyond the SA-MP unbounded magnitude, accepts the limit itself', () => {
    expect(spawnPositionOf({ x: SPAWN_COORD_LIMIT + 1, y: 0, z: 0 })).toBeNull();
    expect(spawnPositionOf({ x: 0, y: -SPAWN_COORD_LIMIT - 1, z: 0 })).toBeNull();
    expect(spawnPositionOf({ x: 0, y: 0, z: 1e9 })).toBeNull();
    expect(spawnPositionOf({ x: SPAWN_COORD_LIMIT, y: -SPAWN_COORD_LIMIT, z: SPAWN_COORD_LIMIT })).toEqual([
      SPAWN_COORD_LIMIT,
      -SPAWN_COORD_LIMIT,
      SPAWN_COORD_LIMIT,
    ]);
  });

  it('keeps the legitimate (0,0,5) class spawn as is: a server value is never replaced by a guess', () => {
    expect(spawnPositionOf({ x: 0, y: 0, z: 5 })).toEqual([0, 0, 5]);
    expect(spawnPositionOf({ x: 1832.45, y: -2387.87, z: 15.78 })).toEqual([1832.45, -2387.87, 15.78]);
  });

  it('returns a fresh array that does not alias the input', () => {
    const input = { x: 1, y: 2, z: 3 };
    const out = spawnPositionOf(input)!;
    input.x = 99;
    expect(out).toEqual([1, 2, 3]);
  });
});

describe('streamingFocusOf (negative first)', () => {
  const player: [number, number, number] = [0, 0, 5];

  it('follows the player with no script camera', () => {
    expect(streamingFocusOf(player, null)).toBe(player);
  });

  it('ignores a script camera with a garbage position', () => {
    expect(streamingFocusOf(player, [Number.NaN, 0, 0])).toBe(player);
    expect(streamingFocusOf(player, [1e9, 0, 0])).toBe(player);
    expect(streamingFocusOf(player, [0, 0, Number.POSITIVE_INFINITY])).toBe(player);
  });

  it('follows a valid script camera, wherever it is (native renderer scans from the camera)', () => {
    const camera: [number, number, number] = [1832.45, -2387.87, 15.8];
    expect(streamingFocusOf(player, camera)).toBe(camera);
    expect(streamingFocusOf(player, [1, 1, 6])).toEqual([1, 1, 6]);
  });
});

describe('SpawnPlacementTrace (negative first)', () => {
  it('has an empty snapshot before any spawn', () => {
    const trace = new SpawnPlacementTrace();
    expect(trace.snapshot()).toEqual({ last: null, spawns: 0 });
  });

  it('a server position before any spawn (class-select RPC 12) is not attributed to a spawn', () => {
    const trace = new SpawnPlacementTrace();
    trace.noteServerPosition(10, { x: 1, y: 2, z: 3 });
    expect(trace.snapshot().last).toBeNull();
    trace.beginSpawn(20, { x: 0, y: 0, z: 5 });
    expect(trace.snapshot().last?.firstServerPositionMs).toBeNull();
  });

  it('spawn info absent: returns null, records source none, never invents a position', () => {
    const trace = new SpawnPlacementTrace();
    expect(trace.beginSpawn(5, null)).toBeNull();
    expect(trace.snapshot().last).toMatchObject({ life: 1, position: null, source: 'none' });
  });

  it('garbage spawn info: returns null and records source none', () => {
    const trace = new SpawnPlacementTrace();
    trace.noteClass({ x: Number.NaN, y: 0, z: 0 });
    expect(trace.beginSpawn(5, { x: Number.NaN, y: 0, z: 0 })).toBeNull();
    expect(trace.snapshot().last?.source).toBe('none');
  });

  it('a garbage server position is not counted as the first real position', () => {
    const trace = new SpawnPlacementTrace();
    trace.beginSpawn(100, { x: 0, y: 0, z: 5 });
    trace.noteServerPosition(150, { x: Number.NaN, y: 0, z: 0 });
    trace.noteServerPosition(160, null);
    expect(trace.snapshot().last).toMatchObject({ firstServerPositionMs: null, serverPositions: 0 });
  });

  it('records the class source and the time to the first real server position (Stunt Earth shape)', () => {
    const trace = new SpawnPlacementTrace();
    trace.noteClass({ x: 0, y: 0, z: 5 });
    expect(trace.beginSpawn(1000, { x: 0, y: 0, z: 5 })).toEqual([0, 0, 5]);
    trace.noteServerPosition(4650, { x: 1832.45, y: -2387.87, z: 15.78 });
    trace.noteServerPosition(9000, { x: 1, y: 1, z: 1 });
    const last = trace.snapshot().last!;
    expect(last).toMatchObject({
      firstServerPositionMs: 3650,
      position: [0, 0, 5],
      serverPosition: [1832.45, -2387.87, 15.78],
      serverPositions: 2,
      source: 'class',
    });
    expect(last.serverJumpM).toBeCloseTo(Math.hypot(1832.45, 2387.87, 10.78), 3);
  });

  it('SetPlayerPos in the same tick as the spawn counts as 0 ms; the first valid one is kept for timing', () => {
    const trace = new SpawnPlacementTrace();
    trace.beginSpawn(500, { x: 0, y: 0, z: 5 });
    trace.noteServerPosition(500, { x: 7, y: 8, z: 9 });
    expect(trace.snapshot().last).toMatchObject({ firstServerPositionMs: 0, serverPosition: [7, 8, 9] });
  });

  it('SetSpawnInfo after the class reply wins the source label; the class reply after it wins back', () => {
    const trace = new SpawnPlacementTrace();
    trace.noteClass({ x: 1, y: 1, z: 1 });
    trace.noteSetSpawnInfo({ x: 2, y: 2, z: 2 });
    trace.beginSpawn(1, { x: 2, y: 2, z: 2 });
    expect(trace.snapshot().last?.source).toBe('setSpawnInfo');
    trace.noteClass({ x: 3, y: 3, z: 3 });
    trace.beginSpawn(2, { x: 3, y: 3, z: 3 });
    expect(trace.snapshot().last?.source).toBe('class');
  });

  it('a position matching neither noted source is labelled unknown, not guessed', () => {
    const trace = new SpawnPlacementTrace();
    trace.noteClass({ x: 1, y: 1, z: 1 });
    trace.beginSpawn(1, { x: 5, y: 5, z: 5 });
    expect(trace.snapshot().last?.source).toBe('unknown');
  });

  it('repeated spawns: each life gets its own entry and a late position of life 1 never leaks into life 2', () => {
    const trace = new SpawnPlacementTrace();
    trace.beginSpawn(0, { x: 0, y: 0, z: 5 });
    trace.noteServerPosition(100, { x: 10, y: 10, z: 10 });
    trace.beginSpawn(1000, { x: 20, y: 20, z: 20 });
    expect(trace.snapshot()).toMatchObject({ spawns: 2 });
    const last = trace.snapshot().last!;
    expect(last).toMatchObject({ firstServerPositionMs: null, life: 2, position: [20, 20, 20], serverPositions: 0 });
    trace.noteServerPosition(1200, { x: 30, y: 30, z: 30 });
    expect(trace.snapshot().last).toMatchObject({ firstServerPositionMs: 200 });
  });

  it('keeps only a bounded history and snapshot does not alias internal state', () => {
    const trace = new SpawnPlacementTrace();
    for (let i = 0; i < 20; i++) trace.beginSpawn(i, { x: i, y: 0, z: 0 });
    const snap = trace.snapshot();
    expect(snap.spawns).toBe(20);
    expect(trace.history().length).toBeLessThanOrEqual(8);
    snap.last!.position![0] = 12345;
    expect(trace.snapshot().last!.position![0]).toBe(19);
  });

  it('reset clears everything (disconnect)', () => {
    const trace = new SpawnPlacementTrace();
    trace.noteClass({ x: 1, y: 1, z: 1 });
    trace.beginSpawn(1, { x: 1, y: 1, z: 1 });
    trace.reset();
    expect(trace.snapshot()).toEqual({ last: null, spawns: 0 });
    trace.beginSpawn(2, { x: 1, y: 1, z: 1 });
    expect(trace.snapshot().last?.source).toBe('unknown');
  });
});
