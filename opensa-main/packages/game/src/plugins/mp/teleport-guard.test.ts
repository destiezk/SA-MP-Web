import { describe, expect, it } from 'vitest';

import {
  snapTeleportZ,
  SERVER_TELEPORT_FALL_DEPTH,
  SpawnPlacementGuard,
  ServerTeleportFallGuard,
  TELEPORT_BURY_TOLERANCE,
} from './teleport-guard';

describe('snapTeleportZ (the mp-teleport ground guard)', () => {
  describe('negative cases', () => {
    it('keeps the wire z when no ground was sampled in range', () => {
      expect(snapTeleportZ(-33, null)).toBe(-33);
    });

    it('keeps targets at or above the sampled ground (never pushes down)', () => {
      expect(snapTeleportZ(106.68, 40.2)).toBe(106.68); // platform/roof above terrain
      expect(snapTeleportZ(13.4, 13.35)).toBe(13.4); // at ground
    });

    it('keeps near-ground dips within the bury tolerance', () => {
      expect(snapTeleportZ(12.2, 13.4)).toBe(12.2); // 1.2 m below — within tolerance
    });
  });

  describe('positive cases', () => {
    it('snaps a buried teleport UP to the sampled ground', () => {
      expect(snapTeleportZ(95, 106.68)).toBe(106.68);
      expect(snapTeleportZ(-1_100_000, 13.4)).toBe(13.4);
    });

    it('the tolerance boundary itself snaps', () => {
      expect(snapTeleportZ(13.4 - TELEPORT_BURY_TOLERANCE - 0.01, 13.4)).toBe(13.4);
    });
  });
});

describe('SpawnPlacementGuard', () => {
  describe('negative cases', () => {
    it('does not rescue a lower-altitude authoritative teleport during the six-second spawn window', () => {
      const guard = new SpawnPlacementGuard();
      guard.begin({ x: -279.93, y: 2166.99, z: 112.59 });
      guard.settled(1000);
      expect(guard.shouldRescue(13.4, 112.59, 2500)).toBe(true);
      // RPC12 SetPlayerPos supersedes class-spawn protection before placement.
      guard.cancel();
      expect(guard.holdOf()).toBeNull();
      expect(guard.shouldRescue(13.4, 112.59, 2500)).toBe(false);
    });

    it('cancels a pending hold when RPC12 arrives before the spawn collision loads', () => {
      const guard = new SpawnPlacementGuard();
      guard.begin({ x: -280, y: 2167, z: 112 });
      guard.cancel();
      expect(guard.holdOf()).toBeNull();
      expect(guard.shouldRescue(-100, 112, 100)).toBe(false);
    });

    it('does not fight normal falls after the bounded window or near the spawn floor', () => {
      const guard = new SpawnPlacementGuard();
      guard.begin({ x: 0, y: 0, z: 112 });
      guard.settled(1000);
      expect(guard.shouldRescue(103, 112, 7000)).toBe(false);
      expect(guard.shouldRescue(105, 112, 2000)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('holds until the floor loads then rescues an actual spawn tunnel', () => {
      const guard = new SpawnPlacementGuard();
      const spawn = { x: -280, y: 2167, z: 112 };
      guard.begin(spawn);
      expect(guard.holdOf()).toEqual(spawn);
      expect(guard.shouldRescue(-100, 112, 500)).toBe(false);
      guard.settled(1000);
      expect(guard.holdOf()).toBeNull();
      expect(guard.shouldRescue(103, 112, 6999)).toBe(true);
    });

    it('starts fresh protection on a later respawn after a teleport or disconnect', () => {
      const guard = new SpawnPlacementGuard();
      guard.begin({ x: 0, y: 0, z: 112 });
      guard.settled(1000);
      guard.cancel();
      guard.begin({ x: 10, y: 20, z: 30 });
      expect(guard.holdOf()).toEqual({ x: 10, y: 20, z: 30 });
      guard.settled(9000);
      expect(guard.shouldRescue(20, 30, 10000)).toBe(true);
    });
  });
});

describe('ServerTeleportFallGuard (the server-teleport hole-fall rescue)', () => {
  describe('negative cases', () => {
    it('does not rescue a ped near or slightly below the destination', () => {
      const guard = new ServerTeleportFallGuard();
      expect(guard.shouldRescue(13.4, 13.4)).toBe(false);
      expect(guard.shouldRescue(13.4 - 1, 13.4)).toBe(false);
    });

    it('does not rescue a fall of exactly the depth (strictly more is required)', () => {
      const guard = new ServerTeleportFallGuard();
      expect(guard.shouldRescue(13.4 - SERVER_TELEPORT_FALL_DEPTH, 13.4)).toBe(false);
    });

    it('stops rescuing once the per-destination bound is spent', () => {
      const guard = new ServerTeleportFallGuard();
      guard.noteRescue();
      guard.noteRescue();
      expect(guard.shouldRescue(13.4 - 200, 13.4)).toBe(false);
    });

    it('stays spent across further falls until something resets the allowance', () => {
      const guard = new ServerTeleportFallGuard();
      guard.noteRescue();
      guard.noteRescue();
      expect(guard.shouldRescue(13.4 - 500, 13.4)).toBe(false);
      expect(guard.shouldRescue(-1_100_000, 13.4)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('rescues the first and second deep hole-fall, then never again', () => {
      const guard = new ServerTeleportFallGuard();
      expect(guard.shouldRescue(13.4 - SERVER_TELEPORT_FALL_DEPTH - 0.01, 13.4)).toBe(true);
      guard.noteRescue();
      expect(guard.shouldRescue(-125, 13.4)).toBe(true);
      guard.noteRescue();
      expect(guard.shouldRescue(-125, 13.4)).toBe(false);
    });

    it('a grounding resets the allowance for a later teleport', () => {
      const guard = new ServerTeleportFallGuard();
      guard.noteRescue();
      guard.noteRescue();
      guard.reset();
      expect(guard.shouldRescue(13.4 - 20, 13.4)).toBe(true);
    });

    it('a NEW server destination resets the allowance mid-rescue', () => {
      const guard = new ServerTeleportFallGuard();
      guard.noteRescue();
      guard.reset();
      expect(guard.shouldRescue(13.4 - SERVER_TELEPORT_FALL_DEPTH - 0.01, 13.4)).toBe(true);
      guard.noteRescue();
      guard.noteRescue();
      expect(guard.shouldRescue(-300, 13.4)).toBe(false);
    });
  });
});
