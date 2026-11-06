import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';

import type { GameEvents } from '../events/events.global';
import type { Action, InputState, LookDelta, MoveVector } from '../input';
import type { Config } from '../interfaces/config.interface';

import { EventBus } from '../events/event-bus';
import { loadWeaponIndex } from './weapon-info';
import { WeaponSystem } from './weapon-system';

/** Real SA 1.0 STD rows for slots 2 (PISTOL), 3 (SHOTGUN), 4 (MP5) and 5 (AK47). */
const WEAPON_DAT = [
  '$ PISTOL\t\t\tINSTANT_HIT\t30.0 35.0\t346\t-1\t\t2\tcolt45\t\t17\t 25\t\t0.25  0.05  0.09\t1  40\t1.0  1.0 \t 6 15  6     6 15  6  99\t3033',
  '$ SHOTGUN\t\t\tINSTANT_HIT\t35.0 40.0\t349\t-1\t\t3\tshotgun\t\t1\t 10\t\t0.82 -0.02  0.25    1  200\t1.2\t1.1 \t 6 38  7\t 6 40  7  20\t2011',
  '$ MP5\t\t\t\tINSTANT_HIT\t40.0 45.0\t353\t-1\t\t4\tuzi\t\t\t30\t 25\t\t0.51 -0.01  0.20    1  250\t1.0\t1.3 \t 6  9  7\t 6  9  6  30\t7011',
  '$ AK47\t\t\t\tINSTANT_HIT\t45.0 70.0\t355\t-1\t\t5\trifle\t\t30\t 30\t\t0.78 -0.06  0.13    1  200\t0.50 1.0 \t 6 10  7\t 6 10  7  99\t7001',
  // The UIF Freeroam loadout names (2026-11-01 run2) cloned from the real rows above: the cycle reads
  // only the weapon.dat slot, and the real set is PISTOL_SILENCED(2) MICRO_UZI/TEC9(4) COUNTRY_RIFLE/
  // SNIPERRIFLE(6) + the `£` NIGHTSTICK/POOLCUE rows that resolve outside the parsed index.
  '$ PISTOL_SILENCED\t\tINSTANT_HIT\t30.0 35.0\t347\t-1\t\t2\tcolt45\t\t17\t 40\t\t0.25  0.05  0.09\t1  40\t1.0  1.0 \t 6 15  6     6 15  6  99\t3033',
  '$ MICRO_UZI\t\t\tINSTANT_HIT\t35.0 40.0\t352\t-1\t\t4\tuzi\t\t\t30\t 25\t\t0.51 -0.01  0.20    1  250\t1.0\t1.3 \t 6  9  7\t 6  9  6  30\t7011',
  '$ TEC9\t\t\t\tINSTANT_HIT\t35.0 40.0\t372\t-1\t\t4\tuzi\t\t\t30\t 25\t\t0.51 -0.01  0.20    1  250\t1.0\t1.3 \t 6  9  7\t 6  9  6  30\t7011',
  '$ COUNTRY_RIFLE\t\tINSTANT_HIT\t45.0 70.0\t357\t-1\t\t6\trifle\t\t30\t 30\t\t0.78 -0.06  0.13    1  200\t0.50 1.0 \t 6 10  7\t 6 10  7  99\t7001',
  '$ SNIPERRIFLE\t\t\tINSTANT_HIT\t45.0 70.0\t358\t-1\t\t6\trifle\t\t30\t 30\t\t0.78 -0.06  0.13    1  200\t0.50 1.0 \t 6 10  7\t 6 10  7  99\t7001',
  'ENDWEAPONDATA',
].join('\n');

interface Rig {
  input: StubInput;
  setNow: (ms: number) => void;
  system: WeaponSystem;
}

class StubInput implements InputState {
  private readonly held = new Set<Action>();

  consumeLook(): LookDelta {
    return { x: 0, y: 0 };
  }

  consumeZoom(): number {
    return 0;
  }

  isActive(action: Action): boolean {
    return this.held.has(action);
  }

  move(): MoveVector {
    return { x: 0, y: 0 };
  }

  press(...actions: Action[]): void {
    for (const action of actions) this.held.add(action);
  }

  release(...actions: Action[]): void {
    for (const action of actions) this.held.delete(action);
  }
}

/** Pistol(2) + shotgun(3) + AK47(5), pistol equipped (first grant). */
function armed(): Rig {
  const r = rig();
  r.system.grant('PISTOL', 100);
  r.system.grant('SHOTGUN', 20);
  r.system.grant('AK47', 100);
  r.system.update();

  return r;
}

function rig(): Rig {
  const input = new StubInput();
  let now = 0;
  const system = new WeaponSystem({
    camera: new PerspectiveCamera(),
    config: { gameState: 'play' } as unknown as Readonly<Config>,
    events: new EventBus<GameEvents>(),
    input,
    now: (): number => now,
    physics: { raycast: (): null => null },
    random: (): number => 0,
    weapons: loadWeaponIndex(WEAPON_DAT),
  });

  return { input, setNow: (ms): void => void (now = ms), system };
}

/** One E / Q tap: rising edge, one frame, release, one frame. */
function tap(r: Rig, action: 'nextWeapon' | 'prevWeapon'): void {
  r.input.press(action);
  r.system.update();
  r.input.release(action);
  r.system.update();
}

describe('WeaponSystem native weapon cycle (E = next, Q = previous)', () => {
  it('consumes only the captured parachute grant and keeps other weapons', () => {
    const r = armed();
    expect(r.system.grant('PARACHUTE', 1)).toBe(true);
    expect(r.system.equip('PARACHUTE')).toBe(true);
    const token = r.system.parachuteToken()!;
    expect(r.system.consumeParachute(token)).toBe(true);
    expect(r.system.weaponName).toBeNull();
    expect(r.system.slotsSnapshot().map((s) => s.name)).toEqual(['PISTOL', 'SHOTGUN', 'AK47']);
    expect(r.system.consumeParachute(token)).toBe(false);
  });

  it('does not consume a replacement or a parachute after a weapon switch', () => {
    const r = armed();
    r.system.grant('PARACHUTE', 1);
    r.system.equip('PARACHUTE');
    const stale = r.system.parachuteToken()!;
    r.system.grant('PARACHUTE', 1);
    expect(r.system.consumeParachute(stale)).toBe(false);
    const selected = r.system.parachuteToken()!;
    r.system.equip('PISTOL');
    r.system.equip('PARACHUTE');
    expect(r.system.consumeParachute(selected)).toBe(false);
    expect(r.system.slotsSnapshot().some((s) => s.name === 'PARACHUTE')).toBe(true);
    expect(r.system.weaponName).toBe('PARACHUTE');
  });

  it('still consumes the original parachute after an unrelated grant', () => {
    const r = armed();
    r.system.grant('PARACHUTE', 1);
    r.system.equip('PARACHUTE');
    const token = r.system.parachuteToken()!;
    r.system.grant('PISTOL', 30);
    expect(r.system.weaponName).toBe('PARACHUTE');
    expect(r.system.consumeParachute(token)).toBe(true);
    expect(r.system.slotsSnapshot().some((s) => s.name === 'PISTOL')).toBe(true);
  });
  describe('negative cases', () => {
    it('does not repeat while the key stays held', () => {
      const { input, system } = armed();
      input.press('nextWeapon');
      for (let frame = 0; frame < 6; frame += 1) system.update();

      expect(system.weaponName).toBe('SHOTGUN');
    });

    it('does not cycle again until the key is released and pressed anew', () => {
      const r = armed();
      tap(r, 'nextWeapon');
      r.input.press('nextWeapon');
      r.system.update();
      r.system.update();

      expect(r.system.weaponName).toBe('AK47');
    });

    it('skips a slot with no ammo (shotgun emptied) and an empty slot', () => {
      const r = armed();
      r.system.setAmmo('SHOTGUN', 0);
      tap(r, 'nextWeapon');

      expect(r.system.weaponName).toBe('AK47');
    });

    it('does nothing with an empty inventory', () => {
      const r = rig();
      tap(r, 'nextWeapon');
      tap(r, 'prevWeapon');

      expect(r.system.weaponName).toBeNull();
    });

    it('ignores E/Q while aim is held with a weapon out, and does not replay them later', () => {
      const r = armed();
      r.input.press('aim', 'nextWeapon');
      r.system.update();
      r.input.release('nextWeapon');
      r.system.update();
      r.input.release('aim');
      r.system.update();

      expect(r.system.weaponName).toBe('PISTOL');
    });

    it('ignores E/Q while combat controls are blocked or disabled, and does not replay the held key', () => {
      const r = armed();
      r.system.setEnabled(false);
      r.input.press('nextWeapon');
      r.system.update();
      r.system.setEnabled(true);
      r.system.update();

      expect(r.system.weaponName).toBe('PISTOL');
      r.input.release('nextWeapon');
      r.system.configureCombatContext(() => ({ kind: 'blocked' }));
      tap(r, 'nextWeapon');

      expect(r.system.weaponName).toBe('PISTOL');
    });

    it('defers the switch while the trigger is held and keeps the old weapon firing', () => {
      const r = armed();
      r.input.press('fire');
      r.system.update();
      tap(r, 'nextWeapon');

      expect(r.system.weaponName).toBe('PISTOL');
    });

    it('defers the switch while the active weapon is reloading', () => {
      const r = armed();
      r.input.press('fire');
      r.system.update();
      r.input.release('fire');
      r.input.press('reload');
      r.system.update();
      r.input.release('reload');
      expect(r.system.presentation().reloading).toBe(true);
      tap(r, 'nextWeapon');

      expect(r.system.weaponName).toBe('PISTOL');
    });

    it('drops a deferred target when a script equips another weapon', () => {
      const r = armed();
      r.input.press('fire');
      r.system.update();
      tap(r, 'nextWeapon');
      r.system.equip('AK47');
      r.input.release('fire');
      r.system.update();

      expect(r.system.weaponName).toBe('AK47');
    });

    it('drops a deferred target when ResetPlayerWeapons clears the inventory', () => {
      const r = armed();
      r.input.press('fire');
      r.system.update();
      tap(r, 'nextWeapon');
      r.system.clearWeapons();
      r.system.grant('PISTOL', 100);
      r.input.release('fire');
      r.system.update();

      expect(r.system.weaponName).toBe('PISTOL');
    });
  });

  describe('positive cases', () => {
    it('E walks slot order 2 -> 3 -> 5 -> fists -> 2', () => {
      const r = armed();
      const seen: (null | string)[] = [];
      for (let step = 0; step < 4; step += 1) {
        tap(r, 'nextWeapon');
        seen.push(r.system.weaponName);
      }

      expect(seen).toEqual(['SHOTGUN', 'AK47', null, 'PISTOL']);
    });

    it('Q walks the reverse: from slot 5 -> 3 -> 2 -> fists -> 5', () => {
      const r = armed();
      r.system.equip('AK47');
      const seen: (null | string)[] = [];
      for (let step = 0; step < 4; step += 1) {
        tap(r, 'prevWeapon');
        seen.push(r.system.weaponName);
      }

      expect(seen).toEqual(['SHOTGUN', 'PISTOL', null, 'AK47']);
    });

    it('uses slot order, not grant order', () => {
      const r = rig();
      r.system.grant('AK47', 100);
      r.system.grant('PISTOL', 100);
      r.system.unequip();
      tap(r, 'nextWeapon');

      expect(r.system.weaponName).toBe('PISTOL');
    });

    it('LEFT from fists starts at the highest slot, and fists reports no armed weapon', () => {
      const r = armed();
      r.system.unequip();
      tap(r, 'prevWeapon');

      expect(r.system.weaponName).toBe('AK47');
      r.system.unequip();

      expect(r.system.presentation().weaponName).toBeNull();
      expect(r.system.hudState().name).toBeNull();
    });

    it('aim held with fists out is not a gate', () => {
      const r = armed();
      r.system.unequip();
      r.input.press('aim');
      tap(r, 'nextWeapon');

      expect(r.system.weaponName).toBe('PISTOL');
    });

    it('both keys on the same frame resolve to RIGHT', () => {
      const r = armed();
      r.input.press('nextWeapon', 'prevWeapon');
      r.system.update();

      expect(r.system.weaponName).toBe('SHOTGUN');
    });

    it('commits the deferred switch once the trigger is released', () => {
      const r = armed();
      r.input.press('fire');
      r.system.update();
      tap(r, 'nextWeapon');
      r.input.release('fire');
      r.system.update();

      expect(r.system.weaponName).toBe('SHOTGUN');
    });

    it('commits the deferred switch when the reload finishes', () => {
      const r = armed();
      r.input.press('fire');
      r.system.update();
      r.input.release('fire');
      r.input.press('reload');
      r.system.update();
      r.input.release('reload');
      tap(r, 'prevWeapon');
      expect(r.system.weaponName).toBe('PISTOL');
      r.setNow(10_000);
      r.system.update();

      expect(r.system.weaponName).toBeNull();
    });

    it('a later press while deferred recomputes from the active slot', () => {
      const r = armed();
      r.input.press('fire');
      r.system.update();
      tap(r, 'nextWeapon');
      tap(r, 'prevWeapon');
      r.input.release('fire');
      r.system.update();

      expect(r.system.weaponName).toBeNull();
    });
  });
});

/**
 * UIF Freeroam 94.23.145.137:7776, 2026-11-01 run2 (`samp-web/docs/HISTORY.md#uif-play-2026-11-01/`): the
 * server re-issues a random 5-weapon RPC-67 set every ~15 s and its respawn flow (spawn arming,
 * then ResetPlayerWeapons + the RPC batch) landed mid-scenario. The checklist-4 E walk read
 * 23 > 25 > 28 > 28 > 28 > 22 with taps 3-5 stuck: the samples show `wasted` (tConnectMs 54.0-57.4)
 * — the player was killed and the disabled combat controls swallowed the taps, then the respawn
 * re-armed a fresh loadout. Native-consistent (ProcessWeaponSwitch 0x60D850); the tests below pin
 * that reading so the case is covered by gates.
 */
describe('UIF Freeroam run2 replay: death-interrupted E walk and the respawned loadout', () => {
  /** The 42 s set [POOLCUE, PISTOL_SILENCED, SHOTGUN, MICRO_UZI, COUNTRY_RIFLE], spawn-armed with the silenced pistol (id 23). */
  function armedSilenced(): Rig {
    const r = rig();
    for (const name of ['POOLCUE', 'PISTOL_SILENCED', 'SHOTGUN', 'MICRO_UZI', 'COUNTRY_RIFLE']) {
      r.system.grant(name, 100_000);
    }
    r.system.equip('PISTOL_SILENCED');
    r.system.update();

    return r;
  }

  describe('negative cases', () => {
    it('E walks 23 > 25 > 28; taps pressed while the controls are dead change nothing and are not replayed', () => {
      const r = armedSilenced();
      tap(r, 'nextWeapon');
      expect(r.system.weaponName).toBe('SHOTGUN'); // id 25
      tap(r, 'nextWeapon');
      expect(r.system.weaponName).toBe('MICRO_UZI'); // id 28

      r.system.setEnabled(false); // wasted: weaponControlEnabled() false disables combat controls
      tap(r, 'nextWeapon');
      tap(r, 'nextWeapon');
      tap(r, 'nextWeapon');
      expect(r.system.weaponName).toBe('MICRO_UZI'); // the reads that produced the "stuck taps 3-4"

      r.system.setEnabled(true); // the 57.4 s respawn re-enabled combat
      r.system.update();

      expect(r.system.weaponName).toBe('MICRO_UZI'); // the swallowed taps are gone, not replayed
    });
  });

  describe('positive cases', () => {
    it('the respawned set cycles natively: the five Q taps replay the observed 3 > fists > 34 > 32 > 25 and E wraps through fists', () => {
      const r = rig();
      // The 57.4 s respawn stream: ResetPlayerWeapons, then the RPC 67 batch in the server's order.
      // The first grant (NIGHTSTICK) is grant-selected, and the following PISTOL grant takes over
      // (the SA-MP grant rule) — the client is armed with id 22, Q's walk start.
      r.system.clearWeapons();
      for (const name of ['NIGHTSTICK', 'PISTOL', 'SHOTGUN', 'TEC9', 'SNIPERRIFLE']) {
        r.system.grant(name, 100_000);
      }
      r.system.update();

      expect(r.system.weaponName).toBe('PISTOL'); // id 22
      const q: (null | string)[] = [];
      for (let step = 0; step < 5; step += 1) {
        tap(r, 'prevWeapon');
        q.push(r.system.weaponName);
      }

      // The five observed run2 reads: 3, 0 (fists), 34, 32, 25.
      expect(q).toEqual(['NIGHTSTICK', null, 'SNIPERRIFLE', 'TEC9', 'SHOTGUN']);

      r.system.equip('PISTOL');
      const e: (null | string)[] = [];
      for (let step = 0; step < 6; step += 1) {
        tap(r, 'nextWeapon');
        e.push(r.system.weaponName);
      }

      expect(e).toEqual(['SHOTGUN', 'TEC9', 'SNIPERRIFLE', null, 'NIGHTSTICK', 'PISTOL']);
    });
  });
});
