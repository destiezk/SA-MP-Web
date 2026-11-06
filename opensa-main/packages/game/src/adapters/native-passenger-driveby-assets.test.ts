import { buildSkinnedClump, buildTextureMap, parseDff, parseIfp, parseTxd } from '@opensa/renderware';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import {
  AnimationClip,
  type Bone,
  type BufferGeometry,
  Group,
  type Material,
  Mesh,
  PerspectiveCamera,
  Texture,
  Vector3,
} from 'three';
import { afterEach, describe, expect, it } from 'vitest';

import type { Action, InputState } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { CharacterModel } from '../interfaces/world-adapter.interface';
import type { PedWeaponVisualInput } from '../plugins/mp/ped-weapon-visual';
import type { HeldWeaponModel } from '../weapons/held-weapon-presentation';
import type { WeaponShotEvent } from '../weapons/hit-events';
import type { WeaponIndex } from '../weapons/weapon-info';

import { disposeDefaultCjModel, loadDefaultCjModel } from '../adapters/gta-sa-cj-loader';
import { createGtaSaWeaponModelLoader } from '../adapters/gta-sa-weapon-model';
import { buildNativePedClip } from '../adapters/native-crouch-clips';
import { AnimationController } from '../character/animation-controller';
import { orientCharacter } from '../character/orient-character';
import { EventBus } from '../events/event-bus';
import { passengerDriveByClip, PedWeaponVisual } from '../plugins/mp/ped-weapon-visual';
import { passengerCombatContext } from '../weapons/passenger-combat';
import { loadWeaponIndex, lookupWeapon } from '../weapons/weapon-info';
import { WeaponSystem } from '../weapons/weapon-system';

const assetRoot = process.env.SA_ORIGINAL_ASSET_ROOT ?? path.resolve('static/games/original-extend-0.2.0');
const available = fs.existsSync(path.join(assetRoot, 'manifest.json'));
const cache = new Map<string, ArrayBuffer>();
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
});
async function fixture(
  rig: 'CJ' | 'wmycr',
  weapon = 'MP5',
  weaponId = 29,
): Promise<{
  clips: Map<string, AnimationClip>;
  frame(overrides?: Partial<PedWeaponVisualInput>): Promise<void>;
  index: WeaponIndex;
  input: PedWeaponVisualInput;
  owned: Set<object>;
  visual: PedWeaponVisual;
}> {
  const source = {
    get,
    getText: (name: string): string => new TextDecoder().decode(get(name)),
    names: Object.keys(
      (
        JSON.parse(fs.readFileSync(path.join(assetRoot, 'manifest.json'), 'utf8')) as {
          entries: Record<string, unknown>;
        }
      ).entries,
    ),
  };
  const model =
    rig === 'CJ'
      ? await loadDefaultCjModel(source)
      : ((): CharacterModel => {
          const value = buildSkinnedClump(parseDff(get('wmycr.dff')), buildTextureMap(parseTxd(get('wmycr.txd'))));
          assert.ok(value);

          return { bonesByName: value.bonesByName, object: value.root, skeleton: value.skeleton };
        })();
  const clips = new Map(
    [...parseIfp(get('anim/ped.ifp')), ...parseIfp(get('drivebys.ifp'))].map((animation) => [
      animation.name.toLowerCase(),
      buildNativePedClip(animation),
    ]),
  );
  const root = new Group();
  root.rotation.x = -Math.PI / 2;
  const player = orientCharacter(model.object, { offset: [0, 0, 0.04], rotation: [0, 0, 0], scale: 1 });
  root.add(player);
  const animation = new AnimationController(player, clips, model.bonesByName, model.skeleton?.bones[0]?.name);
  animation.play('car_sitp', 0);
  const loader = createGtaSaWeaponModelLoader(source),
    owned = new Set<object>();
  const visual = new PedWeaponVisual(
    player,
    root,
    async (id): Promise<HeldWeaponModel> => {
      const value = await loader(id);
      owned.add(value.object);

      return {
        dispose: (): void => {
          expect(owned.delete(value.object)).toBe(true);
          value.dispose();
        },
        object: value.object,
      };
    },
    clips,
  );
  const index = loadWeaponIndex(new TextDecoder().decode(get('data/weapon.dat')));
  const input: PedWeaponVisualInput = {
    aiming: true,
    direction: new Vector3(),
    driveByIdentity: `${rig}:1`,
    driveBySide: 'right',
    driveBySinceMs: 1000,
    lastShotMs: null,
    nowMs: 1000,
    profile: lookupWeapon(index, weapon),
    seatRole: 'passenger',
    shotSequence: 0,
    visible: true,
    weaponId,
  };
  const frame = async (overrides: Partial<PedWeaponVisualInput> = {}): Promise<void> => {
    visual.restore();
    animation.update(0);
    const before = lower(model.bonesByName);
    visual.update({ ...input, ...overrides });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(lower(model.bonesByName)).toEqual(before);
    expect(visual.snapshot().aimIK.applied).toBe(false);
  };
  cleanup.push(() => {
    visual.dispose();
    animation.dispose();
    expect(owned.size).toBe(0);
    if (rig === 'CJ') disposeDefaultCjModel(model);
    else {
      model.object.traverse((node) => {
        if (node instanceof Mesh) {
          const mesh = node as Mesh<BufferGeometry, Material | Material[]>;
          mesh.geometry.dispose();
          for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            if ('map' in material && material.map instanceof Texture) material.map.dispose();
            material.dispose();
          }
        }
      });
      model.skeleton?.dispose();
    }
  });

  return { clips, frame, index, input, owned, visual };
}
function get(name: string): ArrayBuffer {
  const cached = cache.get(name);
  if (cached) return cached;
  const manifest = JSON.parse(fs.readFileSync(path.join(assetRoot, 'manifest.json'), 'utf8')) as {
    entries: Record<string, { bytes: number; chunk: string; method: number; offset: number; size: number }>;
  };
  const entry = manifest.entries[name];
  assert.ok(entry);
  const compressed = Buffer.alloc(entry.bytes),
    fd = fs.openSync(path.join(assetRoot, entry.chunk), 'r');
  try {
    assert.equal(fs.readSync(fd, compressed, 0, entry.bytes, entry.offset), entry.bytes);
  } finally {
    fs.closeSync(fd);
  }
  const bytes = entry.method === 8 ? inflateRawSync(compressed) : compressed;
  assert.equal(bytes.length, entry.size);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  cache.set(name, buffer);

  return buffer;
}
function lower(bones: Map<string, Bone>): number[][] {
  return [...bones.values()]
    .filter((bone) => [0, 1, 41, 42, 43, 44, 51, 52, 53, 54].includes(bone.userData.hanimId as number))
    .map((bone) => [...bone.position.toArray(), ...bone.quaternion.toArray()]);
}

describe.skipIf(!available)('actual packed native passenger drive-by readiness', () => {
  describe('negative cases', () => {
    it('refuses an authored association too short to contain the native firing segment', () => {
      expect(
        passengerDriveByClip('right', new Map([['gang_drivebyrhs', new AnimationClip('short', 0.3, [])]])),
      ).toBeNull();
    });

    it('does not replay an old identity shot or loop back through forward frame0 after the firing segment', async () => {
      const f = await fixture('CJ');
      await f.frame({ lastShotMs: 1000, nowMs: 1200, shotSequence: 1 });
      expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.26669999957084656, 8);
      expect(f.visual.muzzlePose()!.direction[0]).toBeGreaterThan(0.9);
      await f.frame({
        driveByIdentity: 'CJ:new',
        driveBySinceMs: 2000,
        lastShotMs: 1000,
        nowMs: 2050,
        shotSequence: 1,
      });
      expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.26669999957084656, 8);
      expect(f.visual.muzzlePose()!.direction[0]).toBeGreaterThan(0.9);
    });

    it('disposes a real native gun which finishes loading after eligibility is removed', async () => {
      const f = await fixture('CJ');
      f.visual.update(f.input);
      await f.frame({ visible: false });
      expect(f.visual.muzzlePose()).toBeNull();
      expect(f.owned.size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it.each([
      ['CJ', 'MP5', 29],
      ['wmycr', 'MP5', 29],
      ['CJ', 'MICRO_UZI', 28],
      ['CJ', 'TEC9', 32],
    ] as const)(
      'uses actual authored side-ready poses on %s with %s, preserving the seated lower body',
      async (rig, weapon, id) => {
        const f = await fixture(rig, weapon, id);
        await f.frame();
        const right = f.visual.muzzlePose()!;
        expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.26669999957084656, 8);
        expect(right.direction[0]).toBeGreaterThan(0.9);
        await f.frame({ driveBySide: 'left' });
        const left = f.visual.muzzlePose()!;
        expect(left.direction[0]).toBeLessThan(-0.9);
        expect(Math.hypot(...left.direction)).toBeCloseTo(1, 8);
        expect(Math.hypot(...right.direction)).toBeCloseTo(1, 8);
        await f.frame({ lastShotMs: 1000, nowMs: 1000, shotSequence: 1 });
        expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.30000001192092896, 8);
        await f.frame({ lastShotMs: 1000, nowMs: 1050, shotSequence: 1 });
        expect(f.visual.snapshot().passengerDriveBy?.time).toBeCloseTo(0.35000001192092896, 8);
      },
    );

    it('fires the actual first WeaponSystem shot from the already sampled native-ready muzzle', async () => {
      const f = await fixture('CJ');
      await f.frame();
      const held = new Set<Action>();
      const input: InputState = {
        consumeLook: (): { x: number; y: number } => ({ x: 0, y: 0 }),
        consumeZoom: (): number => 0,
        isActive: (action): boolean => held.has(action),
        move: (): { x: number; y: number } => ({ x: 0, y: 0 }),
      };
      const system = new WeaponSystem({
        camera: new PerspectiveCamera(),
        config: { gameState: 'play' } as Config,
        events: new EventBus(),
        input,
        now: (): number => 1000,
        physics: { raycast: (): null => null },
        playerBody: 1,
        random: (): number => 0.5,
        weapons: f.index,
      });
      system.grant('MP5', 30);
      system.configureCombatContext(() =>
        passengerCombatContext({
          ...f.visual.muzzlePose()!,
          enabled: true,
          excludedTargetIds: [],
          generation: 1,
          phase: 'seated',
          role: 'passenger',
          seat: 1,
          side: 'right',
          vehicleId: 2,
          weaponName: 'MP5',
        }),
      );
      system.update();
      const shots: WeaponShotEvent[] = [];
      system.hits.on('weaponShot', (shot) => {
        shots.push(shot);
      });
      const ready = f.visual.muzzlePose()!;
      held.add('fire');
      system.update();
      expect(shots).toHaveLength(1);
      expect(shots[0].origin).toEqual(ready.origin);
      expect(shots[0].dir[0]).toBeGreaterThan(0.9); // actual frame0 points left/forward instead
      expect(system.hudState().clip).toBe(29);
    });
  });
});
