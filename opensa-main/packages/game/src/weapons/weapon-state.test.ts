import { describe, expect, it } from 'vitest';

import { meleeWeaponInfo } from './non-firearm-weapons';
import { loadWeaponIndex, lookupWeapon, type WeaponInfo } from './weapon-info';
import { FireRateLimiter, WeaponInventory, WeaponSlotState } from './weapon-state';

const PISTOL = lookupWeapon(loadWeaponIndex(null), 'PISTOL')!;
const MP5 = lookupWeapon(loadWeaponIndex(null), 'MP5')!;

describe('FireRateLimiter', () => {
  describe('negative cases', () => {
    it('blocks a shot before the delay has elapsed', () => {
      const limiter = new FireRateLimiter(200);
      limiter.fire(1000);

      expect(limiter.canFire(1100)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('allows the first shot and re-allows at/after the delay', () => {
      const limiter = new FireRateLimiter(200);

      expect(limiter.canFire(0)).toBe(true);
      limiter.fire(1000);

      expect(limiter.canFire(1199)).toBe(false);
      expect(limiter.canFire(1200)).toBe(true);
    });

    it('reset clears the lock', () => {
      const limiter = new FireRateLimiter(200);
      limiter.fire(1000);
      limiter.reset();

      expect(limiter.canFire(1001)).toBe(true);
    });
  });
});

describe('WeaponSlotState', () => {
  describe('negative cases', () => {
    it('refuses to fire with no ammo at all', () => {
      const slot = new WeaponSlotState(PISTOL);

      expect(slot.fire(0)).toBe('clipEmpty');
      expect(slot.startReload(0)).toBe(false); // nothing to reload from
    });

    it('refuses to fire while reloading', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(20);
      for (let shot = 0; shot < 17; shot += 1) {
        slot.fire(shot * 1000); // drain the clip far apart (no rate limiting)
      }
      expect(slot.fire(16_001)).toBe('reloading');
    });

    it('rate-limits shots closer than the fire delay', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(100);

      expect(slot.fire(0)).toBe('fired');
      expect(slot.fire(100)).toBe('rateLimited');
    });

    it('does not restart an expired reload on another manual reload request', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(20);
      slot.fire(0);
      slot.startReload(1000);
      const due = 1000 + PISTOL.reloadMs;

      expect(slot.startReload(due)).toBe(false);
      expect(slot.clip).toBe(17);
      expect(slot.reserve).toBe(2);
      expect(slot.isReloading(due)).toBe(false);
    });

    it('does not keep blocking on an obsolete reload after a same-weapon grant', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(20);
      slot.fire(0);
      slot.startReload(1000);
      slot.grant(1);

      expect(slot.isReloading(1001)).toBe(false);
      expect(slot.fire(1001)).toBe('fired');
    });

    it('refuses a reload when the clip is already full', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(50); // clip 17 (full), reserve 33

      expect(slot.startReload(0)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('grant fills the clip first and keeps the remainder in reserve', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(20);

      expect(slot.clip).toBe(17);
      expect(slot.reserve).toBe(3);
    });

    it('firing spends the clip, not the reserve', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(20);
      slot.fire(0);
      slot.fire(10_000);

      expect(slot.clip).toBe(15);
      expect(slot.reserve).toBe(3);
    });

    it('reload transfers reserve into the clip after the duration', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(20);
      slot.fire(0);
      slot.fire(10_000);
      slot.fire(20_000); // clip 14

      expect(slot.startReload(30_000)).toBe(true);
      expect(slot.isReloading(30_000)).toBe(true);
      slot.update(30_000 + PISTOL.reloadMs - 1);
      expect(slot.clip).toBe(14); // not yet
      slot.update(30_000 + PISTOL.reloadMs);

      expect(slot.clip).toBe(17);
      expect(slot.reserve).toBe(0);
      expect(slot.isReloading(30_000 + PISTOL.reloadMs)).toBe(false);
    });

    it('starts the reload on the shot that empties the clip, without another trigger pull', () => {
      const slot = new WeaponSlotState({ ...PISTOL, clip: 1 });
      slot.grant(2);

      expect(slot.fire(1000)).toBe('fired');
      expect(slot.clip).toBe(0);
      expect(slot.reserve).toBe(1);
      expect(slot.isReloading(1000)).toBe(true);
      slot.update(1000 + PISTOL.reloadMs);
      expect(slot.clip).toBe(1);
      expect(slot.reserve).toBe(0);
    });

    it('uses the reload deadline instead of adding a second firing delay after an empty clip', () => {
      const slot = new WeaponSlotState({ ...PISTOL, clip: 1, fireDelayMs: 2000, reloadMs: 400 });
      slot.grant(2);
      expect(slot.fire(0)).toBe('fired');
      expect(slot.fire(399)).toBe('reloading');
      expect(slot.fire(400)).toBe('fired');
      expect(slot.clip).toBe(0);
      expect(slot.reserve).toBe(0);
    });

    it('completes a due reload before processing a direct fire request', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(20);
      slot.fire(0);
      slot.startReload(1000);

      expect(slot.fire(1000 + PISTOL.reloadMs)).toBe('fired');
      expect(slot.clip).toBe(16);
      expect(slot.reserve).toBe(2);
    });

    it('completes an automatically started empty-clip reload even after the trigger is released', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(18); // clip 17, reserve 1
      for (let shot = 0; shot < 17; shot += 1) {
        slot.fire(shot * 1000);
      }
      expect(slot.clip).toBe(0);

      expect(slot.isReloading(16_000)).toBe(true);
      slot.update(16_000 + PISTOL.reloadMs);

      expect(slot.clip).toBe(1);
      expect(slot.reserve).toBe(0);
    });
  });
});

describe('WeaponInventory', () => {
  describe('negative cases', () => {
    it('has no current weapon before anything is granted', () => {
      expect(new WeaponInventory().current).toBeNull();
      expect(new WeaponInventory().cycle(1)).toBeNull();
      expect(new WeaponInventory().cycle(-1)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('the first grant selects the weapon', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 100);

      expect(inventory.current?.info.name).toBe('PISTOL');
    });

    it('cycles slot order (pistol slot 2, MP5 slot 4) and wraps through fists', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 100);
      inventory.grant(MP5, 100);

      expect(inventory.cycle(1)?.info.name).toBe('MP5');
      expect(inventory.cycle(1)).toBeNull();
      expect(inventory.cycle(1)?.info.name).toBe('PISTOL');
    });

    it('re-granting tops the same weapon up instead of duplicating it', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 100);
      inventory.grant(PISTOL, 50);

      expect(inventory.names).toEqual(['PISTOL']);
      expect(inventory.current?.clip).toBe(17);
      expect(inventory.current?.reserve).toBe(133);
    });

    it('select equips an already-granted weapon (the Q cycle twin, e.g. class weapons on spawn)', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 100);
      inventory.grant(MP5, 100);

      expect(inventory.select('MP5')).toBe(true);
      expect(inventory.current?.info.name).toBe('MP5');
      // The ring starts from the selected slot: LEFT from slot 4 reaches slot 2.
      expect(inventory.cycle(-1)?.info.name).toBe('PISTOL');
    });

    it('select of an ungranted name fails and keeps the current selection', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 100);

      expect(inventory.select('SPAS12')).toBe(false);
      expect(inventory.current?.info.name).toBe('PISTOL');
    });
  });
});

describe('SA-MP script weapon controls (M5-10)', () => {
  describe('negative cases', () => {
    it('setAmmo clamps negative totals to an empty weapon', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(30);
      slot.setAmmo(-5);

      expect(slot.clip).toBe(0);
      expect(slot.reserve).toBe(0);
    });

    it('slotOf is null for weapons never granted and clear() empties the cycle', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 10);
      inventory.clear();

      expect(inventory.slotOf('PISTOL')).toBeNull();
      expect(inventory.current).toBeNull();
      expect(inventory.names).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('setAmmo fills the clip first and keeps the rest as reserve, cancelling a reload', () => {
      const slot = new WeaponSlotState(PISTOL);
      slot.grant(5);
      for (let shot = 0; shot < 5; shot += 1) {
        slot.fire(shot * 1000);
      }
      slot.setAmmo(40);

      expect(slot.clip).toBe(PISTOL.clip);
      expect(slot.reserve).toBe(40 - PISTOL.clip);
      expect(slot.isReloading(10_000)).toBe(false);
    });

    it('deselect holsters without dropping the grants; select brings a weapon back', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 10);
      inventory.grant(MP5, 10);
      inventory.deselect();

      expect(inventory.current).toBeNull();
      expect(inventory.names).toEqual(['PISTOL', 'MP5']);
      expect(inventory.select('MP5')).toBe(true);
      expect(inventory.current?.info.name).toBe('MP5');
    });
  });
});

describe('native weapon slot replacement', () => {
  describe('negative cases', () => {
    it('cannot select or cycle a replaced handgun and does not carry its ammo', () => {
      const inventory = new WeaponInventory();
      const deagle = lookupWeapon(loadWeaponIndex(null), 'DESERT_EAGLE')!;
      inventory.grant(PISTOL, 100);
      inventory.grant(deagle, 7);

      expect(inventory.slotOf('PISTOL')).toBeNull();
      expect(inventory.select('PISTOL')).toBe(false);
      expect(inventory.names).toEqual(['DESERT_EAGLE']);
      expect(inventory.current?.info.name).toBe('DESERT_EAGLE');
      expect(inventory.current!.clip + inventory.current!.reserve).toBe(7);
      expect(inventory.cycle(1)).toBeNull();
      expect(inventory.cycle(1)?.info.name).toBe('DESERT_EAGLE');
    });
  });

  describe('positive cases', () => {
    it.each([3, 4, 5])('retains total ammunition only in native shared-ammo slot %s', (nativeSlot) => {
      const inventory = new WeaponInventory();
      const previous = { ...MP5, name: 'PREVIOUS', slot: nativeSlot };
      const replacement = { ...MP5, name: 'REPLACEMENT', slot: nativeSlot };
      inventory.grant(previous, 100);
      inventory.current!.fire(0);
      inventory.current!.startReload(1000);
      inventory.grant(replacement, 20, 1100);

      expect(inventory.names).toEqual(['REPLACEMENT']);
      expect(inventory.current?.info.name).toBe('REPLACEMENT');
      expect(inventory.current!.clip + inventory.current!.reserve).toBe(119);
      expect(inventory.current!.isReloading(1100)).toBe(false);
      expect(inventory.current!.fire(1100)).toBe('fired');
    });

    it('preserves selection in another slot and same-weapon top-ups', () => {
      const inventory = new WeaponInventory();
      const deagle = lookupWeapon(loadWeaponIndex(null), 'DESERT_EAGLE')!;
      inventory.grant(PISTOL, 100);
      inventory.grant(MP5, 40);
      inventory.select('MP5');
      inventory.grant(deagle, 7);
      inventory.grant(deagle, 3);

      expect(inventory.current?.info.name).toBe('MP5');
      expect(inventory.names).toEqual(['MP5', 'DESERT_EAGLE']);
      const handgun = inventory.slotOf('DESERT_EAGLE')!;
      expect(handgun.clip + handgun.reserve).toBe(10);
      expect(inventory.cycle(-1)?.info.name).toBe('DESERT_EAGLE');
    });
  });
});

/** A synthetic gun row in a given weapon.dat slot (the native cycle only reads `slot` and ammo). */
function inSlot(slot: number): WeaponInfo {
  return { ...MP5, name: `SLOT_${slot}`, slot };
}

/** Inventory holding one weapon per listed slot (100 rounds each), fists selected. */
function slotted(...slots: number[]): WeaponInventory {
  const inventory = new WeaponInventory();
  for (const slot of slots) {
    inventory.grant(inSlot(slot), 100);
  }
  inventory.deselect();

  return inventory;
}

/** The slot the cycle lands on (0 = fists) after each step, starting from `start` (0 = fists). */
function walk(inventory: WeaponInventory, direction: -1 | 1, steps: number): number[] {
  const visited: number[] = [];
  for (let step = 0; step < steps; step += 1) {
    visited.push(inventory.cycle(direction)?.info.slot ?? 0);
  }

  return visited;
}

describe('native weapon cycle (ProcessWeaponSwitch 0x60D850)', () => {
  describe('negative cases', () => {
    it('skips a slot whose weapon has no ammo left (clip and reserve both 0)', () => {
      const inventory = slotted(2, 3, 5);
      inventory.slotOf('SLOT_3')!.setAmmo(0);

      expect(walk(inventory, 1, 3)).toEqual([2, 5, 0]);
      expect(walk(inventory, -1, 3)).toEqual([5, 2, 0]);
    });

    it('stays on fists when nothing is usable, both directions', () => {
      const inventory = slotted(2, 4);
      inventory.slotOf('SLOT_2')!.setAmmo(0);
      inventory.slotOf('SLOT_4')!.setAmmo(0);

      expect(walk(inventory, 1, 2)).toEqual([0, 0]);
      expect(walk(inventory, -1, 2)).toEqual([0, 0]);
      expect(new WeaponInventory().cycleTarget(1)).toBeNull();
    });

    it('does not follow grant order: a later grant in a lower slot is visited first', () => {
      const inventory = slotted();
      inventory.grant(inSlot(5), 100);
      inventory.grant(inSlot(2), 100);
      inventory.deselect();

      expect(walk(inventory, 1, 3)).toEqual([2, 5, 0]);
    });

    it('ignores weapons outside slots 1..12 instead of selecting them', () => {
      const inventory = slotted(13, 2);

      expect(walk(inventory, 1, 2)).toEqual([2, 0]);
      expect(walk(inventory, -1, 2)).toEqual([2, 0]);
    });

    it('cycleTarget does not change the selection', () => {
      const inventory = slotted(2, 5);

      expect(inventory.cycleTarget(1)).toBe('SLOT_2');
      expect(inventory.current).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('RIGHT with fists + slots {2,5} visits 0 -> 2 -> 5 -> 0', () => {
      expect(walk(slotted(2, 5), 1, 4)).toEqual([2, 5, 0, 2]);
    });

    it('LEFT with fists + slots {2,5} visits 0 -> 5 -> 2 -> 0', () => {
      expect(walk(slotted(2, 5), -1, 4)).toEqual([5, 2, 0, 5]);
    });

    it('a single weapon in slot 2 alternates with fists in both directions', () => {
      expect(walk(slotted(2), 1, 4)).toEqual([2, 0, 2, 0]);
      expect(walk(slotted(2), -1, 4)).toEqual([2, 0, 2, 0]);
    });

    it('RIGHT past the last usable slot wraps to fists unconditionally, from slot 12 too', () => {
      expect(walk(slotted(12), 1, 3)).toEqual([12, 0, 12]);
      const inventory = slotted(3, 12);
      inventory.select('SLOT_3');

      expect(walk(inventory, 1, 2)).toEqual([12, 0]);
    });

    it('LEFT from fists starts at slot 12; LEFT from the lowest weapon lands on fists', () => {
      const inventory = slotted(1, 12);

      expect(walk(inventory, -1, 3)).toEqual([12, 1, 0]);
    });

    it('holster (deselect) behaves exactly like slot 0', () => {
      const holstered = slotted(2, 5);
      const fresh = slotted(2, 5);
      fresh.select('SLOT_2');
      fresh.cycle(1);
      fresh.cycle(1);

      expect(fresh.current).toBeNull();
      expect(holstered.cycleTarget(1)).toBe(fresh.cycleTarget(1));
      expect(holstered.cycleTarget(-1)).toBe(fresh.cycleTarget(-1));
    });

    it('a slot emptied of ammo is reachable again after a top-up', () => {
      const inventory = slotted(2, 3);
      inventory.slotOf('SLOT_3')!.setAmmo(0);
      expect(walk(inventory, 1, 2)).toEqual([2, 0]);
      inventory.slotOf('SLOT_3')!.setAmmo(5);

      expect(walk(inventory, 1, 2)).toEqual([2, 3]);
    });
  });
});

/**
 * The real public-server loadout behind the 2026-11-01 UIF Freeroam run2 checklist item 4
 * (`samp-web/docs/HISTORY.md#uif-play-2026-11-01/`): the server re-issues a random 5-weapon RPC-67 set every
 * ~15 s and its mid-scenario respawn handed out NIGHTSTICK(3)/PISTOL(22)/SHOTGUN(25)/TEC9(32)/
 * SNIPERRIFLE(34) — weapon.dat slots 1/2/3/4/6. The native rule (ProcessWeaponSwitch 0x60D850:
 * RIGHT scans active+1..12 and wraps to slot 0 unconditionally, LEFT scans active-1..1 and stops at
 * slot 0) must visit fists over THIS loadout, not only over the small fixture classes.
 */
const UIF_SET: readonly WeaponInfo[] = [
  meleeWeaponInfo('NIGHTSTICK')!,
  PISTOL,
  { ...MP5, name: 'SHOTGUN', slot: 3 },
  { ...MP5, name: 'TEC9', slot: 4 },
  { ...MP5, name: 'SNIPERRIFLE', slot: 6 },
];

function uifLoadout(): WeaponInventory {
  const inventory = new WeaponInventory();
  for (const info of UIF_SET) {
    inventory.grant(info, 100_000);
  }

  return inventory;
}

/** The armed names (null = fists) after `steps` cycle steps from the current selection. */
function walked(inventory: WeaponInventory, direction: -1 | 1, steps: number): readonly (null | string)[] {
  const visited: (null | string)[] = [];
  for (let step = 0; step < steps; step += 1) {
    visited.push(inventory.cycle(direction)?.info.name ?? null);
  }

  return visited;
}

describe('native weapon cycle over the UIF Freeroam server loadout (2026-11-01 run2)', () => {
  describe('negative cases', () => {
    it('a mid-session reissue replaces the slot occupants and the cycle follows the new ones (no stale names)', () => {
      // The run's earlier 42 s set held MICRO_UZI(28) in slot 4 and COUNTRY_RIFLE(33) in slot 6;
      // the 57.4 s respawn batch replaced both (CPed::GiveWeapon keeps one weapon per slot).
      const inventory = uifLoadout();
      inventory.grant({ ...MP5, name: 'MICRO_UZI', slot: 4 }, 100_000);
      inventory.grant({ ...MP5, name: 'COUNTRY_RIFLE', slot: 6 }, 100_000);
      inventory.select('MICRO_UZI');

      expect(inventory.cycleTarget(1)).toBe('COUNTRY_RIFLE');
      expect(inventory.slotOf('TEC9')).toBeNull();
      inventory.grant({ ...MP5, name: 'TEC9', slot: 4 }, 100_000);
      inventory.grant({ ...MP5, name: 'SNIPERRIFLE', slot: 6 }, 100_000);

      expect(inventory.slotOf('MICRO_UZI')).toBeNull();
      expect(inventory.slotOf('COUNTRY_RIFLE')).toBeNull();
      expect(inventory.current?.info.name).toBe('TEC9'); // replacing the armed slot keeps the selection on the slot
      expect(walked(inventory, 1, 2)).toEqual(['SNIPERRIFLE', null]);
    });

    it('an emptied slot of the server set is skipped in both directions', () => {
      const inventory = uifLoadout();
      inventory.select('PISTOL');
      inventory.slotOf('SHOTGUN')!.setAmmo(0);

      expect(walked(inventory, 1, 2)).toEqual(['TEC9', 'SNIPERRIFLE']);
      expect(walked(inventory, -1, 3)).toEqual(['TEC9', 'PISTOL', 'NIGHTSTICK']);
    });
  });

  describe('positive cases', () => {
    it('E from the pistol visits the whole server set including fists (checklist item 4, forward)', () => {
      const inventory = uifLoadout();
      inventory.select('PISTOL');

      expect(walked(inventory, 1, 6)).toEqual(['SHOTGUN', 'TEC9', 'SNIPERRIFLE', null, 'NIGHTSTICK', 'PISTOL']);
    });

    it('Q from the pistol replays the observed run2 walk 22 > 3 > 0 > 34 > 32 > 25', () => {
      const inventory = uifLoadout();
      inventory.select('PISTOL');

      expect(walked(inventory, -1, 5)).toEqual(['NIGHTSTICK', null, 'SNIPERRIFLE', 'TEC9', 'SHOTGUN']);
    });

    it('E continues past the reissued slot occupants of the 42 s set and still wraps to fists', () => {
      // The walk the interrupted player would have finished: armed MICRO_UZI (the last E read) on the
      // earlier set [POOLCUE, PISTOL_SILENCED, SHOTGUN, MICRO_UZI, COUNTRY_RIFLE].
      const inventory = new WeaponInventory();
      for (const info of [
        melee('POOLCUE'),
        { ...PISTOL, name: 'PISTOL_SILENCED' },
        { ...MP5, name: 'SHOTGUN', slot: 3 },
        { ...MP5, name: 'MICRO_UZI' },
        { ...MP5, name: 'COUNTRY_RIFLE', slot: 6 },
      ]) {
        inventory.grant(info, 100_000);
      }
      inventory.select('MICRO_UZI');

      expect(walked(inventory, 1, 6)).toEqual([
        'COUNTRY_RIFLE',
        null,
        'POOLCUE',
        'PISTOL_SILENCED',
        'SHOTGUN',
        'MICRO_UZI',
      ]);
    });
  });
});

/** A non-melee non-firearm row stand-in (the real rows come from weapon.dat; the inventory reads slot/fireType/clip). */
function thrown(name: string, slot: number, clip = 1): WeaponInfo {
  return { ...MP5, clip, damage: 75, fireType: 'PROJECTILE', name, slot };
}

const melee = (name: string): WeaponInfo => meleeWeaponInfo(name)!;

describe('non-firearm inventory rules (WeaponInventory)', () => {
  describe('negative cases', () => {
    it('skips zero-ammo shovel, pool cue, cane and thrown weapons in the cycle (they need m_TotalAmmo)', () => {
      const inventory = new WeaponInventory();
      for (const info of [melee('SHOVEL'), melee('POOLCUE'), melee('CANE'), thrown('GRENADE', 8)]) {
        inventory.grant(info, 0);
      }
      inventory.deselect();

      expect(inventory.cycleTarget(1)).toBeNull();
      expect(inventory.cycleTarget(-1)).toBeNull();
    });

    it('a repeated gift grant adds no ammo, a repeated knife grant does', () => {
      const inventory = new WeaponInventory();
      inventory.grant(melee('FLOWERS'), 1);
      inventory.grant(melee('FLOWERS'), 5);
      inventory.grant(melee('KNIFE'), 1);
      inventory.grant(melee('KNIFE'), 5);

      expect(inventory.slotOf('FLOWERS')!.reserve).toBe(1);
      expect(inventory.slotOf('KNIFE')!.reserve).toBe(6);
    });

    it('a non-firearm grant never takes over from a weapon already selected', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 100);
      inventory.grant(melee('KNIFE'), 1);

      expect(inventory.current?.info.name).toBe('PISTOL');
    });

    it('an explicitly selected knife (select, cycle) is not displaced by a later gun grant', () => {
      const inventory = new WeaponInventory();
      inventory.grant(melee('KNIFE'), 1);
      inventory.select('KNIFE');
      inventory.grant(PISTOL, 100);
      expect(inventory.current?.info.name).toBe('KNIFE');

      const cycled = new WeaponInventory();
      cycled.grant(melee('KNIFE'), 1);
      cycled.deselect();
      cycled.cycle(1);
      cycled.grant(PISTOL, 100);
      expect(cycled.current?.info.name).toBe('KNIFE');
    });

    it('a gun grant does not displace a grant-selected GUN (first firearm stays)', () => {
      const inventory = new WeaponInventory();
      inventory.grant(PISTOL, 100);
      inventory.grant(MP5, 100);

      expect(inventory.current?.info.name).toBe('PISTOL');
    });

    it('a clear starts a fresh grant-selected window, and a holster does not carry the old one over', () => {
      const cleared = new WeaponInventory();
      cleared.grant(melee('KNIFE'), 1);
      cleared.select('KNIFE'); // explicit: window closed
      cleared.clear();
      cleared.grant(melee('PARACHUTE'), 1);
      cleared.grant(PISTOL, 100);
      expect(cleared.current?.info.name).toBe('PISTOL');

      const holstered = new WeaponInventory();
      holstered.grant(PISTOL, 100);
      holstered.grant(melee('KNIFE'), 1);
      holstered.deselect();
      holstered.grant(MP5, 100); // nothing selected: the grant selects, as before
      expect(holstered.current?.info.name).toBe('MP5');
    });
  });

  describe('positive cases', () => {
    it('always-usable melee types stay cyclable at zero ammo (HasWeaponAmmoToBeUsed)', () => {
      const inventory = new WeaponInventory();
      for (const name of ['KNIFE', 'FLOWERS', 'PARACHUTE']) inventory.grant(melee(name), 0);
      inventory.select('KNIFE');

      expect(walk(inventory, 1, 3)).toEqual([10, 11, 0]);
    });

    it('slot 0 holds brass knuckles: the cycle stops there instead of at plain fists', () => {
      const inventory = new WeaponInventory();
      inventory.grant(melee('BRASSKNUCKLE'), 1);
      inventory.grant(PISTOL, 100);
      inventory.select('PISTOL');

      expect(inventory.cycle(1)?.info.name).toBe('BRASSKNUCKLE');
      expect(inventory.cycle(-1)?.info.name).toBe('PISTOL');
    });

    it('a leading grant-selected non-firearm yields to the first firearm (pre-non-firearm behaviour)', () => {
      const knifeFirst = new WeaponInventory();
      knifeFirst.grant(melee('KNIFE'), 1);
      knifeFirst.grant(PISTOL, 100);
      expect(knifeFirst.current?.info.name).toBe('PISTOL');

      const chain = new WeaponInventory(); // RPC 21, then RPC 22 PARACHUTE, KNIFE, M4-like
      chain.grant(melee('PARACHUTE'), 1);
      chain.grant(melee('KNIFE'), 1);
      chain.grant(MP5, 100);
      expect(chain.current?.info.name).toBe('MP5');
    });

    it('a non-firearm is selected when it is the only grant', () => {
      const inventory = new WeaponInventory();
      inventory.grant(melee('KNIFE'), 1);

      expect(inventory.current?.info.name).toBe('KNIFE');
    });

    it('a slot-7 heavy weapon evicts the minigun and takes over the selection (native one-per-slot)', () => {
      const inventory = new WeaponInventory();
      inventory.grant({ ...MP5, name: 'MINIGUN', slot: 7 }, 500);
      inventory.grant(thrown('RLAUNCHER', 7), 5);

      expect(inventory.names).toEqual(['RLAUNCHER']);
      expect(inventory.current?.info.name).toBe('RLAUNCHER');
    });
  });
});
