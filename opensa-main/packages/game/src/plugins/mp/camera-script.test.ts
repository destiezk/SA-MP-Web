import { describe, expect, it } from 'vitest';

import { CAMERA_CUT, CameraScript } from './camera-script';

const ORIGIN = { x: 0, y: 0, z: 0 };
const TEN = { x: 10, y: 20, z: 30 };

describe('CameraScript', () => {
  describe('negative cases', () => {
    it('is behind the player (null pose, inactive) until the script sets something', () => {
      const camera = new CameraScript();
      expect(camera.poseAt(0)).toBeNull();
      expect(camera.isActive()).toBe(false);
      expect(camera.attachedObjectOf()).toBeNull();
    });

    it('release drops position, look-at and attachment', () => {
      const camera = new CameraScript();
      camera.setPosition(TEN);
      camera.setLookAt(ORIGIN, CAMERA_CUT.CUT);
      camera.attachToObject(7);
      camera.release();
      expect(camera.poseAt(0)).toBeNull();
      expect(camera.isActive()).toBe(false);
      expect(camera.attachedObjectOf()).toBeNull();
    });

    it('an interpolation with a non-positive time rests at its end at once', () => {
      const camera = new CameraScript();
      camera.interpolatePosition(ORIGIN, TEN, 0, CAMERA_CUT.CUT, 1000);
      expect(camera.poseAt(1000)!.position).toStrictEqual(TEN);
    });

    it('clamps an interpolation before its start and after its end', () => {
      const camera = new CameraScript();
      camera.interpolatePosition(ORIGIN, TEN, 1000, CAMERA_CUT.CUT, 5000);
      expect(camera.poseAt(4000)!.position).toStrictEqual(ORIGIN);
      expect(camera.poseAt(9000)!.position).toStrictEqual(TEN);
    });

    it('CAMERA_MOVE does not raise the cut flag', () => {
      const camera = new CameraScript();
      camera.setLookAt(TEN, CAMERA_CUT.MOVE);
      expect(camera.poseAt(0)!.cut).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('reports the set position with a null look-at (the host keeps its facing)', () => {
      const camera = new CameraScript();
      camera.setPosition(TEN);
      expect(camera.poseAt(0)).toStrictEqual({ cut: true, lookAt: null, position: TEN });
      expect(camera.isActive()).toBe(true);
    });

    it('reports a look-at with a null position (the host keeps its place)', () => {
      const camera = new CameraScript();
      camera.setLookAt(TEN, CAMERA_CUT.CUT);
      expect(camera.poseAt(0)).toStrictEqual({ cut: true, lookAt: TEN, position: null });
    });

    it('raises cut on the first frame after a change only', () => {
      const camera = new CameraScript();
      camera.setPosition(TEN);
      expect(camera.poseAt(0)!.cut).toBe(true);
      expect(camera.poseAt(16)!.cut).toBe(false);
      camera.setLookAt(ORIGIN, CAMERA_CUT.CUT);
      expect(camera.poseAt(32)!.cut).toBe(true);
      expect(camera.poseAt(48)!.cut).toBe(false);
    });

    it('interpolates the position linearly over the time', () => {
      const camera = new CameraScript();
      camera.interpolatePosition(ORIGIN, TEN, 1000, CAMERA_CUT.CUT, 0);
      expect(camera.poseAt(0)!.position).toStrictEqual(ORIGIN);
      expect(camera.poseAt(500)!.position).toStrictEqual({ x: 5, y: 10, z: 15 });
      expect(camera.poseAt(1000)!.position).toStrictEqual(TEN);
    });

    it('interpolates the look-at independently of the position', () => {
      const camera = new CameraScript();
      camera.setPosition(TEN);
      camera.interpolateLookAt(ORIGIN, { x: 100, y: 0, z: 0 }, 2000, CAMERA_CUT.MOVE, 1000);
      const pose = camera.poseAt(2000)!;
      expect(pose.position).toStrictEqual(TEN);
      expect(pose.lookAt).toStrictEqual({ x: 50, y: 0, z: 0 });
    });

    it('a later set replaces a running interpolation', () => {
      const camera = new CameraScript();
      camera.interpolatePosition(ORIGIN, TEN, 1000, CAMERA_CUT.CUT, 0);
      camera.setPosition({ x: 1, y: 1, z: 1 });
      expect(camera.poseAt(500)!.position).toStrictEqual({ x: 1, y: 1, z: 1 });
    });

    it('tracks the attached object and stays active while attached', () => {
      const camera = new CameraScript();
      camera.attachToObject(42);
      expect(camera.attachedObjectOf()).toBe(42);
      expect(camera.isActive()).toBe(true);
      expect(camera.poseAt(0)).toBeNull(); // the host substitutes the object pose
    });
  });
});

describe('CameraScript spawn release', () => {
  describe('negative cases', () => {
    it('a camera set after the spawn persists (servers script cameras in OnPlayerSpawn)', () => {
      const camera = new CameraScript();
      camera.setPosition(ORIGIN);
      camera.releaseOnSpawn();
      camera.setPosition(TEN);
      camera.setLookAt(ORIGIN, CAMERA_CUT.CUT);
      expect(camera.isActive()).toBe(true);
      expect(camera.poseAt(0)).toStrictEqual({ cut: true, lookAt: ORIGIN, position: TEN });
    });

    it('an interpolation started after the spawn keeps running', () => {
      const camera = new CameraScript();
      camera.releaseOnSpawn();
      camera.interpolatePosition(ORIGIN, TEN, 1000, CAMERA_CUT.CUT, 0);
      expect(camera.poseAt(500)!.position).toStrictEqual({ x: 5, y: 10, z: 15 });
    });

    it('a spawn with no script camera leaves the camera behind the player', () => {
      const camera = new CameraScript();
      camera.releaseOnSpawn();
      expect(camera.isActive()).toBe(false);
      expect(camera.poseAt(0)).toBeNull();
    });

    it('does not release before the spawn: the class-select camera stays set', () => {
      const camera = new CameraScript();
      camera.setPosition(TEN);
      camera.setLookAt(ORIGIN, CAMERA_CUT.CUT);
      expect(camera.isActive()).toBe(true);
      expect(camera.poseAt(0)).toStrictEqual({ cut: true, lookAt: ORIGIN, position: TEN });
    });
  });

  describe('positive cases', () => {
    it('a camera set before the spawn (class select, re-sent on the spawn request) is released', () => {
      const camera = new CameraScript();
      camera.setPosition(TEN);
      camera.setLookAt(ORIGIN, CAMERA_CUT.CUT);
      camera.setPosition(TEN); // the 128 re-assert re-sends the same pair just before the 129 reply
      camera.setLookAt(ORIGIN, CAMERA_CUT.CUT);
      camera.releaseOnSpawn();
      expect(camera.isActive()).toBe(false);
      expect(camera.poseAt(0)).toBeNull();
    });

    it('releases a pre-spawn interpolation and attachment too', () => {
      const camera = new CameraScript();
      camera.interpolatePosition(ORIGIN, TEN, 5000, CAMERA_CUT.MOVE, 0);
      camera.attachToObject(9);
      camera.releaseOnSpawn();
      expect(camera.attachedObjectOf()).toBeNull();
      expect(camera.poseAt(100)).toBeNull();
    });

    it('releases again on every later spawn, keeping a post-spawn camera until then', () => {
      const camera = new CameraScript();
      camera.setPosition(TEN);
      camera.releaseOnSpawn();
      camera.setPosition(ORIGIN); // OnPlayerSpawn script camera
      expect(camera.poseAt(0)!.position).toStrictEqual(ORIGIN);
      camera.releaseOnSpawn(); // respawn after death
      expect(camera.poseAt(16)).toBeNull();
    });

    it('the disconnect reset (release) still clears a post-spawn camera', () => {
      const camera = new CameraScript();
      camera.releaseOnSpawn();
      camera.setPosition(TEN);
      camera.release();
      expect(camera.isActive()).toBe(false);
      expect(camera.poseAt(0)).toBeNull();
    });
  });
});
