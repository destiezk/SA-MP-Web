import { describe, expect, it, vi } from 'vitest';

import type { ObjectModelSources } from '../server-world/object-model-loader';

import { createGtaSaWeaponModelLoader } from '../adapters/gta-sa-weapon-model';
import {
  HELD_FIREARMS,
  HELD_NON_FIREARMS,
  HELD_SPINE_WEAPON_ID,
  HELD_WEAPON_MODELS,
  isHeldNonFirearm,
} from './held-weapon-models';
import { NON_FIREARM_WEAPONS } from './non-firearm-weapons';

/** weapon ids 1-18 (melee, gifts, thrown), 35-37 (heavy), 39-45 (satchel, detonator, area, camera, goggles), 46 (parachute pack). */
const ENABLED_IDS = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 35, 36, 37, 39, 40, 41, 42, 43, 44, 45, 46,
];

function sources(names: readonly string[]): ObjectModelSources & { ensure: ReturnType<typeof vi.fn> } {
  return { ensure: vi.fn(() => Promise.resolve()), get: () => null, getText: () => null, names };
}

describe('held weapon model tables', () => {
  describe('negative cases', () => {
    it('leaves fists, projectile bookkeeping 19-21 and out-of-range ids without a model', () => {
      for (const id of [0, 19, 20, 21, 47, 255]) {
        expect(HELD_WEAPON_MODELS.has(id), `weapon ${id}`).toBe(false);
        expect(isHeldNonFirearm(id), `weapon ${id}`).toBe(false);
      }
    });

    it('never lists the spine weapon among the firearms', () => {
      expect(HELD_SPINE_WEAPON_ID).toBe(46);
      expect(HELD_FIREARMS.has(HELD_SPINE_WEAPON_ID)).toBe(false);
    });

    it('shares no weapon id and no model id between firearms and non-firearms', () => {
      for (const id of HELD_NON_FIREARMS.keys()) expect(HELD_FIREARMS.has(id), `weapon ${id}`).toBe(false);
      const models = [...HELD_WEAPON_MODELS.values()].map((entry) => entry.modelId);
      expect(new Set(models).size).toBe(models.length);
    });

    it('rejects unknown model ids in the loader instead of substituting another model', async () => {
      const load = createGtaSaWeaponModelLoader(sources(['gun_para.dff', 'gun_para.txd']));
      await expect(load(331 + 1000)).rejects.toThrow('Unsupported');
      await expect(load(345)).rejects.toThrow('Unsupported');
    });

    it('reports missing DFF/TXD of an enabled non-firearm without a retry storm or a different model', async () => {
      const fs = sources([]);
      const load = createGtaSaWeaponModelLoader(fs);
      await expect(load(335)).rejects.toThrow('absent');
      expect(fs.ensure).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('lists exactly the 29 non-firearm ids whose placement is evidenced', () => {
      expect([...HELD_NON_FIREARMS.keys()].sort((a, b) => a - b)).toEqual(ENABLED_IDS);
      expect(HELD_NON_FIREARMS.size).toBe(29);
    });

    it('agrees with the weapon.dat / default.ide inventory for every entry', () => {
      for (const [id, entry] of HELD_NON_FIREARMS) {
        const weapon = NON_FIREARM_WEAPONS.find((candidate) => candidate.id === id)!;
        expect(entry, `weapon ${id}`).toEqual({
          modelId: weapon.modelId,
          modelName: weapon.modelName,
          weaponName: weapon.name,
        });
      }
    });

    it('pins representative native models', () => {
      expect(HELD_NON_FIREARMS.get(4)).toEqual({ modelId: 335, modelName: 'knifecur', weaponName: 'KNIFE' });
      expect(HELD_NON_FIREARMS.get(5)).toMatchObject({ modelId: 336, modelName: 'bat' });
      expect(HELD_NON_FIREARMS.get(9)).toMatchObject({ modelId: 341, modelName: 'chnsaw' });
      expect(HELD_NON_FIREARMS.get(18)).toMatchObject({ modelId: 344, modelName: 'molotov' });
      expect(HELD_NON_FIREARMS.get(35)).toMatchObject({ modelId: 359, modelName: 'rocketla' });
      expect(HELD_NON_FIREARMS.get(43)).toMatchObject({ modelId: 367, modelName: 'camera' });
      expect(HELD_NON_FIREARMS.get(46)).toEqual({ modelId: 371, modelName: 'gun_para', weaponName: 'PARACHUTE' });
    });

    it('combines the fourteen firearms with the 29 non-firearms', () => {
      expect(HELD_WEAPON_MODELS.size).toBe(43);
      expect(HELD_WEAPON_MODELS.get(22)).toBe(HELD_FIREARMS.get(22));
      expect(isHeldNonFirearm(8)).toBe(true);
      expect(isHeldNonFirearm(22)).toBe(false);
    });

    it('lets the loader demand only the native DFF/TXD of every enabled non-firearm model', async () => {
      for (const { modelId, modelName } of HELD_NON_FIREARMS.values()) {
        const fs = sources([`${modelName}.dff`, `${modelName}.txd`]);
        const load = createGtaSaWeaponModelLoader(fs);
        await expect(load(modelId), modelName).rejects.toThrow('unavailable');
        expect(fs.ensure).toHaveBeenCalledWith([`${modelName}.dff`, `${modelName}.txd`]);
      }
    });
  });
});
