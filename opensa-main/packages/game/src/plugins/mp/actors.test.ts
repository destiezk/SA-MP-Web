import type { ActorEvent } from '@samp-web/client/samp-session.js';
import type { AnimationData, ShowActorForPlayer } from '@samp-web/netcode/index.js';

import { Group, type Object3D, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import type { LoadedPed } from './remote-ped-rig';

import { ActorSystem } from './actors';

interface ActorHarness {
  entityRoot: Group;
  loadedSkins: (null | number)[];
  peds: Group[];
  releasedPeds: Group[];
  /** Release the deferred ped loads, in request order. */
  resolvePeds: () => void;
  system: ActorSystem;
}

interface HarnessOptions {
  /** Hold every ped load until `resolvePeds()`. */
  deferPeds?: boolean;
  /** Skins whose ped load rejects. */
  failSkins?: ReadonlySet<number>;
  ownedPeds?: boolean;
}

function animationOf(): AnimationData {
  return {
    delta: 4.1,
    freeze: false,
    lib: 'DANCING',
    lockX: false,
    lockY: false,
    loop: true,
    name: 'DAN_Down_A',
    time: 0,
  };
}

/** Drain the microtask queue far enough for a rejected load's `.then().catch()` chain to settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
  }
}

function harness(options: HarnessOptions = {}): ActorHarness {
  const entityRoot = new Group();
  const pendingPeds: (() => void)[] = [];
  const harness_: ActorHarness = {
    entityRoot,
    loadedSkins: [],
    peds: [],
    releasedPeds: [],
    resolvePeds: (): void => {
      for (const resolve of pendingPeds.splice(0)) {
        resolve();
      }
    },
    system: new ActorSystem({
      entityRoot,
      loadPed: (skin): Promise<LoadedPed> => {
        harness_.loadedSkins.push(skin);
        if (skin !== null && options.failSkins?.has(skin) === true) {
          return Promise.reject(new Error(`no ped for skin ${skin}`));
        }
        const ped = new Group();
        ped.name = `ped:${skin}`;
        harness_.peds.push(ped);
        const loaded: LoadedPed = {
          object: ped,
          ...(options.ownedPeds
            ? {
                release: (): void => {
                  harness_.releasedPeds.push(ped);
                },
              }
            : {}),
          rig: null,
        };
        if (options.deferPeds === true) {
          return new Promise((resolve) => {
            pendingPeds.push(() => resolve(loaded));
          });
        }

        return Promise.resolve(loaded);
      },
    }),
  };

  return harness_;
}

/** An RPC 171 ShowActorForPlayer event at (1, 2, 3), skin 287. */
function showOf(actorId: number, overrides: Partial<ShowActorForPlayer> = {}): ActorEvent {
  return {
    data: {
      ActorID: actorId,
      Angle: 0,
      CustomSkin: 0,
      Health: 100,
      Invulnerable: false,
      isDL: false,
      Position: { x: 1, y: 2, z: 3 },
      SkinID: 287,
      ...overrides,
    },
    type: 'show',
  };
}

function wrapperOf(h: ActorHarness, actorId: number): Object3D | undefined {
  return h.entityRoot.getObjectByName(`Actor:${actorId}`);
}

const YAW_90 = new Quaternion(0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4));

describe('ActorSystem', () => {
  describe('negative cases', () => {
    it('events for an unknown actor are dropped', () => {
      const h = harness();
      h.system.apply({ data: { ActorID: 1, Pos: { x: 9, y: 9, z: 9 } }, type: 'position' });
      h.system.apply({ data: { ActorID: 1, Angle: 90 }, type: 'facingAngle' });
      h.system.apply({ data: { ActorID: 1, Health: 5 }, type: 'health' });
      h.system.apply({ data: { ActorID: 1, Anim: animationOf() }, type: 'animation' });
      h.system.apply({ data: { ActorID: 1 }, type: 'clearAnimations' });
      h.system.apply({ data: { ActorID: 1 }, type: 'hide' });

      expect(h.system.actorsOf().size).toBe(0);
      expect(h.entityRoot.children).toHaveLength(1); // only the mounted root
      expect(h.loadedSkins).toEqual([]);
    });

    it('releases exclusive resources from a hidden actor that finishes loading late', async () => {
      const h = harness({ deferPeds: true, ownedPeds: true });
      h.system.apply(showOf(1));
      h.system.dispose();
      expect(h.releasedPeds).toEqual([]);
      h.resolvePeds();
      await flush();
      expect(h.releasedPeds).toEqual([h.peds[0]]);
    });

    it('a hide that lands while the ped loads discards the model', async () => {
      const h = harness({ deferPeds: true });
      h.system.apply(showOf(1));
      h.system.apply({ data: { ActorID: 1 }, type: 'hide' });
      h.resolvePeds();
      await flush();

      expect(h.peds[0].parent).toBeNull();
      expect(h.system.actorsOf().size).toBe(0);
      expect(wrapperOf(h, 1)).toBeUndefined();
    });

    it('a re-show while the first ped loads keeps only the newest actor', async () => {
      const h = harness({ deferPeds: true });
      h.system.apply(showOf(1, { SkinID: 287 }));
      h.system.apply(showOf(1, { SkinID: 50 }));
      h.resolvePeds();
      await flush();

      expect(h.loadedSkins).toEqual([287, 50]);
      expect(h.peds[0].parent).toBeNull(); // the stale 287 ped was discarded
      expect(h.peds[1].parent).toBe(wrapperOf(h, 1));
      expect(h.system.actorsOf().get(1)!.skin).toBe(50);
    });

    it('a failed ped load drops the actor', async () => {
      const h = harness({ failSkins: new Set([999]) });
      h.system.apply(showOf(1, { SkinID: 999 }));
      expect(h.system.actorsOf().size).toBe(1);
      await flush();

      expect(h.system.actorsOf().size).toBe(0);
      expect(wrapperOf(h, 1)).toBeUndefined();
    });
  });

  describe('positive cases', () => {
    it('releases replaced, hidden and disconnected exclusive actor models exactly once', async () => {
      const h = harness({ ownedPeds: true });
      h.system.apply(showOf(1));
      await flush();
      h.system.apply(showOf(1, { SkinID: 0 }));
      await flush();
      expect(h.releasedPeds).toEqual([h.peds[0]]);
      h.system.apply({ data: { ActorID: 1 }, type: 'hide' });
      expect(h.releasedPeds).toEqual([h.peds[0], h.peds[1]]);
      h.system.apply(showOf(2));
      await flush();
      h.system.dispose();
      h.system.dispose();
      expect(h.releasedPeds).toEqual(h.peds);
    });

    it('show spawns the wrapper at the wire pose (Angle in DEGREES) and attaches the loaded ped', async () => {
      const h = harness();
      h.system.apply(showOf(1, { Angle: 90, Health: 80, Invulnerable: true }));
      await Promise.resolve();

      const wrapper = wrapperOf(h, 1)!;
      expect(wrapper.position).toMatchObject({ x: 1, y: 2, z: 3 });
      expect(Math.abs(wrapper.quaternion.dot(YAW_90))).toBeCloseTo(1, 5);
      expect(h.loadedSkins).toEqual([287]);
      expect(h.peds[0].parent).toBe(wrapper);
      expect(h.system.actorsOf().get(1)).toMatchObject({
        angle: 90,
        animation: null,
        health: 80,
        invulnerable: true,
        position: { x: 1, y: 2, z: 3 },
        skin: 287,
      });
    });

    it('position / facingAngle move the actor and update the record', () => {
      const h = harness();
      h.system.apply(showOf(1));
      h.system.apply({ data: { ActorID: 1, Pos: { x: 10, y: 20, z: 30 } }, type: 'position' });
      h.system.apply({ data: { ActorID: 1, Angle: 180 }, type: 'facingAngle' });

      const wrapper = wrapperOf(h, 1)!;
      expect(wrapper.position).toMatchObject({ x: 10, y: 20, z: 30 });
      expect(Math.abs(wrapper.quaternion.z)).toBeCloseTo(1, 5); // a half turn about +Z
      expect(h.system.actorsOf().get(1)).toMatchObject({ angle: 180, position: { x: 10, y: 20, z: 30 } });
    });

    it('health / animation / clearAnimations are tracked (no rig yet)', () => {
      const h = harness();
      h.system.apply(showOf(1));
      h.system.apply({ data: { ActorID: 1, Health: 35 }, type: 'health' });
      h.system.apply({ data: { ActorID: 1, Anim: animationOf() }, type: 'animation' });
      expect(h.system.actorsOf().get(1)).toMatchObject({ animation: animationOf(), health: 35 });

      h.system.apply({ data: { ActorID: 1 }, type: 'clearAnimations' });
      expect(h.system.actorsOf().get(1)!.animation).toBeNull();
    });

    it('a re-sent id replaces the actor wholesale', async () => {
      const h = harness();
      h.system.apply(showOf(1));
      await Promise.resolve();
      const first = wrapperOf(h, 1)!;
      h.system.apply(showOf(1, { Position: { x: 5, y: 5, z: 5 }, SkinID: 50 }));
      await Promise.resolve();

      const second = wrapperOf(h, 1)!;
      expect(second).not.toBe(first);
      expect(first.parent).toBeNull();
      expect(second.position).toMatchObject({ x: 5, y: 5, z: 5 });
      expect(h.loadedSkins).toEqual([287, 50]);
      expect(h.entityRoot.getObjectByName('ServerActors')!.children).toHaveLength(1);
    });

    it('clear removes every actor but keeps the root mounted; dispose unmounts it', () => {
      const h = harness();
      h.system.apply(showOf(1));
      h.system.apply(showOf(2));
      expect(h.system.actorsOf().size).toBe(2);

      h.system.clear();
      expect(h.system.actorsOf().size).toBe(0);
      expect(h.entityRoot.getObjectByName('ServerActors')).toBeDefined();

      h.system.apply(showOf(3));
      h.system.dispose();
      expect(h.system.actorsOf().size).toBe(0);
      expect(h.entityRoot.children).toHaveLength(0);
    });
  });
});
