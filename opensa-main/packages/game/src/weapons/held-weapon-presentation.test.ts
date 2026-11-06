import { Bone, Group, Matrix4, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { HELD_FIREARMS, HELD_NON_FIREARMS } from './held-weapon-models';
import {
  heldParachuteBinding,
  heldWeaponAttachment,
  heldWeaponBinding,
  type HeldWeaponInput,
  type HeldWeaponModel,
  HeldWeaponPresentation,
} from './held-weapon-presentation';
import { meleeWeaponInfo } from './non-firearm-weapons';
import { loadWeaponIndex, lookupWeapon } from './weapon-info';

const profile = lookupWeapon(loadWeaponIndex(null), 'PISTOL')!;
function expectMatrix(actual: readonly number[], expected: Matrix4): void {
  actual.forEach((value, index) => expect(value).toBeCloseTo(expected.elements[index], 9));
}
function input(ped: Group): HeldWeaponInput {
  return { ped, profile, visible: true, weaponId: 22 };
}
function owned(): HeldWeaponModel {
  return { dispose: vi.fn(), object: new Group() };
}
function rig(): { left: Bone; ped: Group; right: Bone } {
  const ped = new Group();
  const right = new Bone();
  const left = new Bone();
  right.userData.hanimId = 24;
  left.userData.hanimId = 34;
  right.position.set(0.3, 0.1, 1.2);
  left.position.set(-0.3, 0.1, 1.2);
  ped.add(right, left);

  return { left, ped, right };
}
/** The rig plus a SPINE1 bone (HAnim 3) that is clearly not at the right hand. */
function rigWithSpine(): { ped: Group; right: Bone; spine: Bone } {
  const { ped, right } = rig();
  const spine = new Bone();
  spine.userData.hanimId = 3;
  spine.position.set(0.05, -0.2, 1.0);
  spine.rotation.set(0.3, -0.4, 0.5);
  ped.add(spine);

  return { ped, right, spine };
}
/** RenderWeaponPedsForPC type 46 as one literal: T(0.1,-0.15,0) * Ry(+90 deg), column-major (Three element order). */
const PARACHUTE_LOCAL = new Matrix4().fromArray([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0.1, -0.15, 0, 1]);
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe('HeldWeaponPresentation', () => {
  describe('negative cases', () => {
    it('hides unsupported IDs and refuses an unrelated profile/model', async () => {
      const loader = vi.fn(() => Promise.resolve(owned()));
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped } = rig();
      for (const weaponId of [0, 19, 21, 47]) presentation.update({ ...input(ped), weaponId });
      presentation.update({ ...input(ped), profile: { ...profile, modelId: 348 } });
      await settle();
      expect(loader).not.toHaveBeenCalled();
      expect(presentation.snapshot().status).toBe('hidden');
    });

    it('never moves the parachute pack to a hand: without a SPINE1 bone it stays hidden at no invented position', async () => {
      const presentation = new HeldWeaponPresentation(new Group(), () => Promise.resolve(owned()));
      const { ped } = rig();
      presentation.update({ ped, profile: meleeWeaponInfo('PARACHUTE'), visible: true, weaponId: 46 });
      await settle();
      const [instance] = presentation.snapshot().instances;
      expect(instance).toMatchObject({ boneTag: 3, handMatrixWorld: null, visible: false });
    });

    it('releases the parachute pack for fists, an invisible ped and a profile that names another model', async () => {
      const model = owned();
      const loader = vi.fn(() => Promise.resolve(model));
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped } = rigWithSpine();
      presentation.update({ ped, profile: { ...profile, modelId: 346 }, visible: true, weaponId: 46 });
      presentation.update({ ped, profile: null, visible: true, weaponId: 0 });
      await settle();
      expect(loader).not.toHaveBeenCalled();
      presentation.update({ ped, profile: null, visible: true, weaponId: 46 });
      await settle();
      expect(presentation.snapshot().status).toBe('ready');
      presentation.update({ ped, profile: null, visible: false, weaponId: 46 });
      expect(model.dispose).toHaveBeenCalledOnce();
      expect(presentation.snapshot()).toMatchObject({ instances: [], modelId: null, status: 'hidden', weaponId: 0 });
    });

    it('never draws a firearm without its own profile, and refuses a non-firearm whose profile names another model', async () => {
      const loader = vi.fn(() => Promise.resolve(owned()));
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped } = rig();
      presentation.update({ ped, profile: null, visible: true, weaponId: 22 });
      presentation.update({ ped, profile, visible: true, weaponId: 4 });
      presentation.update({ ped, profile: meleeWeaponInfo('BASEBALLBAT'), visible: true, weaponId: 4 });
      await settle();
      expect(loader).not.toHaveBeenCalled();
      expect(presentation.snapshot().status).toBe('hidden');
    });

    it('hides a held non-firearm when the caller marks the ped invisible and releases its model', async () => {
      const model = owned();
      const presentation = new HeldWeaponPresentation(new Group(), () => Promise.resolve(model));
      const { ped } = rig();
      presentation.update({ ped, profile: null, visible: true, weaponId: 5 });
      await settle();
      presentation.update({ ped, profile: null, visible: false, weaponId: 5 });
      expect(model.dispose).toHaveBeenCalledOnce();
      expect(presentation.snapshot()).toMatchObject({ instances: [], status: 'hidden' });
    });

    it('does not add a left hand for any non-firearm melee profile (no twin flag in weapon.dat)', async () => {
      const presentation = new HeldWeaponPresentation(new Group(), () => Promise.resolve(owned()));
      const { ped } = rig();
      presentation.update({ ped, profile: meleeWeaponInfo('KNIFE'), visible: true, weaponId: 4 });
      await settle();
      const snapshot = presentation.snapshot();
      expect(snapshot.dual).toBe(false);
      expect(snapshot.instances.map(({ hand }) => hand)).toEqual(['right']);
    });

    it('disposes pending models after holster and never attaches their stale completion', async () => {
      let complete!: (model: HeldWeaponModel) => void;
      const loader = (): Promise<HeldWeaponModel> =>
        new Promise<HeldWeaponModel>((resolve) => {
          complete = resolve;
        });
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped } = rig();
      presentation.update(input(ped));
      await settle();
      presentation.update({ ...input(ped), visible: false });
      const model = owned();
      complete(model);
      await settle();
      expect(model.dispose).toHaveBeenCalledOnce();
      expect(presentation.rootGroup.children).toHaveLength(0);
      expect(presentation.snapshot().status).toBe('hidden');
    });

    it('does not retry missing assets every frame; re-equipping permits a new load', async () => {
      const loader = vi.fn(() => Promise.reject(new Error('missing native dff')));
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped } = rig();
      presentation.update(input(ped));
      await settle();
      for (let i = 0; i < 30; i++) presentation.update(input(ped));
      await settle();
      expect(loader).toHaveBeenCalledOnce();
      expect(presentation.snapshot()).toMatchObject({ error: 'missing native dff', status: 'missing' });
      presentation.update({ ...input(ped), visible: false });
      presentation.update(input(ped));
      await settle();
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('hides missing/invisible hands and singular parent transforms without invented positions', async () => {
      const parent = new Group();
      const { ped, right } = rig();
      const presentation = new HeldWeaponPresentation(parent, () => Promise.resolve(owned()));
      presentation.update(input(ped));
      await settle();
      right.visible = false;
      presentation.update(input(ped));
      expect(presentation.snapshot().instances[0].visible).toBe(false);
      right.visible = true;
      parent.scale.setScalar(0);
      presentation.update(input(ped));
      expect(presentation.snapshot().instances[0].visible).toBe(false);
      parent.scale.setScalar(1);
      right.removeFromParent();
      presentation.update(input(ped));
      expect(presentation.snapshot().instances[0].visible).toBe(false);
    });

    it('releases an already loaded twin if its other hand load fails', async () => {
      const first = owned();
      const loader = vi.fn().mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('transfer failed'));
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped } = rig();
      presentation.update({ ...input(ped), profile: { ...profile, flags: profile.flags | 0x0800 } });
      await settle();
      expect(first.dispose).toHaveBeenCalledOnce();
      expect(presentation.snapshot()).toMatchObject({ instances: [], status: 'missing' });
    });
  });

  describe('positive cases', () => {
    it('binds the model to actual animated hand world matrices under independent converted roots', async () => {
      const scene = new Group();
      const entities = new Group();
      entities.rotation.x = -Math.PI / 2;
      const { ped, right } = rig();
      ped.position.set(15, 20, 30);
      ped.rotation.z = 0.7;
      entities.add(ped);
      scene.add(entities);
      const presentation = new HeldWeaponPresentation(scene, () => Promise.resolve(owned()));
      presentation.update(input(ped));
      await settle();
      expectMatrix(presentation.snapshot().instances[0].matrixWorld, right.matrixWorld);
      right.rotation.z = -0.8;
      right.position.x += 0.1;
      presentation.update(input(ped));
      expectMatrix(presentation.snapshot().instances[0].matrixWorld, right.matrixWorld);
    });

    it('uses native twin flags and the left hand rotation/translation, preserving separate ownership', async () => {
      const models: HeldWeaponModel[] = [];
      const presentation = new HeldWeaponPresentation(new Group(), () => {
        const model = owned();
        models.push(model);

        return Promise.resolve(model);
      });
      const { left, ped } = rig();
      presentation.update({ ...input(ped), profile: { ...profile, flags: profile.flags | 0x0800 } });
      await settle();
      const snapshot = presentation.snapshot();
      expect(snapshot).toMatchObject({ dual: true, status: 'ready' });
      const leftModel = snapshot.instances.find((entry) => entry.hand === 'left')!;
      expectMatrix(leftModel.matrixWorld, left.matrixWorld.clone().multiply(heldWeaponBinding('left')));
      expect(models[0].object).not.toBe(models[1].object);
      presentation.dispose();
      presentation.dispose();
      models.forEach((model) => expect(model.dispose).toHaveBeenCalledOnce());
      expect(presentation.rootGroup.parent).toBeNull();
    });

    it('replaces resources on skin root replacement and does not dispose another player model', async () => {
      const models: HeldWeaponModel[] = [];
      const loader = (): Promise<HeldWeaponModel> => {
        const model = owned();
        models.push(model);

        return Promise.resolve(model);
      };
      const parent = new Group();
      const local = new HeldWeaponPresentation(parent, loader);
      const remote = new HeldWeaponPresentation(parent, loader);
      local.update(input(rig().ped));
      remote.update(input(rig().ped));
      await settle();
      local.update(input(rig().ped));
      await settle();
      expect(models[0].dispose).toHaveBeenCalledOnce();
      expect(models[1].dispose).not.toHaveBeenCalled();
      expect(models[2].dispose).not.toHaveBeenCalled();
      local.dispose();
      expect(remote.snapshot().status).toBe('ready');
      remote.dispose();
    });

    it('holds every evidenced non-firearm model on R_HAND (HAnim 24) with an identity binding, profile-less', async () => {
      for (const [weaponId, entry] of HELD_NON_FIREARMS) {
        if (weaponId === 46) continue; // the parachute pack hangs on SPINE1, see its own cases
        const loader = vi.fn(() => Promise.resolve(owned()));
        const presentation = new HeldWeaponPresentation(new Group(), loader);
        const { ped, right } = rig();
        presentation.update({ ped, profile: null, visible: true, weaponId });
        await settle();
        expect(loader, entry.modelName).toHaveBeenCalledTimes(1);
        expect(loader).toHaveBeenCalledWith(entry.modelId);
        const snapshot = presentation.snapshot();
        expect(snapshot, entry.modelName).toMatchObject({
          dual: false,
          modelId: entry.modelId,
          status: 'ready',
          weaponId,
        });
        expect(snapshot.instances).toHaveLength(1);
        expect(snapshot.instances[0]).toMatchObject({ boneTag: 24, hand: 'right', visible: true });
        expectMatrix(snapshot.instances[0].bindingMatrix, new Matrix4());
        expectMatrix(snapshot.instances[0].matrixWorld, right.matrixWorld);
        presentation.dispose();
      }
    });

    it('accepts the weapon.dat melee profile of the same weapon and follows the animated hand', async () => {
      const presentation = new HeldWeaponPresentation(new Group(), () => Promise.resolve(owned()));
      const { ped, right } = rig();
      presentation.update({ ped, profile: meleeWeaponInfo('KATANA'), visible: true, weaponId: 8 });
      await settle();
      right.rotation.y = 0.6;
      right.position.z += 0.2;
      presentation.update({ ped, profile: meleeWeaponInfo('KATANA'), visible: true, weaponId: 8 });
      expect(presentation.snapshot()).toMatchObject({ modelId: 339, status: 'ready' });
      expectMatrix(presentation.snapshot().instances[0].matrixWorld, right.matrixWorld);
    });

    it('swaps pistol, knife and bat by releasing the previous instance before loading the next model', async () => {
      const models: HeldWeaponModel[] = [];
      const loader = vi.fn<(modelId: number) => Promise<HeldWeaponModel>>(() => {
        const model = owned();
        models.push(model);

        return Promise.resolve(model);
      });
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped } = rig();
      presentation.update(input(ped));
      await settle();
      presentation.update({ ped, profile: meleeWeaponInfo('KNIFE'), visible: true, weaponId: 4 });
      await settle();
      presentation.update({ ped, profile: null, visible: true, weaponId: 5 });
      await settle();
      expect(loader.mock.calls.map(([modelId]) => modelId)).toEqual([346, 335, 336]);
      expect(models[0].dispose).toHaveBeenCalledOnce();
      expect(models[1].dispose).toHaveBeenCalledOnce();
      expect(models[2].dispose).not.toHaveBeenCalled();
      expect(presentation.rootGroup.children).toHaveLength(1);
    });

    it('hangs the parachute pack on SPINE1 (HAnim 3) with the native translate(0.1,-0.15,0) and +90 degree Y rotation', async () => {
      const scene = new Group();
      const entities = new Group();
      entities.rotation.x = -Math.PI / 2;
      const { ped, right, spine } = rigWithSpine();
      ped.position.set(15, 20, 30);
      ped.rotation.z = 0.7;
      entities.add(ped);
      scene.add(entities);
      const loader = vi.fn(() => Promise.resolve(owned()));
      const presentation = new HeldWeaponPresentation(scene, loader);
      presentation.update({ ped, profile: null, visible: true, weaponId: 46 });
      await settle();
      expect(loader).toHaveBeenCalledTimes(1);
      expect(loader).toHaveBeenCalledWith(371);
      const snapshot = presentation.snapshot();
      expect(snapshot).toMatchObject({ dual: false, modelId: 371, status: 'ready', weaponId: 46 });
      expect(snapshot.instances).toHaveLength(1);
      expect(snapshot.instances[0]).toMatchObject({ boneTag: 3, hand: 'right', visible: true });
      expectMatrix(snapshot.instances[0].handMatrixWorld!, spine.matrixWorld);
      expectMatrix(snapshot.instances[0].bindingMatrix, PARACHUTE_LOCAL);
      expectMatrix(snapshot.instances[0].matrixWorld, spine.matrixWorld.clone().multiply(PARACHUTE_LOCAL));
      expect(snapshot.instances[0].matrixWorld).not.toEqual(right.matrixWorld.toArray());
      spine.rotation.z = -0.9;
      spine.position.y += 0.3;
      presentation.update({ ped, profile: null, visible: true, weaponId: 46 });
      expectMatrix(
        presentation.snapshot().instances[0].matrixWorld,
        spine.matrixWorld.clone().multiply(PARACHUTE_LOCAL),
      );
    });

    it('accepts the weapon.dat parachute profile (no twin flag) and swaps knife <-> pack between hand and spine', async () => {
      const models: HeldWeaponModel[] = [];
      const loader = vi.fn<(modelId: number) => Promise<HeldWeaponModel>>(() => {
        const model = owned();
        models.push(model);

        return Promise.resolve(model);
      });
      const presentation = new HeldWeaponPresentation(new Group(), loader);
      const { ped, right, spine } = rigWithSpine();
      presentation.update({ ped, profile: meleeWeaponInfo('PARACHUTE'), visible: true, weaponId: 46 });
      await settle();
      expect(presentation.snapshot()).toMatchObject({ dual: false, modelId: 371, status: 'ready' });
      expectMatrix(
        presentation.snapshot().instances[0].matrixWorld,
        spine.matrixWorld.clone().multiply(PARACHUTE_LOCAL),
      );
      presentation.update({ ped, profile: null, visible: true, weaponId: 4 });
      await settle();
      expect(presentation.snapshot().instances.map(({ boneTag }) => boneTag)).toEqual([24]);
      expectMatrix(presentation.snapshot().instances[0].matrixWorld, right.matrixWorld);
      presentation.update({ ped, profile: null, visible: true, weaponId: 46 });
      await settle();
      expect(loader.mock.calls.map(([modelId]) => modelId)).toEqual([371, 335, 371]);
      expect(models[0].dispose).toHaveBeenCalledOnce();
      expect(models[1].dispose).toHaveBeenCalledOnce();
      expect(models[2].dispose).not.toHaveBeenCalled();
      expect(presentation.snapshot().instances.map(({ boneTag }) => boneTag)).toEqual([3]);
      expect(presentation.rootGroup.children).toHaveLength(1);
    });

    it('pins fourteen distinct native models including TEC9 model372', () => {
      expect(HELD_FIREARMS.size).toBe(14);
      expect(new Set([...HELD_FIREARMS.values()].map((entry) => entry.modelId)).size).toBe(14);
      expect(HELD_FIREARMS.get(32)).toMatchObject({ modelId: 372, modelName: 'tec9' });
    });
  });
});

describe('heldWeaponAttachment', () => {
  describe('negative cases', () => {
    it('never puts a hand weapon on the spine or the pack on a hand, whatever the instance slot', () => {
      for (const weaponId of [4, 22, 44, 45]) {
        for (const hand of ['left', 'right'] as const) expect(heldWeaponAttachment(weaponId, hand).boneTag).not.toBe(3);
      }
      for (const hand of ['left', 'right'] as const) expect(heldWeaponAttachment(46, hand).boneTag).toBe(3);
    });

    it('keeps goggles (44/45) in the right hand with the identity binding (worn state is not observable)', () => {
      for (const weaponId of [44, 45]) {
        const attachment = heldWeaponAttachment(weaponId, 'right');
        expect(attachment).toMatchObject({ boneTag: 24, sampBone: 6 });
        expectMatrix(attachment.binding.toArray(), new Matrix4());
      }
    });
  });

  describe('positive cases', () => {
    it('binds the parachute to SA-MP bone 1 (HAnim 3) with translate(0.1,-0.15,0) then rotation Y +90', () => {
      const attachment = heldWeaponAttachment(46, 'right');
      expect(attachment).toMatchObject({ boneTag: 3, sampBone: 1 });
      expectMatrix(attachment.binding.toArray(), PARACHUTE_LOCAL);
      expectMatrix(heldParachuteBinding().toArray(), PARACHUTE_LOCAL);
      const origin = new Vector3().applyMatrix4(attachment.binding);
      expect(origin.toArray()).toEqual([expect.closeTo(0.1, 9), expect.closeTo(-0.15, 9), expect.closeTo(0, 9)]);
      // Right-handed +90 about Y sends the model's +Z axis to +X (and +X to -Z): row-vector RenderWare form == this column form.
      const along = new Vector3(0, 0, 1).transformDirection(attachment.binding);
      expect(along.toArray()).toEqual([expect.closeTo(1, 9), expect.closeTo(0, 9), expect.closeTo(0, 9)]);
    });

    it('keeps the hand weapons on R_HAND (24, bone 6) and the twin left hand on L_HAND (34, bone 5)', () => {
      expect(heldWeaponAttachment(4, 'right')).toMatchObject({ boneTag: 24, sampBone: 6 });
      expect(heldWeaponAttachment(22, 'left')).toMatchObject({ boneTag: 34, sampBone: 5 });
      expectMatrix(heldWeaponAttachment(22, 'left').binding.toArray(), heldWeaponBinding('left'));
    });
  });
});
