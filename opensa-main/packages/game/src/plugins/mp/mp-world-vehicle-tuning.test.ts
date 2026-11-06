/* eslint-disable @typescript-eslint/require-await -- fake async loaders; `ug_*` are the car DFF frame names */
import type { RemoteVehicle, VehicleEvent } from '@samp-web/client/samp-session.js';

import { BoxGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { MpSessionSource } from './mp-world';

import { TuningTemplateCache } from '../../vehicle/tuning-template-cache';
import { addWheelRig, type TestWheelRig } from '../../vehicle/tuning-test-rig';
import { MpWorld } from './mp-world';
import { VehicleTuningController } from './vehicle-tuning-controller';

const SULTAN = 560;
const RGB: Record<number, readonly [number, number, number]> = {
  0: [0, 0, 0],
  3: [3, 3, 3],
  12: [12, 12, 12],
  84: [84, 84, 84],
};

class PoolSession implements MpSessionSource {
  readonly pool = new Map<number, RemoteVehicle>();

  localSeatingOf(): null {
    return null;
  }
  onRemoteUpdate(): () => void {
    return () => undefined;
  }
  setLocalState(): void {
    // not under test
  }
  setVehicleState(): void {
    // not under test
  }
  vehiclesOf(): ReadonlyMap<number, RemoteVehicle> {
    return this.pool;
  }
}

function row(vehicleId: number, patch: Partial<RemoteVehicle> = {}, generation = 1): RemoteVehicle {
  return {
    Angle: 0,
    BodyColour1: 0xffffffff,
    BodyColour2: 0xffffffff,
    Colour1: 12,
    Colour2: 84,
    DoorDamage: 0,
    Health: 1000,
    Interior: 0,
    LightDamage: 0,
    ModelID: SULTAN,
    Mods: new Array<number>(14).fill(0),
    Paintjob: 0,
    PanelDamage: 0,
    Position: { x: 0, y: 0, z: 13 },
    Siren: 0,
    StreamGeneration: generation,
    TyreDamage: 0,
    VehicleID: vehicleId,
    ...patch,
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

const componentEvent = (vehicleId: number, component: number): VehicleEvent => ({
  data: { Component: component, VehicleID: vehicleId },
  type: 'component',
});

type Setup = ReturnType<typeof setup>;

function setup(options: { modelNameOf?: (id: number) => null | string } = {}) {
  const session = new PoolSession();
  const bodies: Group[] = [];
  const rigs: TestWheelRig[] = [];
  const gates: { release: () => void }[] = [];
  const control = { failIds: new Set<number>(), hold: false };
  const loadComponent = vi.fn(async (id: number): Promise<Object3D> => {
    if (control.failIds.has(id)) throw new Error('missing model');
    if (control.hold) await new Promise<void>((resolve) => gates.push({ release: resolve }));

    return templateOf();
  });
  const loadPaintjobTexture = vi.fn(async () => new Texture());
  const points = new Map([
    ['ug_nitro', new Matrix4().toArray()],
    ['ug_roof', new Matrix4().toArray()],
    ['ug_wing_left', new Matrix4().toArray()],
    ['ug_wing_right', new Matrix4().toArray()],
  ]);
  const tuning = new VehicleTuningController({
    loadAttachPoints: async () => points,
    loadPaintjobTexture,
    modelNameOf: options.modelNameOf ?? ((id) => (id === SULTAN ? 'sultan' : null)),
    paintRgb: (index) => RGB[index] ?? [255, 255, 255],
    templates: new TuningTemplateCache(loadComponent),
  });
  const world = new MpWorld({
    connection: session,
    createNametag: () => null,
    entityRoot: new Group(),
    loadPed: () => Promise.reject(new Error('no peds in this suite')),
    loadVehicle: () => {
      const object = new Group();
      const exhaust = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
      exhaust.name = 'exhaust_ok';
      object.add(exhaust);
      rigs.push(addWheelRig(object));
      bodies.push(object);

      return Promise.resolve({
        despawn: (): void => {
          object.removeFromParent();
        },
        hold: (): void => undefined,
        object,
        seatLocal: [-0.4, 0, 0],
        setCollisionEnabled: (): void => undefined,
      });
    },
    localState: () => null,
    localVehicle: () => null,
    playerInfoOf: () => null,
    seatLocalPlayer: () => undefined,
    tuning,
  });

  return { bodies, control, gates, loadComponent, loadPaintjobTexture, rigs, session, tuning, world };
}

function templateOf(): Object3D {
  const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0x3cff00 }));

  return new Group().add(mesh);
}

const layerIds = (body: Object3D): string[] =>
  body.children
    .map((child) => child.name)
    .filter((name) => name.startsWith('vehicleTuning:'))
    .sort();

async function streamed(h: Setup, patch: Partial<RemoteVehicle> = {}): Promise<Group> {
  h.session.pool.set(5, row(5, patch));
  h.world.tick(1000);
  await flush();
  h.world.tick(1100);
  await flush();

  return h.bodies[h.bodies.length - 1];
}

describe('MpWorld vehicle tuning (RPC 96 components / paintjobs)', () => {
  describe('negative cases', () => {
    it('ignores a component event for a vehicle that was never streamed in', async () => {
      const h = setup();
      const body = await streamed(h);

      h.world.applyVehicleEvent(componentEvent(99, 1008), 1200);
      h.world.tick(1300);
      await flush();

      expect(layerIds(body)).toEqual([]);
      expect(h.loadComponent).not.toHaveBeenCalled();
    });

    it('does not draw a component the model cannot carry (an elegy exhaust on a sultan) or an unknown id', async () => {
      const h = setup();
      const body = await streamed(h);

      h.world.applyVehicleEvent(componentEvent(5, 1034), 1200);
      h.world.applyVehicleEvent(componentEvent(5, 999), 1200);
      h.world.tick(1300);
      await flush();

      expect(layerIds(body)).toEqual([]);
      expect(h.loadComponent).not.toHaveBeenCalled();
    });

    it('draws nothing for a model the world renders with a fallback body', async () => {
      const h = setup({ modelNameOf: () => null });
      const mods = new Array<number>(14).fill(0);
      mods[4] = 1008;

      const body = await streamed(h, { Mods: mods });

      expect(layerIds(body)).toEqual([]);
      expect(h.loadComponent).not.toHaveBeenCalled();
      expect(h.tuning.snapshotOf(5)).toBeNull();
    });

    it('keeps the car and the other components when one component model cannot load', async () => {
      const h = setup();
      h.control.failIds.add(1008);
      const body = await streamed(h, { ModsAdded: [1008, 1032] });

      expect(layerIds(body)).toEqual(['vehicleTuning:1032']);
      expect(h.world.vehicleEntityOf(5)?.hasBody()).toBe(true);
    });

    it('draws nothing for stereo or hydraulics and leaves the stock wheels alone', async () => {
      const h = setup();
      const body = await streamed(h);

      h.world.applyVehicleEvent(componentEvent(5, 1086), 1200);
      h.world.applyVehicleEvent(componentEvent(5, 1087), 1200);
      h.world.tick(1300);
      await flush();

      expect(layerIds(body)).toEqual([]);
      expect(h.loadComponent).not.toHaveBeenCalled();
      expect(Object.values(h.rigs[0].meshes).every((mesh) => mesh.visible)).toBe(true);
    });

    it('does not draw a wheel outside the model wheel set (wheel_or1 on a sultan)', async () => {
      const h = setup();
      await streamed(h);

      h.world.applyVehicleEvent(componentEvent(5, 1025), 1200);
      h.world.tick(1300);
      await flush();

      expect(h.loadComponent).not.toHaveBeenCalled();
      expect(Object.values(h.rigs[0].meshes).every((mesh) => mesh.visible)).toBe(true);
    });

    it('discards a layer that finishes loading after the vehicle streamed out', async () => {
      const h = setup();
      h.control.hold = true;
      h.session.pool.set(5, row(5, { ModsAdded: [1008] }));
      h.world.tick(1000);
      await flush();
      h.world.tick(1100);
      await flush();
      const body = h.bodies[0];

      h.session.pool.delete(5);
      h.world.tick(1200);
      for (const gate of h.gates) gate.release();
      await flush();

      expect(layerIds(body)).toEqual([]);
      expect(h.tuning.snapshotOf(5)).toBeNull();
    });

    it('a lagging unchanged pool row does not revert a component added by a newer event', async () => {
      const h = setup();
      const body = await streamed(h);

      h.world.applyVehicleEvent(componentEvent(5, 1008), 1200);
      h.world.tick(1300); // the pool row still has no ModsAdded
      await flush();
      h.world.tick(1400);
      await flush();

      expect(layerIds(body)).toEqual(['vehicleTuning:1008']);
    });

    it('a failed paintjob texture leaves the car stock and still draws the components', async () => {
      const h = setup();
      h.loadPaintjobTexture.mockRejectedValue(new Error('remap txd not packed'));
      const body = await streamed(h, { ModsAdded: [1008], Paintjob: 1 });

      expect(layerIds(body)).toEqual(['vehicleTuning:1008']);
    });
  });

  describe('positive cases', () => {
    it('draws the stream-in mods and live adds on the first body', async () => {
      const h = setup();
      const mods = new Array<number>(14).fill(0);
      mods[5] = 1008;

      const body = await streamed(h, { Mods: mods, ModsAdded: [1032] });

      expect(layerIds(body)).toEqual(['vehicleTuning:1008', 'vehicleTuning:1032']);
    });

    it('draws a live add, replaces a roof, then removes it again', async () => {
      const h = setup();
      const body = await streamed(h);

      h.world.applyVehicleEvent(componentEvent(5, 1032), 1200);
      h.world.tick(1300);
      await flush();
      expect(layerIds(body)).toEqual(['vehicleTuning:1032']);

      h.world.applyVehicleEvent(componentEvent(5, 1033), 1400);
      h.world.tick(1500);
      await flush();
      expect(layerIds(body)).toEqual(['vehicleTuning:1033']);

      h.world.applyVehicleEvent({ data: { Component: 1033, VehicleID: 5 }, type: 'removeComponent' }, 1600);
      h.world.tick(1700);
      await flush();
      expect(layerIds(body)).toEqual([]);
    });

    it('replaces the stock exhaust node and restores it when the component goes', async () => {
      const h = setup();
      const body = await streamed(h);
      const exhaust = body.getObjectByName('exhaust_ok')!;

      h.world.applyVehicleEvent(componentEvent(5, 1028), 1200);
      h.world.tick(1300);
      await flush();
      expect(exhaust.visible).toBe(false);

      h.world.applyVehicleEvent({ data: { Component: 1028, VehicleID: 5 }, type: 'removeComponent' }, 1400);
      h.world.tick(1500);
      await flush();
      expect(exhaust.visible).toBe(true);
    });

    it('draws a stream-in wheel on the four rigs, then restores the stock wheels when it is removed', async () => {
      const h = setup();
      const mods = new Array<number>(14).fill(0);
      mods[7] = 1073;
      await streamed(h, { Mods: mods });
      const { meshes, spinners } = h.rigs[0];

      for (const [name, spinner] of Object.entries(spinners)) {
        expect(spinner.children.some((child) => child.name === 'vehicleTuning:1073')).toBe(true);
        expect(meshes[name].visible).toBe(false);
      }

      h.world.applyVehicleEvent({ data: { Component: 1073, VehicleID: 5 }, type: 'removeComponent' }, 1200);
      h.world.tick(1300);
      await flush();

      for (const [name, spinner] of Object.entries(spinners)) {
        expect(spinner.children.some((child) => child.name === 'vehicleTuning:1073')).toBe(false);
        expect(meshes[name].visible).toBe(true);
      }
    });

    it('swaps one wheel for another on a live add (one wheel set at a time)', async () => {
      const h = setup();
      await streamed(h);

      h.world.applyVehicleEvent(componentEvent(5, 1073), 1200);
      h.world.tick(1300);
      await flush();
      h.world.applyVehicleEvent(componentEvent(5, 1082), 1400);
      h.world.tick(1500);
      await flush();

      const names = Object.values(h.rigs[0].spinners).flatMap((spinner) =>
        spinner.children.map((child) => child.name).filter((name) => name.startsWith('vehicleTuning')),
      );
      expect(names).toEqual(new Array<string>(4).fill('vehicleTuning:1082'));
    });

    it('a pool row that changes (events missed) reseeds the layer', async () => {
      const h = setup();
      const body = await streamed(h);

      h.session.pool.set(5, row(5, { ModsAdded: [1008] }));
      h.world.tick(1200);
      await flush();

      expect(layerIds(body)).toEqual(['vehicleTuning:1008']);
    });

    it('keeps the mods across a stream-out and re-stream (the new body is drawn from the new row)', async () => {
      const h = setup();
      await streamed(h, { ModsAdded: [1008] });
      h.session.pool.delete(5);
      h.world.tick(1200);
      await flush();

      const mods = new Array<number>(14).fill(0);
      mods[5] = 1008;
      h.session.pool.set(5, row(5, { Mods: mods }, 2));
      h.world.tick(1300);
      await flush();
      h.world.tick(1400);
      await flush();

      expect(h.bodies).toHaveLength(2);
      expect(layerIds(h.bodies[1])).toEqual(['vehicleTuning:1008']);
    });

    it('redraws the components, repainted, on the body a colour change builds', async () => {
      const h = setup();
      const first = await streamed(h, { ModsAdded: [1008] });

      h.world.applyVehicleEvent({ data: { Colour1: 3, Colour2: 3, VehicleID: 5 }, type: 'colour' }, 1200);
      h.world.tick(1300);
      await flush();
      h.world.tick(1400);
      await flush();

      const second = h.bodies[1];
      const colourOf = (body: Group): number =>
        (
          (body.getObjectByName('vehicleTuning:1008')!.children[0] as Mesh).material as MeshStandardMaterial
        ).color.getHex();
      expect(h.bodies).toHaveLength(2);
      expect(colourOf(second)).toBe(0x030303);
      expect(first.getObjectByName('vehicleTuning:1008')).toBeUndefined(); // released with the replaced body
    });

    it('two cars do not share component materials', async () => {
      const h = setup();
      h.session.pool.set(5, row(5, { ModsAdded: [1008] }));
      h.session.pool.set(6, row(6, { ModsAdded: [1008] }));
      h.world.tick(1000);
      await flush();
      h.world.tick(1100);
      await flush();

      const meshOf = (body: Group): Mesh => body.getObjectByName('vehicleTuning:1008')!.children[0] as Mesh;
      expect(h.bodies).toHaveLength(2);
      expect(meshOf(h.bodies[0]).material).not.toBe(meshOf(h.bodies[1]).material);
      expect(meshOf(h.bodies[0]).geometry).not.toBe(meshOf(h.bodies[1]).geometry);
    });

    it('asks for the paintjob texture by model and index from the pool row and from the event', async () => {
      const h = setup();
      await streamed(h, { Paintjob: 2 });
      expect(h.loadPaintjobTexture).toHaveBeenLastCalledWith('sultan', 1);

      h.world.applyVehicleEvent({ data: { Paintjob: 3, VehicleID: 5 }, type: 'paintjob' }, 1200);
      h.world.tick(1300);
      await flush();

      expect(h.loadPaintjobTexture).toHaveBeenLastCalledWith('sultan', 2);
    });
  });
});
