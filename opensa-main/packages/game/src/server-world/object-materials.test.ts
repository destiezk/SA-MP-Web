import { BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { ObjectMaterials } from './object-materials';
import { ServerObjectsSystem } from './server-objects.system';
import { ObjectAttachmentType, ObjectMaterialType, type ServerObject, type ServerObjectMaterialData } from './types';

function data(overrides: Partial<ServerObjectMaterialData> = {}): ServerObjectMaterialData {
  return {
    alignment: 1,
    backgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    bold: true,
    fontColour: { a: 255, b: 255, g: 255, r: 255 },
    fontOrTexture: 'wall',
    fontSize: 24,
    materialColour: { a: 255, b: 0, g: 0, r: 255 },
    materialSize: 90,
    model: 1337,
    textOrTXD: 'labins01_la',
    type: ObjectMaterialType.Default,
    used: true,
    ...overrides,
  };
}
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
function mesh(): Mesh<BoxGeometry, MeshBasicMaterial[]> {
  return new Mesh(new BoxGeometry(), [new MeshBasicMaterial(), new MeshBasicMaterial()]);
}
function object(Materials: ServerObjectMaterialData[] = []): ServerObject {
  return {
    AttachmentData: {
      id: 0,
      offset: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      syncRotation: false,
      type: ObjectAttachmentType.None,
    },
    CameraCollision: true,
    DrawDistance: 100,
    isDL: false,
    Materials,
    MaterialsCount: 1,
    ModelID: 1337,
    ObjectID: 1,
    Position: { x: 0, y: 0, z: 0 },
    Rotation: { x: 0, y: 0, z: 0 },
  };
}

describe('ObjectMaterials', () => {
  describe('negative cases', () => {
    it.each([
      ['a texture replacement', ObjectMaterialType.Default],
      ['a generated text slot', ObjectMaterialType.Text],
    ])('never renders %s unlit or emissive (it glowed at night beside dark neighbours)', (_label, type) => {
      const target = mesh();
      const controller = new ObjectMaterials(undefined, () => new Texture());
      controller.attach(target);
      controller.set(0, data({ type }));
      const replaced = target.material[0] as unknown as MeshBasicMaterial | MeshStandardMaterial;
      // The untouched slot is the model's own lit material; the replacement must match its lighting class.
      expect(replaced).not.toBeInstanceOf(MeshBasicMaterial);
      expect(replaced).toBeInstanceOf(MeshStandardMaterial);
      const lit = replaced as MeshStandardMaterial;
      expect(lit.emissive.getHex()).toBe(0x000000);
      expect(lit.metalness).toBe(0);
      expect(lit.roughness).toBe(1);
      expect(lit.vertexColors).toBe(false);
    });
    it('keeps the model material when a text slot produced no texture (native draws nothing for a bad size code)', () => {
      const target = mesh();
      const original = [...target.material];
      const controller = new ObjectMaterials(undefined, () => null);
      controller.attach(target);
      controller.set(0, data({ type: ObjectMaterialType.Text }));
      expect(target.material[0]).toBe(original[0]);
      expect(target.material[1]).toBe(original[1]);
      // a previously rendered text slot goes back to the model material when its replacement draws nothing
      let texture: null | Texture = new Texture();
      const second = new ObjectMaterials(undefined, () => texture);
      second.attach(target);
      second.set(0, data({ type: ObjectMaterialType.Text }));
      expect(target.material[0]).not.toBe(original[0]);
      texture = null;
      second.set(0, data({ type: ObjectMaterialType.Text }));
      expect(target.material[0]).toBe(original[0]);
    });
    it('rejects invalid slots and unused entries without allocating or loading', () => {
      const load = vi.fn(() => Promise.resolve(null));
      const controller = new ObjectMaterials(load);
      const target = mesh();
      const original = target.material;
      controller.attach(target);
      controller.set(-1, data());
      controller.set(16, data());
      controller.set(0.5, data());
      controller.set(0, data({ used: false }));
      expect(target.material).toBe(original);
      expect(load).not.toHaveBeenCalled();
    });
    it('ignores a superseded TXD promise and preserves the newer slot', async () => {
      let resolve!: (texture: Texture) => void;
      const controller = new ObjectMaterials(
        () =>
          new Promise<Texture>((res) => {
            resolve = res;
          }),
        () => new Texture(),
      );
      const target = mesh();
      controller.attach(target);
      controller.set(0, data());
      controller.set(0, data({ textOrTXD: 'LATEST', type: ObjectMaterialType.Text }));
      const latest = target.material[0];
      resolve(new Texture());
      await flush();
      expect(target.material[0]).toBe(latest);
      expect(controller.snapshot()[0].text).toBe('LATEST');
    });
    it('retains the original map when the requested dictionary fails', async () => {
      const target = mesh();
      const originalTexture = new Texture();
      target.material[1].map = originalTexture;
      const controller = new ObjectMaterials(() => Promise.reject(new Error('missing')));
      controller.attach(target);
      controller.set(1, data());
      await flush();
      expect(target.material[1].map).toBe(originalTexture);
      expect(target.material[1].color.getHex()).toBe(0xff0000);
    });
    it('does not render late texture completion after disposal or dispose borrowed resources', async () => {
      let resolve!: (texture: Texture) => void;
      const texture = new Texture();
      const textureDispose = vi.spyOn(texture, 'dispose');
      const target = mesh();
      const original = target.material[0];
      const originalDispose = vi.spyOn(original, 'dispose');
      const controller = new ObjectMaterials(
        () =>
          new Promise<Texture>((res) => {
            resolve = res;
          }),
      );
      controller.attach(target);
      controller.set(0, data());
      const overrideDispose = vi.spyOn(target.material[0], 'dispose');
      controller.dispose();
      resolve(texture);
      await flush();
      expect(target.material[0]).toBe(original);
      expect(overrideDispose).toHaveBeenCalledOnce();
      expect(originalDispose).not.toHaveBeenCalled();
      expect(textureDispose).not.toHaveBeenCalled();
    });
  });
  describe('positive cases', () => {
    it('changes only the requested material table slot across atomics and isolates shared model clones', () => {
      const source = new Group();
      source.add(mesh(), mesh());
      const a = source.clone();
      const b = source.clone();
      const original = (b.children[0] as Mesh).material;
      const controller = new ObjectMaterials();
      controller.attach(a);
      controller.set(1, data());
      const aMaterials = (a.children[0] as Mesh).material as MeshBasicMaterial[];
      expect(aMaterials[0]).toBe((original as MeshBasicMaterial[])[0]);
      expect(aMaterials[1]).not.toBe((original as MeshBasicMaterial[])[1]);
      expect((b.children[0] as Mesh).material).toBe(original);
      expect(controller.snapshot()[0].targets).toBe(2);
    });
    it('uses colour zero as white untinted texture and borrows the resolved dictionary texture', async () => {
      const texture = new Texture();
      const dispose = vi.spyOn(texture, 'dispose');
      const target = mesh();
      const controller = new ObjectMaterials(() => Promise.resolve(texture));
      controller.attach(target);
      controller.set(0, data({ materialColour: { a: 0, b: 0, g: 0, r: 0 } }));
      await flush();
      expect(target.material[0].map).toBe(texture);
      expect(target.material[0].color.getHex()).toBe(0xffffff);
      expect(target.material[0].opacity).toBe(1);
      controller.dispose();
      expect(dispose).not.toHaveBeenCalled();
    });
    it('preserves replacement texture alpha on an originally opaque slot', async () => {
      const texture = new Texture();
      texture.userData.hasAlpha = true;
      const target = mesh();
      const controller = new ObjectMaterials(() => Promise.resolve(texture));
      controller.attach(target);
      controller.set(0, data());
      await flush();
      expect(target.material[0].transparent).toBe(true);
      expect(target.material[0].alphaTest).toBe(0.5);
    });
    it('disposes generated text textures once when replaced and when the object is destroyed', () => {
      const first = new Texture();
      const second = new Texture();
      const d1 = vi.spyOn(first, 'dispose');
      const d2 = vi.spyOn(second, 'dispose');
      const create = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
      const controller = new ObjectMaterials(undefined, create);
      controller.attach(mesh());
      controller.set(0, data({ type: ObjectMaterialType.Text }));
      controller.set(0, data({ type: ObjectMaterialType.Text }));
      expect(d1).toHaveBeenCalledOnce();
      controller.dispose();
      controller.dispose();
      expect(d2).toHaveBeenCalledOnce();
    });
    it('applies sparse CreateObject slots and a newer RPC84 received before model completion', async () => {
      let resolve!: (model: Group) => void;
      const root = new Group();
      const system = new ServerObjectsSystem({
        entityRoot: root,
        loadObjectModel: (): Promise<Group> =>
          new Promise((res) => {
            resolve = res;
          }),
        now: null,
      });
      const sparse: ServerObjectMaterialData[] = [];
      sparse[1] = data();
      system.create(object(sparse));
      system.setMaterial(1, 1, data({ materialColour: { a: 128, b: 0, g: 255, r: 0 } }));
      const model = new Group();
      model.add(mesh());
      resolve(model);
      await flush();
      const rendered = root.children[0].children[0].children[0] as Mesh<BoxGeometry, MeshBasicMaterial[]>;
      expect(rendered.material[1].color.getHex()).toBe(0x00ff00);
      expect(rendered.material[1].opacity).toBeCloseTo(128 / 255);
      expect(system.snapshot()[0].materials[0].slot).toBe(1);
    });
    it('does not leak a destroyed object material into a reused id or reconnect', async () => {
      const source = new Group();
      source.add(mesh());
      const root = new Group();
      const system = new ServerObjectsSystem({
        entityRoot: root,
        loadObjectModel: (): Promise<Group> => Promise.resolve(source),
        now: null,
      });
      const sparse: ServerObjectMaterialData[] = [];
      sparse[0] = data();
      system.create(object(sparse));
      system.destroy(1);
      system.create(object());
      await flush();
      expect(system.snapshot()[0].materials).toEqual([]);
      system.dispose();
      system.create(object());
      await flush();
      expect(system.snapshot()[0].materials).toEqual([]);
      expect(root.children).toHaveLength(1);
    });
  });
});
