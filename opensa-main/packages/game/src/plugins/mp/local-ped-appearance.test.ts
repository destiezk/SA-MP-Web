import { Bone, BoxGeometry, Group, Mesh, MeshBasicMaterial, Skeleton, Texture } from 'three';
import { describe, expect, it, type Mock, vi } from 'vitest';

import type { CharacterModel } from '../../interfaces/world-adapter.interface';

import { disposeOwnedLocalPedModel, LocalPedAppearance } from './local-ped-appearance';

function deferred(): { promise: Promise<CharacterModel>; resolve: (model: CharacterModel) => void } {
  let resolve!: (model: CharacterModel) => void;
  const promise = new Promise<CharacterModel>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}
function ped(name: string): CharacterModel {
  const object = new Group();
  const bone = new Bone();
  bone.name = name;
  bone.userData.hanimId = 3;
  object.name = name;
  object.add(bone);

  return { bonesByName: new Map([[name, bone]]), object, skeleton: new Skeleton([bone]) };
}
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
function setup(
  load: (skin: number) => Promise<CharacterModel>,
  initialSkin?: number,
): {
  appearance: LocalPedAppearance;
  initial: CharacterModel;
  onChange: Mock;
  release: Mock;
  root: Group;
} {
  const initial = ped('default');
  const root = new Group();
  root.position.set(2500, -1600, 13);
  root.add(initial.object);
  const release = vi.fn();
  const onChange = vi.fn();
  const appearance = new LocalPedAppearance({
    initial,
    initialSkin,
    load,
    onChange,
    placement: { offset: [0, 0, 0.04], rotation: [0, 0, 0], scale: 1 },
    release,
    root,
  });

  return { appearance, initial, onChange, release, root };
}

describe('LocalPedAppearance', () => {
  describe('negative cases', () => {
    it('rejects invalid identifiers and deduplicates repeated frame snapshots', async () => {
      const pending = deferred();
      const load = vi.fn(() => pending.promise);
      const { appearance } = setup(load);
      for (const skin of [-1, NaN, Infinity, 1.5]) expect(appearance.setSkin(skin)).toBe(false);
      expect(appearance.setSkin(120)).toBe(true);
      expect(appearance.setSkin(120)).toBe(false);
      await settle();
      expect(load).toHaveBeenCalledExactlyOnceWith(120);
    });

    it('releases an out-of-order skin120 result without replacing the newer skin300', async () => {
      const native = deferred();
      const addon = deferred();
      const oldModel = ped('native120');
      const newModel = ped('addon300');
      const { appearance, onChange, release, root } = setup((skin) => (skin === 120 ? native.promise : addon.promise));
      appearance.setSkin(120);
      await settle();
      appearance.setSkin(300);
      await settle();
      addon.resolve(newModel);
      await settle();
      native.resolve(oldModel);
      await settle();
      expect(root.children).toEqual([newModel.object]);
      expect(release).toHaveBeenCalledExactlyOnceWith(oldModel);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(newModel);
      expect(appearance.snapshot()).toMatchObject({ renderedSkin: 300, requestedSkin: 300, status: 'ready' });
    });

    it('invalidates pending loads on disconnect without disposing the retained default', async () => {
      const pending = deferred();
      const stale = ped('stale');
      const { appearance, initial, onChange, release, root } = setup(() => pending.promise);
      appearance.setSkin(120);
      await settle();
      appearance.reset();
      pending.resolve(stale);
      await settle();
      expect(root.children).toEqual([initial.object]);
      expect(release).toHaveBeenCalledExactlyOnceWith(stale);
      expect(onChange).not.toHaveBeenCalled();
      expect(appearance.snapshot()).toMatchObject({ renderedSkin: null, requestedSkin: null, status: 'default' });
    });

    it('restores explicit default on unsupported assets and does not retry the same failed skin per frame', async () => {
      const native = ped('native120');
      const load = vi.fn((skin: number) =>
        skin === 120 ? Promise.resolve(native) : Promise.reject(new Error('No mapping for299')),
      );
      const { appearance, initial, release, root } = setup(load);
      appearance.setSkin(120);
      await settle();
      appearance.setSkin(299);
      await settle();
      expect(root.children).toEqual([initial.object]);
      expect(release).toHaveBeenCalledExactlyOnceWith(native);
      expect(appearance.snapshot()).toEqual({
        error: 'No mapping for299',
        renderedSkin: null,
        requestedSkin: 299,
        status: 'failed',
      });
      expect(appearance.setSkin(299)).toBe(false);
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('rolls back a failed host rig rebind and releases its rejected model', async () => {
      const replacement = ped('unbound');
      const { appearance, initial, onChange, release, root } = setup(() => Promise.resolve(replacement));
      onChange.mockImplementation(() => {
        throw new Error('cannot bind rig');
      });
      appearance.setSkin(120);
      await settle();
      expect(root.children).toEqual([initial.object]);
      expect(release).toHaveBeenCalledExactlyOnceWith(replacement);
      expect(appearance.snapshot()).toMatchObject({ error: 'cannot bind rig', renderedSkin: null, status: 'failed' });
    });

    it('blocks every late write after teardown and releases a pending owned result once', async () => {
      const pending = deferred();
      const stale = ped('stale');
      const { appearance, initial, release, root } = setup(() => pending.promise);
      appearance.setSkin(120);
      await settle();
      appearance.dispose();
      appearance.dispose();
      pending.resolve(stale);
      await settle();
      expect(appearance.setSkin(300)).toBe(false);
      expect(root.children).toEqual([initial.object]);
      expect(release).toHaveBeenCalledExactlyOnceWith(stale);
      expect(appearance.snapshot().status).toBe('disposed');
    });
  });

  describe('positive cases', () => {
    it('replaces only the visual child and exposes the new real bones while preserving the physical root', async () => {
      const native = ped('native120');
      const addon = ped('addon300');
      const { appearance, initial, onChange, release, root } = setup((skin) =>
        Promise.resolve(skin === 120 ? native : addon),
      );
      const accessory = new Group();
      root.add(accessory);
      root.rotation.z = 1.2;
      const position = root.position.clone();
      const rotation = root.quaternion.clone();
      appearance.setSkin(120);
      await settle();
      expect(onChange).toHaveBeenLastCalledWith(native);
      expect(native.bonesByName.get('native120')?.userData.hanimId).toBe(3);
      expect(native.object.position.z).toBe(0.04);
      appearance.setSkin(300);
      await settle();
      expect(root.children).toContain(addon.object);
      expect(root.children).toContain(accessory);
      expect(root.children).not.toContain(native.object);
      expect(root.position).toEqual(position);
      expect(root.quaternion.toArray()).toEqual(rotation.toArray());
      expect(onChange).toHaveBeenLastCalledWith(addon);
      expect(release).toHaveBeenCalledExactlyOnceWith(native);
      initial.object.position.z = 0.047; // Retired locomotion bob must not become the new base offset.
      appearance.reset();
      expect(initial.object.position.z).toBe(0.04);
      expect(root.children).toContain(initial.object);
      expect(release).toHaveBeenLastCalledWith(addon);
      expect(release).not.toHaveBeenCalledWith(initial);
    });

    it('reuses actual retained CJ0 without a load or mixer rebind, including cancellation of pending120', async () => {
      const pending = deferred();
      const stale = ped('native120');
      const load = vi.fn(() => pending.promise);
      const { appearance, initial, onChange, release, root } = setup(load, 0);
      expect(appearance.setSkin(0)).toBe(true);
      expect(appearance.setSkin(0)).toBe(false);
      await settle();
      expect(load).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      appearance.setSkin(120);
      await settle();
      appearance.setSkin(0);
      pending.resolve(stale);
      await settle();
      expect(root.children).toEqual([initial.object]);
      expect(release).toHaveBeenCalledExactlyOnceWith(stale);
      expect(onChange).not.toHaveBeenCalled();
      expect(appearance.snapshot()).toEqual({ error: null, renderedSkin: 0, requestedSkin: 0, status: 'ready' });
    });

    it('restores retained CJ0 from a loaded replacement and releases only that replacement', async () => {
      const native = ped('native120');
      const load = vi.fn(() => Promise.resolve(native));
      const { appearance, initial, onChange, release, root } = setup(load, 0);
      appearance.setSkin(120);
      await settle();
      appearance.setSkin(0);
      expect(load).toHaveBeenCalledExactlyOnceWith(120);
      expect(root.children).toEqual([initial.object]);
      expect(onChange).toHaveBeenLastCalledWith(initial);
      expect(release).toHaveBeenCalledExactlyOnceWith(native);
    });

    it('allows a real skin0 loader while keeping unsupported CJ fallback an explicit loader decision', async () => {
      const cj = ped('default-cj');
      const { appearance, root } = setup(() => Promise.resolve(cj));
      appearance.setSkin(0);
      await settle();
      expect(root.children).toEqual([cj.object]);
      expect(appearance.snapshot()).toMatchObject({ renderedSkin: 0, status: 'ready' });
    });
  });
});

describe('disposeOwnedLocalPedModel', () => {
  describe('positive cases', () => {
    it('releases owned geometry/material/skeleton once while retaining borrowed texture maps', () => {
      const model = ped('owned');
      const texture = new Texture();
      const geometry = new BoxGeometry();
      const material = new MeshBasicMaterial({ map: texture });
      model.object.add(new Mesh(geometry, material), new Mesh(geometry, material));
      const geometryDispose = vi.spyOn(geometry, 'dispose');
      const materialDispose = vi.spyOn(material, 'dispose');
      const skeletonDispose = vi.spyOn(model.skeleton!, 'dispose');
      const textureDispose = vi.spyOn(texture, 'dispose');
      disposeOwnedLocalPedModel(model);
      disposeOwnedLocalPedModel(model);
      expect(geometryDispose).toHaveBeenCalledTimes(1);
      expect(materialDispose).toHaveBeenCalledTimes(1);
      expect(skeletonDispose).toHaveBeenCalledTimes(1);
      expect(textureDispose).not.toHaveBeenCalled();
    });
  });
});
