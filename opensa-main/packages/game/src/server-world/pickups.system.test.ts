import type { Mesh, Object3D } from 'three';

import {
  BoxGeometry,
  Color,
  Group,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  Mesh as ThreeMesh,
} from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { ServerPickup } from './types';

import { createObjectModelLoader, type ObjectModelCodecs, type ObjectModelSources } from './object-model-loader';
import { PICKUP_BOB_AMPLITUDE, PICKUP_BOB_PERIOD_S, PICKUP_SPIN_RAD_PER_S } from './pickup-entity';
import { PickupsSystem, pickupTintOf } from './pickups.system';

/** A pickup world on a manual clock rooted at a fresh group. */
function harness(loadModel?: ((modelId: number) => Promise<Object3D>) | null): {
  advance: (ms: number) => void;
  entityRoot: Group;
  system: PickupsSystem;
} {
  const entityRoot = new Group();
  let nowMs = 0;
  const system = new PickupsSystem({ entityRoot, loadModel, now: (): number => nowMs });

  return {
    advance(ms: number): void {
      nowMs += ms;
    },
    entityRoot,
    system,
  };
}

function pickup(overrides: Partial<ServerPickup> = {}): ServerPickup {
  return {
    Model: 1240,
    PickupID: 1,
    Position: { x: 0, y: 0, z: 0 },
    Type: 1,
    ...overrides,
  };
}

describe('unresolved-pickup stand-in (never a white diamond)', () => {
  const MODELS = [1239, 1240, 1242, 1212, 1274, 331, 346, 359, 372, 321, 12345, 19132, 0];

  it('is a LIT standard material, never an unlit basic one that tone mapping clips to white', () => {
    for (const model of MODELS) {
      const h = harness();
      h.system.spawn(pickup({ Model: model, PickupID: 7 }));
      const marker = h.entityRoot.getObjectByName('ServerPickupMarker') as ThreeMesh;
      expect(marker.material).not.toBeInstanceOf(MeshBasicMaterial);
      expect(marker.material).toBeInstanceOf(MeshStandardMaterial);
      expect((marker.material as MeshStandardMaterial).emissive.getHex()).toBe(0);
    }
  });

  it('is not the old octahedron diamond', () => {
    const h = harness();
    h.system.spawn(pickup({ Model: 1239, PickupID: 7 }));
    const marker = h.entityRoot.getObjectByName('ServerPickupMarker') as ThreeMesh;
    expect(marker.geometry).not.toBeInstanceOf(OctahedronGeometry);
    expect(marker.geometry).toBeInstanceOf(BoxGeometry);
  });

  it('has a muted tint for every model class: no channel near 255 and a clearly sub-white luminance', () => {
    for (const model of MODELS) {
      const tint = pickupTintOf(pickup({ Model: model }));
      const colour = new Color(tint);
      expect(Math.max(tint >> 16, (tint >> 8) & 0xff, tint & 0xff)).toBeLessThan(0xb0);
      // Rec.709 luma of the sRGB-decoded tint stays under 0.45 (white = 1, the old 0xcfcfcf = 0.62)
      expect(0.2126 * colour.r + 0.7152 * colour.g + 0.0722 * colour.b).toBeLessThan(0.45);
    }
  });
});

describe('pickupTintOf', () => {
  describe('negative cases', () => {
    it('falls back to a neutral tint for unknown models', () => {
      expect(pickupTintOf(pickup({ Model: 12345 }))).toBe(0x8a8578);
      expect(pickupTintOf(pickup({ Model: 12345, Type: 12 }))).toBe(0x8a8578); // Type tunes respawn, not looks
    });
  });

  describe('positive cases', () => {
    it('tints health red, armour blue, money green', () => {
      expect(pickupTintOf(pickup({ Model: 1240 }))).toBe(0x9c3a32);
      expect(pickupTintOf(pickup({ Model: 1242 }))).toBe(0x2f5f9e);
      expect(pickupTintOf(pickup({ Model: 1212 }))).toBe(0x2f8a45);
      expect(pickupTintOf(pickup({ Model: 1274 }))).toBe(0x2f8a45);
    });

    it('tints the weapon model range a neutral steel', () => {
      expect(pickupTintOf(pickup({ Model: 331 }))).toBe(0x6f7680);
      expect(pickupTintOf(pickup({ Model: 346 }))).toBe(0x6f7680);
      expect(pickupTintOf(pickup({ Model: 372 }))).toBe(0x6f7680);
      expect(pickupTintOf(pickup({ Model: 330 }))).not.toBe(0x6f7680);
      expect(pickupTintOf(pickup({ Model: 373 }))).not.toBe(0x6f7680);
    });
  });
});

describe('PickupsSystem', () => {
  describe('negative cases', () => {
    it('ignores despawn for unknown pickup ids', () => {
      const h = harness();

      expect(() => h.system.despawn(404)).not.toThrow();
      expect(h.system.markerPoseOf(404)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('spawns a tinted marker at the pickup position', () => {
      const h = harness();

      h.system.spawn(pickup({ Model: 1242, PickupID: 9, Position: { x: 1, y: 2, z: 3 } }));

      const wrapper = h.entityRoot.getObjectByName('ServerPickup:9')!;
      expect(wrapper).not.toBeNull();
      expect(wrapper.position.x).toBe(1);
      expect(wrapper.position.y).toBe(2);
      expect(wrapper.position.z).toBe(3);
      const marker = wrapper.getObjectByName('ServerPickupMarker') as Mesh;
      expect(marker.material).toBeInstanceOf(MeshStandardMaterial);
      expect((marker.material as MeshStandardMaterial).color.getHex()).toBe(0x2f5f9e);
    });

    it('despawn removes the marker from the root', () => {
      const h = harness();
      h.system.spawn(pickup({ PickupID: 9 }));

      h.system.despawn(9);

      expect(h.system.markerPoseOf(9)).toBeNull();
      expect(h.entityRoot.getObjectByName('ServerPickup:9')).toBeUndefined();
    });

    it('replaces the marker when an id is re-sent', () => {
      const h = harness();
      h.system.spawn(pickup({ Model: 1240, PickupID: 9 }));

      h.system.spawn(pickup({ Model: 1212, PickupID: 9, Position: { x: 8, y: 0, z: 0 } }));

      expect(h.entityRoot.children.filter((child) => child.name === 'ServerPickup:9')).toHaveLength(1);
      expect(h.entityRoot.getObjectByName('ServerPickup:9')!.position.x).toBe(8);
    });

    it('spins the marker about the GTA up axis over time', () => {
      const h = harness();
      h.system.spawn(pickup({ PickupID: 9 }));

      h.advance(1000);
      h.system.update();
      expect(h.system.markerPoseOf(9)!.spinZ).toBeCloseTo(PICKUP_SPIN_RAD_PER_S, 5);

      h.advance(1000);
      h.system.update();
      expect(h.system.markerPoseOf(9)!.spinZ).toBeCloseTo(2 * PICKUP_SPIN_RAD_PER_S, 5);
    });

    it('bobs the marker along +Z in a sine loop', () => {
      const h = harness();
      h.system.spawn(pickup({ PickupID: 9 }));
      const quarter = (PICKUP_BOB_PERIOD_S * 1000) / 4;

      h.advance(quarter); // sine peak
      h.system.update();
      expect(h.system.markerPoseOf(9)!.bobZ).toBeCloseTo(PICKUP_BOB_AMPLITUDE, 5);

      h.advance(2 * quarter); // sine trough
      h.system.update();
      expect(h.system.markerPoseOf(9)!.bobZ).toBeCloseTo(-PICKUP_BOB_AMPLITUDE, 5);

      h.advance(quarter); // full period: back to neutral
      h.system.update();
      expect(h.system.markerPoseOf(9)!.bobZ).toBeCloseTo(0, 5);
    });

    it('dispose removes every pickup', () => {
      const h = harness();
      h.system.spawn(pickup({ PickupID: 1 }));
      h.system.spawn(pickup({ PickupID: 2 }));

      h.system.dispose();

      expect(h.entityRoot.children).toHaveLength(0);
      expect(h.system.markerPoseOf(1)).toBeNull();
    });
  });
});

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
/** A model stand-in: a mesh with a shared geometry (as a loader clone shares it). */
function modelOf(name: string, geometry = new BoxGeometry()): Group {
  const group = new Group();
  group.name = name;
  group.add(new ThreeMesh(geometry));

  return group;
}

describe('PickupsSystem real pickup models', () => {
  describe('negative cases', () => {
    it('keeps the stand-in cube when no model loader is wired (no seam)', () => {
      for (const loader of [undefined, null]) {
        const h = harness(loader);
        h.system.spawn(pickup({ Model: 1239, PickupID: 3 }));

        const marker = h.entityRoot.getObjectByName('ServerPickupMarker')!;
        expect(marker.visible).toBe(true);
        expect(h.system.modelShownOf(3)).toBe(false);
      }
    });

    it('keeps a visible stand-in cube when the model is unknown or its files are absent, without retrying per pickup', async () => {
      const load = vi.fn(() => Promise.reject(new Error('object model 1239 is not defined in any packed .ide')));
      const h = harness(load);

      h.system.spawn(pickup({ Model: 1239, PickupID: 1 }));
      await flush(); // the first failure is known …
      h.system.spawn(pickup({ Model: 1239, PickupID: 2, Position: { x: 5, y: 0, z: 0 } }));
      await flush(); // … so the second pickup of that model never asks again

      expect(load).toHaveBeenCalledTimes(1); // the second pickup of a failed model skips the loader
      for (const id of [1, 2]) {
        expect(h.system.modelShownOf(id)).toBe(false);
        const wrapper = h.entityRoot.getObjectByName(`ServerPickup:${id}`)!;
        expect((wrapper.getObjectByName('ServerPickupMarker') as Mesh).visible).toBe(true);
      }
    });

    it('turns a synchronously throwing loader into the stand-in cube fallback instead of an exception', async () => {
      const h = harness(() => {
        throw new Error('boom');
      });

      expect(() => h.system.spawn(pickup({ PickupID: 4 }))).not.toThrow();
      await flush();

      expect((h.entityRoot.getObjectByName('ServerPickupMarker') as Mesh).visible).toBe(true);
    });

    it('never flashes the white stand-in while a model is still loading', () => {
      const h = harness(() => new Promise<Object3D>(() => undefined)); // never resolves

      h.system.spawn(pickup({ Model: 1239, PickupID: 5 }));

      expect((h.entityRoot.getObjectByName('ServerPickupMarker') as Mesh).visible).toBe(false);
      expect(h.system.modelShownOf(5)).toBe(false);
    });

    it('drops a model that resolves after its pickup was destroyed', async () => {
      let resolve!: (model: Object3D) => void;
      const h = harness(
        () =>
          new Promise<Object3D>((res) => {
            resolve = res;
          }),
      );
      h.system.spawn(pickup({ PickupID: 6 }));
      h.system.despawn(6);

      const late = modelOf('late');
      resolve(late);
      await flush();

      expect(h.entityRoot.children).toHaveLength(0);
      expect(late.parent).toBeNull();
      expect(h.system.modelShownOf(6)).toBeNull();
    });

    it('does not attach a superseded load to the entity that replaced it (id re-sent while loading)', async () => {
      const resolvers: ((model: Object3D) => void)[] = [];
      const h = harness(
        () =>
          new Promise<Object3D>((res) => {
            resolvers.push(res);
          }),
      );
      h.system.spawn(pickup({ Model: 1240, PickupID: 7 }));
      h.system.spawn(pickup({ Model: 1242, PickupID: 7 }));

      resolvers[0](modelOf('first'));
      await flush();
      expect(h.entityRoot.getObjectByName('first')).toBeUndefined();
      expect(h.system.modelShownOf(7)).toBe(false);

      resolvers[1](modelOf('second'));
      await flush();
      expect(h.entityRoot.getObjectByName('second')).toBeDefined();
      expect(h.system.modelShownOf(7)).toBe(true);
    });

    it('never disposes the loader-shared geometry when a pickup is destroyed', async () => {
      const shared = new BoxGeometry();
      const geometryDispose = vi.spyOn(shared, 'dispose');
      const h = harness(() => Promise.resolve(modelOf('m', shared)));
      h.system.spawn(pickup({ PickupID: 8 }));
      await flush();

      h.system.despawn(8);
      h.system.dispose();

      expect(geometryDispose).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('shows the loaded model instead of the stand-in cube, loaded by the RPC 95 model id', async () => {
      const load = vi.fn((modelId: number) => Promise.resolve(modelOf(`model:${modelId}`)));
      const h = harness(load);

      h.system.spawn(pickup({ Model: 1239, PickupID: 9, Position: { x: 1, y: 2, z: 3 } }));
      await flush();

      expect(load).toHaveBeenCalledWith(1239);
      const wrapper = h.entityRoot.getObjectByName('ServerPickup:9')!;
      expect(wrapper.getObjectByName('model:1239')).toBeDefined();
      expect(wrapper.getObjectByName('ServerPickupMarker')).toBeUndefined(); // the stand-in cube is gone
      expect(wrapper.position.toArray()).toEqual([1, 2, 3]);
      expect(h.system.modelShownOf(9)).toBe(true);
    });

    it('spins and bobs the model exactly like the stand-in cube (same pose clock)', async () => {
      const h = harness(() => Promise.resolve(modelOf('m')));
      h.system.spawn(pickup({ PickupID: 9 }));
      await flush();

      h.advance(1000);
      h.system.update();

      expect(h.system.markerPoseOf(9)!.spinZ).toBeCloseTo(PICKUP_SPIN_RAD_PER_S, 5);
      const spin = h.entityRoot.getObjectByName('ServerPickupSpin')!;
      expect(spin.getObjectByName('m')!.parent).toBe(spin);
      expect(spin.rotation.z).toBeCloseTo(PICKUP_SPIN_RAD_PER_S, 5);
    });

    it('gives every pickup of one model its own clone (spin is per instance)', async () => {
      const h = harness((id) => Promise.resolve(modelOf(`m${id}`)));
      h.system.spawn(pickup({ Model: 1240, PickupID: 1 }));
      h.system.spawn(pickup({ Model: 1240, PickupID: 2 }));
      await flush();

      const first = h.entityRoot.getObjectByName('ServerPickup:1')!.getObjectByName('m1240')!;
      const second = h.entityRoot.getObjectByName('ServerPickup:2')!.getObjectByName('m1240')!;
      expect(first).not.toBe(second);
    });

    it('resolves a pickup model through the real numeric-IDE loader (ids 1240 health / 1239 info)', async () => {
      const files: Record<string, ArrayBuffer | string> = {
        'data/maps/generic/dynamic.ide': [
          'objs',
          '1240, health, icons5, 60, 0',
          '1239, info, icons6, 60, 0',
          'end',
        ].join('\n'),
        'health.dff': new Uint8Array([1]).buffer,
        'icons5.txd': new Uint8Array([2]).buffer,
        // info.dff / icons6.txd are deliberately absent -> that pickup keeps its stand-in cube
      };
      const sources: ObjectModelSources = {
        get: (name) => (files[name] instanceof ArrayBuffer ? files[name] : null),
        getText: (name) => (typeof files[name] === 'string' ? files[name] : null),
        names: Object.keys(files),
      };
      const codecs: ObjectModelCodecs = {
        assembleModel: (dff) => modelOf(`built:${new Uint8Array(dff)[0]}`),
        parseIdeObjects: (text) =>
          text
            .split('\n')
            .map((line) => line.split(',').map((cell) => cell.trim()))
            .filter((cells) => cells.length >= 3 && Number.isFinite(Number(cells[0])))
            .map((cells) => ({ id: Number(cells[0]), modelName: cells[1], txdName: cells[2] })),
      };
      const h = harness(createObjectModelLoader(sources, codecs));

      h.system.spawn(pickup({ Model: 1240, PickupID: 1 }));
      h.system.spawn(pickup({ Model: 1239, PickupID: 2 }));
      await flush();

      expect(h.system.modelShownOf(1)).toBe(true);
      expect(h.entityRoot.getObjectByName('ServerPickup:1')!.getObjectByName('built:1')).toBeDefined();
      expect(h.system.modelShownOf(2)).toBe(false);
      expect(
        (h.entityRoot.getObjectByName('ServerPickup:2')!.getObjectByName('ServerPickupMarker') as Mesh).visible,
      ).toBe(true);
    });
  });
});
