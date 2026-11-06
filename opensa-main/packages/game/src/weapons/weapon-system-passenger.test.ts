import { PerspectiveCamera } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { Action, InputState } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { WeaponHitEvent, WeaponShotEvent } from './hit-events';
import type { WeaponCombatContext } from './passenger-combat';

import { EventBus } from '../events/event-bus';
import { passengerControls } from '../plugins/mp/local-player-sync';
import { passengerCombatContext } from './passenger-combat';
import { loadWeaponIndex } from './weapon-info';
import { type WeaponPhysicsRay, WeaponSystem } from './weapon-system';

function fixture(
  rounds = 60,
  configure = true,
): {
  context(value: WeaponCombatContext): void;
  held: Set<Action>;
  hits: WeaponHitEvent[];
  physics: ReturnType<typeof vi.fn<WeaponPhysicsRay['raycast']>>;
  shots: WeaponShotEvent[];
  step(): void;
  system: WeaponSystem;
} {
  const held = new Set<Action>();
  const input: InputState = {
    consumeLook: () => ({ x: 0, y: 0 }),
    consumeZoom: () => 0,
    isActive: (action) => held.has(action),
    move: () => ({ x: 0, y: 0 }),
  };
  let now = 0;
  let context: WeaponCombatContext = seated();
  const physics = vi.fn<WeaponPhysicsRay['raycast']>(() => null);
  const weapons = new Map(loadWeaponIndex(null));
  const mp5 = weapons.get('MP5')!.get('std')!;
  weapons.set('MICRO_UZI', new Map([['std', { ...mp5, name: 'MICRO_UZI' }]]));
  const system = new WeaponSystem({
    camera: new PerspectiveCamera(),
    config: { gameState: 'play' } as Config,
    events: new EventBus(),
    input,
    now: (): number => now,
    physics: { raycast: physics },
    playerBody: 99,
    random: (): number => 0,
    weapons,
  });
  system.grant('MP5', rounds);
  if (configure) system.configureCombatContext(() => context);
  const shots: WeaponShotEvent[] = [];
  const hits: WeaponHitEvent[] = [];
  system.hits.on('weaponShot', (event): void => {
    shots.push(event);
  });
  system.hits.on('weaponHit', (event): void => {
    hits.push(event);
  });
  system.update();

  return {
    context: (value): void => {
      context = value;
    },
    held,
    hits,
    physics,
    shots,
    step: (): void => {
      now += 1000;
      system.update();
    },
    system,
  };
}

function seated(overrides: Partial<Extract<WeaponCombatContext, { kind: 'passenger' }>> = {}): WeaponCombatContext {
  return passengerCombatContext({
    direction: [0, 1, 0],
    enabled: true,
    excludedTargetIds: [101, 102],
    generation: 3,
    origin: [10, 20, 3],
    phase: 'seated',
    role: 'passenger',
    seat: 1,
    side: 'right',
    vehicleId: 12,
    weaponName: 'MP5',
    ...overrides,
  });
}

describe('passenger WeaponSystem runtime', () => {
  describe('negative cases', () => {
    it.each(['generation', 'seat', 'vehicle', 'blocked', 'on-foot'] as const)(
      'requires release across %s boundary',
      (change) => {
        const f = fixture();
        f.held.add('aim');
        f.held.add('fire');
        f.step();
        expect(f.shots).toHaveLength(1);
        f.context(
          change === 'blocked'
            ? { kind: 'blocked' }
            : change === 'on-foot'
              ? { kind: 'on-foot' }
              : seated(
                  change === 'generation' ? { generation: 4 } : change === 'seat' ? { seat: 2 } : { vehicleId: 13 },
                ),
        );
        f.step();
        f.step();
        expect(f.shots).toHaveLength(1);
        expect(f.system.controlIntent()).toEqual({ aim: false, fire: false });
        expect(passengerControls(f.system.controlIntent())).toEqual({ keys: 0, leftRight: 0, upDown: 0 });
        if (change === 'blocked') f.context(seated());
        f.held.clear();
        f.step();
        f.held.add('aim');
        f.held.add('fire');
        f.step();
        expect(f.shots).toHaveLength(2);
      },
    );

    it.each(['holster', 'reset', 'selection', 'selected-slot grant'] as const)(
      'captures held controls at a coalesced %s mutation before the next frame',
      (change) => {
        const f = fixture();
        f.system.grant('PISTOL', 20);
        f.held.add('aim');
        f.held.add('fire');
        f.held.add('reload');
        if (change === 'holster') {
          f.system.unequip();
          f.system.equip('MP5');
        } else if (change === 'reset') {
          f.system.clearWeapons();
          f.system.grant('MP5', 60);
        } else if (change === 'selection') {
          f.system.equip('PISTOL');
          f.system.equip('MP5');
        } else {
          expect(f.system.grant('MICRO_UZI', 60)).toBe(true);
          expect(f.system.weaponName).toBe('MICRO_UZI');
          expect(f.system.grant('MP5', 60)).toBe(true);
        }
        f.step();
        expect(f.shots).toHaveLength(0);
        expect(f.system.controlIntent()).toEqual({ aim: false, fire: false });
        expect(f.system.presentation().reloading).toBe(false);
        f.held.clear();
        f.step();
        f.held.add('fire');
        f.step();
        expect(f.shots).toHaveLength(1);
      },
    );

    it('does not replay a newly held reload after holster/re-equip, but accepts release and a fresh reload', () => {
      const f = fixture();
      f.held.add('fire');
      f.step();
      f.held.clear();
      f.step();
      f.held.add('reload');
      f.system.unequip();
      f.system.equip('MP5');
      f.step();
      expect(f.system.presentation().reloading).toBe(false);
      expect(f.system.hudState().clip).toBe(29);
      f.held.clear();
      f.step();
      f.held.add('reload');
      f.step();
      expect(f.system.presentation().reloading).toBe(true);
    });

    it('uses the live seated role at a weapon event even when the cached context is on foot', () => {
      const f = fixture();
      f.context({ kind: 'on-foot' });
      f.step();
      f.held.add('aim');
      f.held.add('fire');
      f.context(seated()); // authoritative seating happens before a renderer update
      f.system.unequip();
      f.system.equip('MP5');
      expect(f.system.controlIntent()).toEqual({ aim: false, fire: false });
      f.step();
      expect(f.shots).toHaveLength(0);
    });

    it('keeps the authored carrying chassis and external walls solid; only the player capsule is excluded', () => {
      const f = fixture();
      f.system.addHitTarget({ center: () => [10, 30, 3], halfExtents: [1, 1, 1], id: 3, kind: 'ped' });
      f.physics.mockReturnValue({ body: 501, point: [10, 21, 3], toi: 1 });
      f.held.add('fire');
      f.step();
      expect(f.hits[0].hit).toMatchObject({ body: 501, type: 'world' });
      expect(f.physics).toHaveBeenCalledWith([10, 20, 3], [0, 1, 0], 45, 99);
    });

    it('rejects changed/unsupported armed weapons and preserves ammo while disabled', () => {
      const f = fixture();
      f.system.grant('PISTOL', 20);
      f.system.equip('PISTOL');
      f.held.add('fire');
      f.step();
      expect(f.shots).toHaveLength(0);
      expect(f.system.hudState().clip).toBe(17);
      expect(f.system.presentation().enabled).toBe(false);
      f.system.equip('MP5');
      f.step();
      expect(f.shots).toHaveLength(0);
      f.held.clear();
      f.step();
      f.held.add('fire');
      f.step();
      expect(f.shots).toHaveLength(1);
    });

    it('does not cycle to an unsupported on-foot weapon or invent ammunition', () => {
      const f = fixture(0);
      f.system.grant('PISTOL', 20);
      f.held.add('nextWeapon');
      f.held.add('fire');
      f.step();
      expect(f.system.weaponName).toBe('MP5');
      expect(f.shots).toHaveLength(0);
    });

    it('requires release after freeze while retaining a committed reload', () => {
      const f = fixture();
      f.held.add('fire');
      f.step();
      f.held.clear();
      f.held.add('reload');
      f.step();
      expect(f.system.presentation().reloading).toBe(true);
      f.held.add('aim');
      f.held.add('fire');
      f.system.setEnabled(false);
      f.step();
      f.system.setEnabled(true);
      f.step();
      expect(f.shots).toHaveLength(1);
      expect(f.system.controlIntent()).toEqual({ aim: false, fire: false });
      expect(passengerControls(f.system.controlIntent())).toEqual({ keys: 0, leftRight: 0, upDown: 0 });
      f.held.clear();
      f.step();
      f.held.add('fire');
      f.step();
      expect(f.shots).toHaveLength(2);
    });
  });

  describe('positive cases', () => {
    it('keeps the default on-foot selection semantics before a combat callback is configured', () => {
      const f = fixture(60, false);
      f.held.add('fire');
      f.system.unequip();
      f.system.equip('MP5');
      f.step();
      expect(f.shots).toHaveLength(1);
    });

    it('does not latch same-gun echoes, refills, ammo changes or invalid selections', () => {
      const f = fixture();
      f.held.add('aim');
      f.held.add('fire');
      f.step();
      f.system.equip('MP5');
      f.system.grant('MP5', 30);
      f.system.setAmmo('MP5', 90);
      expect(f.system.equip('UNKNOWN')).toBe(false);
      f.step();
      expect(f.shots).toHaveLength(2);
      expect(f.system.controlIntent()).toEqual({ aim: true, fire: true });
    });

    it('preserves committed reload across passenger holster/re-equip and held controls on foot', () => {
      const f = fixture();
      f.held.add('fire');
      f.step();
      f.held.clear();
      f.held.add('reload');
      f.step();
      expect(f.system.presentation().reloading).toBe(true);
      f.system.unequip();
      f.system.equip('MP5');
      expect(f.system.presentation().reloading).toBe(true);
      f.held.clear();
      f.step();
      f.step();
      expect(f.system.hudState().clip).toBe(30);
      f.context({ kind: 'on-foot' });
      f.step();
      f.held.add('fire');
      f.system.unequip();
      f.system.equip('MP5');
      f.step();
      expect(f.shots).toHaveLength(2);
    });

    it('uses fresh authored moving muzzle, preserves identity, consumes normal ammo and reports effective held keys', () => {
      const f = fixture();
      f.held.add('aim');
      f.held.add('fire');
      f.step();
      expect(f.system.controlIntent()).toEqual({ aim: true, fire: true });
      expect(passengerControls(f.system.controlIntent())).toEqual({ keys: 132, leftRight: 0, upDown: 0 });
      expect(f.shots[0]).toMatchObject({ dir: [0, 1, 0], origin: [10, 20, 3], weapon: 'MP5' });
      f.context(seated({ direction: [1, 0, 0], origin: [35, 40, 4] }));
      f.step();
      expect(f.shots[1]).toMatchObject({ dir: [1, 0, 0], origin: [35, 40, 4] });
      expect(f.system.hudState().clip).toBe(28);
    });

    it('excludes own car/cooccupant targets while allowing a genuine external target', () => {
      const f = fixture();
      for (const [id, y, kind] of [
        [101, 21, 'vehicle'],
        [102, 23, 'ped'],
        [103, 30, 'ped'],
      ] as const)
        f.system.addHitTarget({ center: () => [10, y, 3], halfExtents: [0.5, 0.5, 0.5], id, kind });
      f.held.add('fire');
      f.step();
      expect(f.hits).toHaveLength(1);
      expect(f.hits[0].hit).toMatchObject({ entity: { id: 103 }, type: 'ped' });
    });
  });
});
