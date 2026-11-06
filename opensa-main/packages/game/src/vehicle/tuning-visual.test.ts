/* eslint-disable camelcase, @typescript-eslint/require-await -- fake async loaders; `ug_*` are the car DFF frame names */
import { BoxGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Texture, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { TuningAttachPoints, TuningTarget } from './tuning-visual';

import { TuningTemplateCache } from './tuning-template-cache';
import { addWheelRig } from './tuning-test-rig';
import { instantiateTemplate, TuningVisual } from './tuning-visual';

const PRIMARY = 0x3cff00;
const RGB: Record<number, readonly [number, number, number]> = {
  0: [0, 0, 0],
  1: [255, 255, 255],
  3: [10, 20, 30],
  7: [200, 100, 50],
};
const paintRgb = (index: number): readonly [number, number, number] => RGB[index] ?? [255, 255, 255];

/** A stock car body like `buildVehicle` makes: world-baked meshes plus damageable panels under pivots. */
function carBody(): { body: Group; bumperOk: Mesh; chassis: Mesh; exhaust: Mesh; pivot: Group } {
  const body = new Group();
  const exhaust = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  exhaust.name = 'exhaust_ok';
  exhaust.position.set(0, -1.5, -0.4);
  const paint = new MeshStandardMaterial();
  paint.name = 'remapsultanbody256';
  paint.map = new Texture();
  const chassis = new Mesh(new BoxGeometry(), paint);
  chassis.name = 'chassis';
  const pivot = new Group();
  pivot.name = 'bump_front';
  const bumperOk = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  bumperOk.name = 'bump_front_ok';
  const bumperDam = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  bumperDam.name = 'bump_front_dam';
  bumperDam.visible = false;
  pivot.add(bumperOk, bumperDam);
  body.add(exhaust, chassis, pivot);

  return { body, bumperOk, chassis, exhaust, pivot };
}

function pointsOf(entries: Record<string, Matrix4>): TuningAttachPoints {
  return new Map(Object.entries(entries).map(([name, matrix]) => [name, matrix.toArray()]));
}

function setup(
  points: null | TuningAttachPoints,
  templates: Record<number, null | Object3D> = {},
  onWarn?: (message: string) => void,
) {
  const load = vi.fn(async (id: number): Promise<Object3D> => {
    const template = templates[id] === undefined ? templateOf() : templates[id];
    if (template === null) throw new Error(`no model ${id}`);

    return template;
  });
  const loadAttachPoints = vi.fn(async () => points);
  const visual = new TuningVisual({ loadAttachPoints, onWarn, paintRgb, templates: new TuningTemplateCache(load) });

  return { load, loadAttachPoints, visual };
}

/** A component template: one marker-coloured mesh whose DFF frame offset is non-zero (it must be dropped). */
function templateOf(markerHex = PRIMARY): Object3D {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: markerHex }));
  mesh.position.set(0.5, -0.16, -0.17);

  return new Group().add(mesh);
}

const target = (object: Object3D, modelName = 'bravura', colour = { colour1: 3, colour2: 7 }): TuningTarget => ({
  colour,
  modelName,
  object,
});

const snapshot = (components: number[], paintjob: null | number = null) => ({ components, paintjob });

describe('TuningVisual', () => {
  describe('negative cases', () => {
    it('skips an upgrade whose car has no matching ug frame and adds nothing', async () => {
      const { body } = carBody();
      const { visual } = setup(pointsOf({ ug_roof: new Matrix4() }));

      const report = await visual.apply(target(body), snapshot([1001]));

      expect(report).toMatchObject({
        drawn: [],
        skipped: [{ id: 1001, reason: 'no-attach-point' }],
        status: 'applied',
      });
      expect(body.children.some((child) => child.name.startsWith('vehicleTuning'))).toBe(false);
    });

    it('skips everything that needs frames when the model has no attach points at all', async () => {
      const { body } = carBody();
      const { visual } = setup(null);

      const report = await visual.apply(target(body), snapshot([1001, 1008]));

      expect(report.drawn).toEqual([]);
      expect(report.skipped.map((entry) => entry.reason)).toEqual(['no-attach-point', 'no-attach-point']);
    });

    it('reports stereo and hydraulics as state only: no model is loaded and nothing is drawn', async () => {
      const { body } = carBody();
      const rig = addWheelRig(body);
      const { load, visual } = setup(pointsOf({}));

      const report = await visual.apply(target(body), snapshot([1086, 1087]));

      expect(report.drawn).toEqual([]);
      expect(report.skipped).toEqual([
        { id: 1086, reason: 'state-only' },
        { id: 1087, reason: 'state-only' },
      ]);
      expect(load).not.toHaveBeenCalled();
      expect(Object.values(rig.meshes).every((mesh) => mesh.visible)).toBe(true);
    });

    it('reports a component with no native placement rule as unmapped', async () => {
      const { body } = carBody();
      const { load, visual } = setup(pointsOf({}));

      const report = await visual.apply(target(body), snapshot([4242]));

      expect(report.skipped).toEqual([{ id: 4242, reason: 'unmapped' }]);
      expect(load).not.toHaveBeenCalled();
    });

    it('skips a wheel on a body without wheel rigs, warns, and leaves the car as it was', async () => {
      const { body } = carBody();
      const onWarn = vi.fn();
      const { visual } = setup(pointsOf({}), {}, onWarn);

      const report = await visual.apply(target(body), snapshot([1073]));

      expect(report.drawn).toEqual([]);
      expect(report.skipped).toEqual([{ id: 1073, reason: 'no-wheel-rig' }]);
      expect(onWarn).toHaveBeenCalledWith('component 1073: no wheel rig to replace');
      expect(body.getObjectByName('vehicleTuning:1073')).toBeUndefined();
    });

    it('keeps the stock wheels when the wheel model cannot be loaded', async () => {
      const { body } = carBody();
      const rig = addWheelRig(body);
      const { visual } = setup(pointsOf({}), { 1073: null });

      const report = await visual.apply(target(body), snapshot([1073]));

      expect(report.skipped).toEqual([{ id: 1073, reason: 'model-unavailable' }]);
      expect(Object.values(rig.meshes).every((mesh) => mesh.visible)).toBe(true);
      expect(Object.values(rig.spinners).every((spinner) => spinner.children.length === 1)).toBe(true);
    });

    it('skips a component whose model cannot be loaded and still draws the others', async () => {
      const { body } = carBody();
      const { visual } = setup(pointsOf({ ug_nitro: new Matrix4(), ug_spoiler: new Matrix4() }), { 1001: null });

      const report = await visual.apply(target(body), snapshot([1001, 1008]));

      expect(report.drawn).toEqual([1008]);
      expect(report.skipped).toEqual([{ id: 1001, reason: 'model-unavailable' }]);
    });

    it('skips a replacement when the car has no stock node for it and leaves the body alone', async () => {
      const body = new Group();
      const { visual } = setup(null);

      const report = await visual.apply(target(body), snapshot([1028]));

      expect(report.skipped).toEqual([{ id: 1028, reason: 'no-stock-node' }]);
      expect(body.children).toHaveLength(0);
    });

    it('discards an apply that finished after the vehicle was destroyed mid-load', async () => {
      const { body } = carBody();
      let release: (template: Object3D) => void = () => undefined;
      const slow = new Promise<Object3D>((resolve) => (release = resolve));
      const visual = new TuningVisual({
        loadAttachPoints: async () => pointsOf({ ug_nitro: new Matrix4() }),
        paintRgb,
        templates: new TuningTemplateCache(async () => slow),
      });

      const pending = visual.apply(target(body), snapshot([1008]));
      visual.dispose();
      release(templateOf());
      const report = await pending;

      expect(report.status).toBe('stale');
      expect(body.children.some((child) => child.name.startsWith('vehicleTuning'))).toBe(false);
    });

    it('lets the newest apply win: an older one still loading draws nothing', async () => {
      const { body } = carBody();
      const gates = new Map<number, (template: Object3D) => void>();
      const visual = new TuningVisual({
        loadAttachPoints: async () => pointsOf({ ug_nitro: new Matrix4(), ug_roof: new Matrix4() }),
        paintRgb,
        templates: new TuningTemplateCache(async (id) => new Promise<Object3D>((resolve) => gates.set(id, resolve))),
      });

      const first = visual.apply(target(body), snapshot([1008]));
      const second = visual.apply(target(body), snapshot([1006]));
      await vi.waitFor(() => expect(gates.size).toBe(2));
      gates.get(1006)?.(templateOf());
      gates.get(1008)?.(templateOf());

      expect((await first).status).toBe('stale');
      expect(await second).toMatchObject({ drawn: [1006], status: 'applied' });
      expect(body.children.filter((child) => child.name.startsWith('vehicleTuning'))).toHaveLength(1);
    });

    it('ignores a paintjob whose texture is unavailable and keeps the stock texture', async () => {
      const { body, chassis } = carBody();
      const stock = (chassis.material as MeshStandardMaterial).map;
      const visual = new TuningVisual({
        loadAttachPoints: async () => null,
        loadPaintjobTexture: async () => {
          throw new Error('remap txd not packed');
        },
        paintRgb,
        templates: new TuningTemplateCache(async () => templateOf()),
      });

      await visual.apply(target(body, 'sultan'), snapshot([], 1));

      expect((chassis.material as MeshStandardMaterial).map).toBe(stock);
    });

    it('does not share materials or geometry between two car instances, nor with the template', async () => {
      const first = carBody();
      const second = carBody();
      const template = templateOf();
      const templates = new TuningTemplateCache(async () => template);
      const deps = { loadAttachPoints: async () => pointsOf({ ug_nitro: new Matrix4() }), paintRgb, templates };
      const a = new TuningVisual(deps);
      const b = new TuningVisual(deps);

      await a.apply(target(first.body, 'bravura', { colour1: 3, colour2: 3 }), snapshot([1008]));
      await b.apply(target(second.body, 'bravura', { colour1: 7, colour2: 7 }), snapshot([1008]));

      const meshOf = (body: Group): Mesh => body.getObjectByName('vehicleTuning:1008')!.children[0] as Mesh;
      const materialA = meshOf(first.body).material as MeshStandardMaterial;
      const materialB = meshOf(second.body).material as MeshStandardMaterial;
      const templateMesh = template.children[0] as Mesh;
      expect(materialA).not.toBe(materialB);
      expect(materialA).not.toBe(templateMesh.material);
      expect(meshOf(first.body).geometry).not.toBe(meshOf(second.body).geometry);
      expect(meshOf(first.body).geometry).not.toBe(templateMesh.geometry);
      expect(materialA.color.getHex()).toBe(0x0a141e);
      expect(materialB.color.getHex()).toBe(0xc86432);
      expect((templateMesh.material as MeshStandardMaterial).color.getHex()).toBe(PRIMARY);
    });

    it('repainting one car leaves the other car component paint alone', async () => {
      const first = carBody();
      const second = carBody();
      const templates = new TuningTemplateCache(async () => templateOf());
      const deps = { loadAttachPoints: async () => pointsOf({ ug_nitro: new Matrix4() }), paintRgb, templates };
      const a = new TuningVisual(deps);
      const b = new TuningVisual(deps);
      await a.apply(target(first.body, 'bravura', { colour1: 3, colour2: 3 }), snapshot([1008]));
      await b.apply(target(second.body, 'bravura', { colour1: 3, colour2: 3 }), snapshot([1008]));

      a.repaint({ colour1: 7, colour2: 7 });

      const colourOf = (body: Group): number =>
        (
          (body.getObjectByName('vehicleTuning:1008')!.children[0] as Mesh).material as MeshStandardMaterial
        ).color.getHex();
      expect(colourOf(first.body)).toBe(0xc86432);
      expect(colourOf(second.body)).toBe(0x0a141e);
    });
  });

  describe('positive cases', () => {
    it('places an upgrade at its ug frame position and rotation, drops the component frame offset, keeps scale 1', async () => {
      const { body } = carBody();
      const frame = new Matrix4().compose(
        new Vector3(0, -2.27, 0.36),
        new Group().quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2),
        new Vector3(2, 2, 2),
      );
      const { visual } = setup(pointsOf({ ug_spoiler: frame }));

      const report = await visual.apply(target(body), snapshot([1001]));

      const group = body.getObjectByName('vehicleTuning:1001')!;
      expect(report.drawn).toEqual([1001]);
      expect(group.position.toArray()).toEqual([0, -2.27, 0.36]);
      expect(group.scale.toArray()).toEqual([1, 1, 1]);
      expect(group.quaternion.z).toBeCloseTo(Math.SQRT1_2);
      expect(group.children[0].position.toArray()).toEqual([0, 0, 0]);
    });

    it('paints the marker material from the car colours and leaves unmarked materials alone', () => {
      const template = new Group();
      template.add(
        new Mesh(new BoxGeometry(), [
          new MeshStandardMaterial({ color: PRIMARY }),
          new MeshStandardMaterial({ color: 0x336699 }),
        ]),
      );

      const instance = instantiateTemplate(template, { colour1: 3, colour2: 7 }, paintRgb);

      const materials = (instance.children[0] as Mesh).material as MeshStandardMaterial[];
      expect(materials[0].color.getHex()).toBe(0x0a141e);
      expect(materials[1].color.getHex()).toBe(0x336699);
    });

    it('paints secondary from colour 2 and tertiary / quaternary from palette 0', () => {
      const template = new Group();
      template.add(
        new Mesh(new BoxGeometry(), [
          new MeshStandardMaterial({ color: 0xff00af }),
          new MeshStandardMaterial({ color: 0x00ffff }),
          new MeshStandardMaterial({ color: 0xffff00 }),
        ]),
      );

      const instance = instantiateTemplate(template, { colour1: 3, colour2: 7 }, paintRgb);

      const materials = (instance.children[0] as Mesh).material as MeshStandardMaterial[];
      expect(materials.map((material) => material.color.getHex())).toEqual([0xc86432, 0x000000, 0x000000]);
    });

    it('replaces the exhaust: hides the stock mesh and takes its transform', async () => {
      const { body, exhaust } = carBody();
      const { visual } = setup(null);

      const report = await visual.apply(target(body), snapshot([1020]));

      const group = body.getObjectByName('vehicleTuning:1020')!;
      expect(report.drawn).toEqual([1020]);
      expect(exhaust.visible).toBe(false);
      expect(group.position.toArray()).toEqual([0, -1.5, -0.4]);
      expect(group.parent).toBe(body);
    });

    it('replaces a damageable bumper inside its pivot and hides both stock meshes', async () => {
      const { body, bumperOk, pivot } = carBody();
      const { visual } = setup(null);

      await visual.apply(target(body), snapshot([1117]));

      const group = body.getObjectByName('vehicleTuning:1117')!;
      expect(group.parent).toBe(pivot);
      expect(group.position.toArray()).toEqual([0, 0, 0]);
      expect(bumperOk.visible).toBe(false);
    });

    it('draws a misc node component at the misc frame (an empty frame with no stock atomic)', async () => {
      const { body } = carBody();
      const { visual } = setup(pointsOf({ misc_c: new Matrix4().makeTranslation(0, 0.5, -0.4) }));

      const report = await visual.apply(target(body, 'remingtn'), snapshot([1100]));

      expect(report.drawn).toEqual([1100]);
      expect(body.getObjectByName('vehicleTuning:1100')!.position.toArray()).toEqual([0, 0.5, -0.4]);
    });

    it('a second apply rebuilds the layer and restores the stock nodes it no longer replaces', async () => {
      const { body, exhaust } = carBody();
      const { visual } = setup(pointsOf({ ug_nitro: new Matrix4() }));
      await visual.apply(target(body), snapshot([1020, 1008]));

      const report = await visual.apply(target(body), snapshot([1008]));

      expect(report.drawn).toEqual([1008]);
      expect(exhaust.visible).toBe(true);
      expect(body.getObjectByName('vehicleTuning:1020')).toBeUndefined();
      expect(body.children.filter((child) => child.name.startsWith('vehicleTuning'))).toHaveLength(1);
    });

    it('clear removes the layer and restores stock nodes and paintjob textures', async () => {
      const { body, chassis, exhaust } = carBody();
      const stock = (chassis.material as MeshStandardMaterial).map;
      const paintjob = new Texture();
      const visual = new TuningVisual({
        loadAttachPoints: async () => null,
        loadPaintjobTexture: async () => paintjob,
        paintRgb,
        templates: new TuningTemplateCache(async () => templateOf()),
      });
      await visual.apply(target(body, 'sultan'), snapshot([1020], 1));
      expect((chassis.material as MeshStandardMaterial).map).toBe(paintjob);

      visual.clear();

      expect((chassis.material as MeshStandardMaterial).map).toBe(stock);
      expect(exhaust.visible).toBe(true);
      expect(body.getObjectByName('vehicleTuning:1020')).toBeUndefined();
    });

    it('swaps the paintjob only on remap materials of the body, never on component materials', async () => {
      const { body, bumperOk } = carBody();
      const paintjob = new Texture();
      const loadPaintjobTexture = vi.fn(async () => paintjob);
      const visual = new TuningVisual({
        loadAttachPoints: async () => null,
        loadPaintjobTexture,
        paintRgb,
        templates: new TuningTemplateCache(async () => templateOf()),
      });

      await visual.apply(target(body, 'sultan'), snapshot([], 2));

      expect(loadPaintjobTexture).toHaveBeenCalledWith('sultan', 2);
      expect((bumperOk.material as MeshStandardMaterial).map).toBeNull();
    });

    it('withoutLayer detaches the drawn layer for the callback and puts it back', async () => {
      const { body } = carBody();
      const { visual } = setup(pointsOf({ ug_nitro: new Matrix4() }));
      await visual.apply(target(body), snapshot([1008]));
      const during: boolean[] = [];

      await visual.withoutLayer(async () => {
        during.push(body.getObjectByName('vehicleTuning:1008') !== undefined);
      });

      expect(during).toEqual([false]);
      expect(body.getObjectByName('vehicleTuning:1008')).toBeDefined();
    });

    it('draws a wheel on all four rigs, hides the stock wheels and puts the layer back when cleared', async () => {
      const { body } = carBody();
      const rig = addWheelRig(body);
      const { visual } = setup(pointsOf({}));

      const report = await visual.apply(target(body), snapshot([1073]));

      expect(report).toMatchObject({ drawn: [1073], skipped: [], status: 'applied' });
      for (const [name, spinner] of Object.entries(rig.spinners)) {
        const group = spinner.children.find((child) => child.name === 'vehicleTuning:1073');
        expect(group?.userData.wheelNode).toBe(name);
        expect(rig.meshes[name].visible).toBe(false);
      }

      visual.clear();

      expect(Object.values(rig.meshes).every((mesh) => mesh.visible)).toBe(true);
      expect(Object.values(rig.spinners).every((spinner) => spinner.children.length === 1)).toBe(true);
    });

    it('replaces the wheel set instead of accumulating when another wheel arrives', async () => {
      const { body } = carBody();
      const rig = addWheelRig(body);
      const { visual } = setup(pointsOf({}));
      await visual.apply(target(body), snapshot([1073]));

      const report = await visual.apply(target(body), snapshot([1082]));

      expect(report.drawn).toEqual([1082]);
      for (const spinner of Object.values(rig.spinners)) {
        expect(spinner.children.map((child) => child.name).filter((name) => name.startsWith('vehicleTuning'))).toEqual([
          'vehicleTuning:1082',
        ]);
      }
    });

    it('draws a wheel together with an upgrade frame component', async () => {
      const { body } = carBody();
      addWheelRig(body);
      const { visual } = setup(pointsOf({ ug_nitro: new Matrix4() }));

      const report = await visual.apply(target(body), snapshot([1008, 1073]));

      expect(report.drawn).toEqual([1008, 1073]);
      expect(body.getObjectByName('vehicleTuning:1008')).toBeDefined();
    });

    it('detaches the wheel groups from their spinners for withoutLayer and puts them back', async () => {
      const { body } = carBody();
      const rig = addWheelRig(body);
      const { visual } = setup(pointsOf({}));
      await visual.apply(target(body), snapshot([1073]));
      const during: number[] = [];

      await visual.withoutLayer(async () => {
        during.push(Object.values(rig.spinners).reduce((sum, spinner) => sum + spinner.children.length, 0));
      });

      expect(during).toEqual([4]); // only the stock meshes
      expect(Object.values(rig.spinners).every((spinner) => spinner.children.length === 2)).toBe(true);
    });

    it('gives every wheel its own geometry and materials (two cars, and the template, share nothing)', async () => {
      const first = carBody();
      const second = carBody();
      addWheelRig(first.body);
      addWheelRig(second.body);
      const template = templateOf();
      const templates = new TuningTemplateCache(async () => template);
      const a = new TuningVisual({ loadAttachPoints: async () => null, paintRgb, templates });
      const b = new TuningVisual({ loadAttachPoints: async () => null, paintRgb, templates });

      await a.apply(target(first.body), snapshot([1073]));
      await b.apply(target(second.body), snapshot([1073]));

      const meshes: Mesh[] = [];
      for (const body of [first.body, second.body]) {
        body.traverse((node) => {
          if (node.name === 'vehicleTuning:1073') meshes.push(node.children[0] as Mesh);
        });
      }
      expect(meshes).toHaveLength(8);
      expect(new Set(meshes.map((mesh) => mesh.geometry)).size).toBe(8);
      expect(new Set(meshes.map((mesh) => mesh.material)).size).toBe(8);
      expect(meshes.some((mesh) => mesh.geometry === (template.children[0] as Mesh).geometry)).toBe(false);
    });

    it('reuses one template load for the same component on two cars', async () => {
      const first = carBody();
      const second = carBody();
      const { load, visual } = setup(pointsOf({ ug_nitro: new Matrix4() }));
      const other = new TuningVisual({
        loadAttachPoints: async () => pointsOf({ ug_nitro: new Matrix4() }),
        paintRgb,
        templates: new TuningTemplateCache(load),
      });

      await visual.apply(target(first.body), snapshot([1008]));
      await visual.apply(target(second.body), snapshot([1008]));
      await other.apply(target(second.body), snapshot([1008]));

      expect(load).toHaveBeenCalledTimes(2); // one per cache, not one per car
    });
  });
});
