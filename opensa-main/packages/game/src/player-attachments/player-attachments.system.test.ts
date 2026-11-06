import { Bone, BoxGeometry, Group, Matrix4, Mesh, MeshBasicMaterial, Texture, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { PlayerAttachedObject } from './types';

import { resolvePedBoneWorldMatrix } from '../adapters/gta-sa-ped-bones';
import { PlayerAttachmentsSystem } from './player-attachments.system';

const flush = async (): Promise<void> => {
  for (let index = 0; index < 8; index++) await Promise.resolve();
};

function data(player = 1, index = 0): PlayerAttachedObject {
  return {
    AttachmentData: {
      bone: 2,
      colour1: { a: 0, b: 0, g: 0, r: 0 },
      colour2: { a: 0, b: 0, g: 0, r: 0 },
      model: 1502,
      offset: { x: 1, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 90 },
      scale: { x: 2, y: 3, z: 4 },
    },
    Create: true,
    Index: index,
    PlayerID: player,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('RPC 113 player attachments', () => {
  describe('negative cases', () => {
    it('keeps unsupported bones and failed models hidden without fallback geometry or repeated requests', async () => {
      const root = new Group();
      const loadModel = vi.fn((): Promise<Group> => Promise.reject(new Error('unpacked')));
      const system = new PlayerAttachmentsSystem({
        loadModel,
        resolveBoneWorldMatrix: (): Matrix4 => new Matrix4(),
        root,
      });
      const unsupported = data();
      unsupported.AttachmentData.bone = 99;
      system.set(unsupported);
      expect(loadModel).not.toHaveBeenCalled();
      expect(system.snapshot()[0].status).toBe('unsupported-bone');
      system.set(data());
      await flush();
      system.update();
      system.update();
      expect(loadModel).toHaveBeenCalledTimes(1);
      expect(system.snapshot()[0]).toMatchObject({ status: 'failed-model', visible: false });
      expect(root.children[0].children).toHaveLength(0);
    });

    it('rejects invalid slots/coordinates and does not let late replaced/removed/disconnected models return', async () => {
      const root = new Group();
      const pending = [deferred<Group>(), deferred<Group>(), deferred<Group>()];
      const loadModel = vi
        .fn()
        .mockReturnValueOnce(pending[0].promise)
        .mockReturnValueOnce(pending[1].promise)
        .mockReturnValueOnce(pending[2].promise);
      const system = new PlayerAttachmentsSystem({
        loadModel,
        resolveBoneWorldMatrix: (): Matrix4 => new Matrix4(),
        root,
      });
      system.set(data(1, 10));
      expect(root.children).toHaveLength(0);
      const invalid = data();
      invalid.AttachmentData.offset.x = NaN;
      system.set(invalid);
      expect(root.children).toHaveLength(0);
      system.set(data());
      await flush();
      system.set(data());
      await flush();
      const stale = new Group();
      pending[0].resolve(stale);
      await flush();
      expect(stale.parent).toBeNull();
      system.set({ ...data(), Create: false });
      pending[1].resolve(new Group());
      await flush();
      expect(root.children).toHaveLength(0);
      system.set(data());
      await flush();
      system.clear();
      pending[2].resolve(new Group());
      await flush();
      expect(system.snapshot()).toEqual([]);
      expect(root.children).toHaveLength(0);
      expect(loadModel).toHaveBeenCalledTimes(3);
      system.dispose();
      system.set(data());
      expect(root.children).toHaveLength(0);
    });
  });

  describe('positive cases', () => {
    it('composes live bone basis, offset, degree rotation and nonuniform scale in the attachment root space', async () => {
      const root = new Group();
      root.rotation.x = -Math.PI / 2;
      const ped = new Group();
      ped.position.set(10, 20, 30);
      ped.rotation.z = Math.PI / 2;
      root.add(ped);
      const head = new Bone();
      head.userData.hanimId = 5;
      head.position.z = 2;
      ped.add(head);
      const system = new PlayerAttachmentsSystem({
        loadModel: (): Promise<Group> => Promise.resolve(new Group()),
        resolveBoneWorldMatrix: (): Matrix4 | null => resolvePedBoneWorldMatrix(ped, 2),
        root,
      });
      system.set(data());
      await flush();
      system.update();
      const wrapper = root.getObjectByName('PlayerAttachment:1:0')!;
      wrapper.updateWorldMatrix(true, false);
      const worldPoint = new Vector3().setFromMatrixPosition(wrapper.matrixWorld);
      expect(worldPoint.x).toBeCloseTo(10);
      expect(worldPoint.y).toBeCloseTo(32);
      expect(worldPoint.z).toBeCloseTo(-21);
      const xAxis = new Vector3(1, 0, 0).transformDirection(wrapper.matrixWorld);
      expect(xAxis.x).toBeCloseTo(-1);
      expect(xAxis.y).toBeCloseTo(0);
      expect(xAxis.z).toBeCloseTo(0);
      const size = new Vector3().setFromMatrixScale(wrapper.matrixWorld);
      expect(size.toArray()).toEqual([2, 3, 4]);
      head.position.x = 2;
      system.update();
      wrapper.updateWorldMatrix(true, false);
      expect(new Vector3().setFromMatrixPosition(wrapper.matrixWorld).z).toBeCloseTo(-23);
      expect(system.snapshot()[0]).toMatchObject({ status: 'ready', visible: true });
    });

    it('hides during stream-out then follows a replacement skin bone without retaining the old transform', async () => {
      const root = new Group();
      let matrix: Matrix4 | null = new Matrix4().makeTranslation(1, 2, 3);
      const system = new PlayerAttachmentsSystem({
        loadModel: (): Promise<Group> => Promise.resolve(new Group()),
        resolveBoneWorldMatrix: (): Matrix4 | null => matrix,
        root,
      });
      system.set(data());
      await flush();
      system.update();
      matrix = null;
      system.update();
      expect(system.snapshot()[0]).toMatchObject({ status: 'missing-bone', visible: false });
      matrix = new Matrix4().makeTranslation(100, 200, 300);
      system.update();
      expect(system.snapshot()[0].matrix.slice(12, 15)).toEqual([101, 200, 300]);
      system.removePlayer(1);
      expect(system.snapshot()).toEqual([]);
    });

    it('isolates player slots and colour materials, preserves borrowed textures/geometry, and clears once', async () => {
      const root = new Group();
      const texture = new Texture();
      const geometry = new BoxGeometry();
      const original = [new MeshBasicMaterial({ map: texture }), new MeshBasicMaterial({ map: texture })];
      const sourceDispose = original.map((material) => vi.spyOn(material, 'dispose'));
      const textureDispose = vi.spyOn(texture, 'dispose');
      const geometryDispose = vi.spyOn(geometry, 'dispose');
      const meshes: Mesh[] = [];
      const system = new PlayerAttachmentsSystem({
        loadModel: (): Promise<Group> => {
          const mesh = new Mesh(geometry, original);
          meshes.push(mesh);

          return Promise.resolve(new Group().add(mesh));
        },
        resolveBoneWorldMatrix: (): Matrix4 => new Matrix4(),
        root,
      });
      const tinted = data();
      tinted.AttachmentData.colour1 = { a: 128, b: 0, g: 0, r: 255 };
      tinted.AttachmentData.colour2 = { a: 255, b: 0, g: 255, r: 0 };
      system.set(tinted);
      system.set(data(2));
      await flush();
      system.update();
      const tintedMaterials = meshes[0].material as MeshBasicMaterial[];
      const ownDispose = tintedMaterials.map((material) => vi.spyOn(material, 'dispose'));
      expect(tintedMaterials[0].color.getHex()).toBe(0xff0000);
      expect(tintedMaterials[0].opacity).toBeCloseTo(128 / 255);
      expect(tintedMaterials[1].color.getHex()).toBe(0x00ff00);
      expect(meshes[1].material).toEqual(original);
      system.removePlayer(1);
      expect(system.snapshot()).toHaveLength(1);
      system.clear();
      system.clear();
      for (const dispose of ownDispose) expect(dispose).toHaveBeenCalledTimes(1);
      for (const dispose of sourceDispose) expect(dispose).not.toHaveBeenCalled();
      expect(textureDispose).not.toHaveBeenCalled();
      expect(geometryDispose).not.toHaveBeenCalled();
    });
  });
});
