import { PerspectiveCamera } from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GameEvents } from '../events/events.global';
import type { Action, InputState, LookDelta, MoveVector } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponHitEvent, WeaponShotEvent } from './hit-events';

import { EventBus } from '../events/event-bus';
import { loadWeaponIndex, lookupWeapon } from './weapon-info';
import { AREA_EFFECT_SHOT_INTERVAL_MS, WeaponSlotState } from './weapon-state';
import { type WeaponPhysicsRay, WeaponSystem } from './weapon-system';

/** Verbatim rows of the user's `GTA San Andreas/data/weapon.dat` (SHA-256 033b3db4...), CRLF/tabs collapsed. */
const WEAPON_DAT = [
  '$ PISTOL INSTANT_HIT 30.0 35.0 346 -1 2 colt45 17 25 0.25 0.05 0.09 1 40 1.0 1.0 6 15 6 6 15 6 99 3033',
  '$ FTHROWER AREA_EFFECT 4.0 5.1 361 -1 7 flame 500 25 0.98 0.0 0.40 1 0 1.0 1.0 11 12 11 11 12 11 35 30238 0.5 0.0075 1000.0 2.0',
  '$ SPRAYCAN AREA_EFFECT 4.0 6.1 365 -1 9 spraycan 500 1 0.20 0.0 -0.1 1 0 1.0 1.0 12 58 13 11 58 13 99 0431 0.05 0.5 1000.0 0.01',
  '$ EXTINGUISHER AREA_EFFECT 10.0 10.1 366 -1 9 flame 500 1 0.45 0.10 0.15 1 0 1.0 1.0 11 12 11 11 12 11 35 0038 0.1 0.5 1000.0 0.01',
  '$ CAMERA CAMERA 70.0 100.0 367 -1 9 rifle 36 0 0.0 -0.0 -0.0 1 0 1.0 1.0 10 99 11 14 99 15 0 4',
  '% flame 0.2 0.0 0.0 0.0 0 0 0 0',
  '% spraycan 0.0 0.44 0.0 0.0 0 0 0',
  'ENDWEAPONDATA',
].join('\n');

const WEAPONS = loadWeaponIndex(WEAPON_DAT);
const AREA_NAMES = ['FTHROWER', 'SPRAYCAN', 'EXTINGUISHER'] as const;
const FRAME = AREA_EFFECT_SHOT_INTERVAL_MS + 1;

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

  press(action: Action): void {
    this.held.add(action);
  }

  release(action: Action): void {
    this.held.delete(action);
  }
}

describe('AREA_EFFECT weapon.dat rows (native Fire bytes 0x742757 / 0x7428A6-0x742956)', () => {
  describe('negative cases', () => {
    it('the CAMERA row is not an area-effect row and keeps its own fire type', () => {
      expect(lookupWeapon(WEAPONS, 'CAMERA')?.fireType).toBe('CAMERA');
    });
  });

  describe('positive cases', () => {
    it.each(AREA_NAMES)('%s is parsed as AREA_EFFECT with a 500 round clip', (name) => {
      const info = lookupWeapon(WEAPONS, name);

      expect(info?.fireType).toBe('AREA_EFFECT');
      expect(info?.clip).toBe(500);
    });
  });
});

describe('WeaponSlotState area-effect cadence', () => {
  const info = lookupWeapon(WEAPONS, 'SPRAYCAN')!;

  describe('negative cases', () => {
    it('refuses a second shot inside one frame interval', () => {
      const slot = new WeaponSlotState(info);
      slot.grant(100);

      expect(slot.fire(1000)).toBe('fired');
      expect(slot.fire(1000 + AREA_EFFECT_SHOT_INTERVAL_MS - 1)).toBe('rateLimited');
    });

    it('does not use the weapon.dat anim loop (a 1.4 s pistol-style delay) for AREA_EFFECT', () => {
      const slot = new WeaponSlotState(info);
      slot.grant(100);
      slot.fire(0);

      expect(info.fireDelayMs).toBeGreaterThan(1000);
      expect(slot.fire(FRAME)).toBe('fired');
    });

    it('never spends below zero total ammunition', () => {
      const slot = new WeaponSlotState(info);
      slot.grant(2);
      const results = [0, 1, 2, 3, 4].map((i) => slot.fire(i * FRAME));

      expect(results.filter((r) => r === 'fired')).toHaveLength(2);
      expect(slot.clip + slot.reserve).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('allows the next shot at the frame interval', () => {
      const slot = new WeaponSlotState(info);
      slot.grant(100);
      slot.fire(1000);

      expect(slot.fire(1000 + AREA_EFFECT_SHOT_INTERVAL_MS)).toBe('fired');
    });
  });
});

describe('WeaponSystem AREA_EFFECT local fire', () => {
  let camera: PerspectiveCamera;
  let events: EventBus<GameEvents>;
  let hits: WeaponHitEvent[];
  let input: StubInput;
  let now: number;
  let physicsRay: ReturnType<typeof vi.fn<WeaponPhysicsRay['raycast']>>;
  let shots: WeaponShotEvent[];
  let hud: GameEvents['weapon-state'][];

  beforeEach(() => {
    camera = new PerspectiveCamera();
    camera.lookAt(0, 0, -1);
    events = new EventBus<GameEvents>();
    input = new StubInput();
    now = 0;
    physicsRay = vi.fn((): null | { point: Vec3; toi: number } => null);
    shots = [];
    hits = [];
    hud = [];
  });

  function build(config: Readonly<Config> = { gameState: 'play' } as unknown as Readonly<Config>): WeaponSystem {
    const system = new WeaponSystem({
      camera,
      config,
      events,
      input,
      now: (): number => now,
      physics: { raycast: physicsRay },
      random: (): number => 0,
      weapons: WEAPONS,
    });
    system.hits.on('weaponShot', (event) => shots.push(event));
    system.hits.on('weaponHit', (event) => hits.push(event));
    events.on('weapon-state', (state) => hud.push(state));

    return system;
  }

  /** Hold fire and advance `frames` frames of one interval each; returns the system. */
  function holdFire(system: WeaponSystem, frames: number): void {
    input.press('fire');
    for (let i = 0; i < frames; i += 1) {
      system.update();
      now += FRAME;
    }
  }

  function total(system: WeaponSystem, name: string): number {
    const slot = system.slotsSnapshot().find((s) => s.name === name);

    return slot === undefined ? -1 : slot.clip + slot.reserve;
  }

  describe('negative cases', () => {
    it.each(AREA_NAMES)(
      '%s never emits weaponShot/weaponHit, never raycasts and keeps the 206 shot sequence',
      (name) => {
        const system = build();
        system.grant(name, 500);
        holdFire(system, 10);

        expect(shots).toEqual([]);
        expect(hits).toEqual([]);
        expect(physicsRay).not.toHaveBeenCalled();
        expect(system.presentation().acceptedShotSequence).toBe(0);
        expect(system.presentation().lastAcceptedShotMs).toBeNull();
        expect(system.presentation().areaShotSequence).toBe(10);
      },
    );

    it('does not consume while the fire control is not held', () => {
      const system = build();
      system.grant('SPRAYCAN', 500);
      system.update();

      expect(total(system, 'SPRAYCAN')).toBe(500);
      expect(system.presentation().areaShotSequence).toBe(0);
    });

    it('does not consume while paused or disabled', () => {
      const paused = build({ gameState: 'pause' } as unknown as Readonly<Config>);
      paused.grant('SPRAYCAN', 500);
      holdFire(paused, 3);
      const disabled = build();
      disabled.grant('EXTINGUISHER', 500);
      disabled.setEnabled(false);
      holdFire(disabled, 3);

      expect(total(paused, 'SPRAYCAN')).toBe(500);
      expect(total(disabled, 'EXTINGUISHER')).toBe(500);
    });

    it('never goes below zero and stops signalling shots on an empty weapon', () => {
      const system = build();
      system.grant('SPRAYCAN', 3);
      holdFire(system, 30);

      expect(total(system, 'SPRAYCAN')).toBe(0);
      expect(system.presentation().areaShotSequence).toBe(3);
      expect(system.presentation().areaFiring).toBe(false);
    });

    it('does not shoot twice inside one cadence interval', () => {
      const system = build();
      system.grant('SPRAYCAN', 500);
      input.press('fire');
      system.update();
      now += AREA_EFFECT_SHOT_INTERVAL_MS / 2;
      system.update();

      expect(total(system, 'SPRAYCAN')).toBe(499);
    });

    it('does not fire during the 0x7428FB reload pause and stops the stream', () => {
      const system = build();
      system.grant('SPRAYCAN', 501); // clip 500 + reserve 1
      holdFire(system, 500);

      expect(system.presentation().reloading).toBe(true);
      expect(system.presentation().areaFiring).toBe(false);
      const before = system.presentation().areaShotSequence;
      now += 100; // inside the 400 ms reload
      system.update();

      expect(system.presentation().areaShotSequence).toBe(before);
    });

    it('does not reload an empty weapon with no reserve', () => {
      const system = build();
      system.grant('SPRAYCAN', 500);
      holdFire(system, 500);

      expect(system.presentation().reloading).toBe(false);
      expect(total(system, 'SPRAYCAN')).toBe(0);
    });

    it('CAMERA hold consumes nothing and creates no shot (TakePhotograph fails outside MODE_CAMERA)', () => {
      const system = build();
      system.grant('CAMERA', 36);
      holdFire(system, 5);

      expect(total(system, 'CAMERA')).toBe(36);
      expect(system.presentation().areaShotSequence).toBe(0);
    });

    it('a hitscan pistol does not touch the area sequence', () => {
      const system = build();
      system.grant('PISTOL', 100);
      holdFire(system, 3);

      expect(system.presentation().areaShotSequence).toBe(0);
      expect(system.presentation().areaFiring).toBe(false);
    });

    it('area weapons never aim', () => {
      const system = build();
      system.grant('FTHROWER', 500);
      input.press('aim');
      system.update();

      expect(system.isAiming).toBe(false);
    });
  });

  describe('positive cases', () => {
    it.each(AREA_NAMES)('%s spends exactly one round per accepted shot, local only', (name) => {
      const system = build();
      system.grant(name, 500);
      holdFire(system, 4);

      expect(total(system, name)).toBe(496);
      expect(system.presentation().areaShotSequence).toBe(4);
      expect(hud[hud.length - 1]?.clip).toBe(496);
    });

    it('streams while fire is held and stops after release', () => {
      const system = build();
      system.grant('SPRAYCAN', 500);
      holdFire(system, 2);

      expect(system.presentation().areaFiring).toBe(true);
      input.release('fire');
      now += 500;
      system.update();

      expect(system.presentation().areaFiring).toBe(false);
      expect(total(system, 'SPRAYCAN')).toBe(498);
    });

    it('reloads from the reserve after the last clip round, then continues', () => {
      const system = build();
      system.grant('SPRAYCAN', 501);
      holdFire(system, 500);

      expect(system.presentation().reloading).toBe(true);
      expect(system.slotsSnapshot()[0]).toMatchObject({ clip: 0, reserve: 1 });
      now += system.presentation().reloadDurationMs + 1;
      system.update();

      expect(system.presentation().reloading).toBe(false);
      expect(system.slotsSnapshot()[0]).toMatchObject({ clip: 0, reserve: 0 }); // the held fire shot the reloaded round
      expect(system.presentation().areaShotSequence).toBe(501);
    });

    it('keeps total ammunition conserved across the whole magazine', () => {
      const system = build();
      system.grant('EXTINGUISHER', 1200);
      holdFire(system, 700);

      const spent = system.presentation().areaShotSequence;

      expect(total(system, 'EXTINGUISHER') + spent).toBe(1200);
    });
  });
});
