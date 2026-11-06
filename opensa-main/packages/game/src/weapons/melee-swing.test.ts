import { encodeGiveTakeDamage } from '@samp-web/client/samp-session.js';
import { BitStream } from '@samp-web/netcode/bitstream.js';
import { OnPlayerGiveTakeDamageCodec } from '@samp-web/netcode/core.js';
import { PerspectiveCamera } from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GameEvents } from '../events/events.global';
import type { Action, InputState, LookDelta, MoveVector } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponHitEvent, WeaponHitTarget, WeaponShotEvent } from './hit-events';

import { EventBus } from '../events/event-bus';
import { meleeArmOfName, meleeCombos } from './melee-dat';
import { composeMeleePose, LEGACY_CHAIN_FRACTION_OF_CLIP, meleeContact, MeleeSwings } from './melee-swing';
import { loadWeaponIndex } from './weapon-info';
import { type WeaponPhysicsRay, WeaponSystem } from './weapon-system';

/**
 * `melee.dat` fixture with exactly the two combos of the first slice, verbatim
 * move columns from the byte-identical `GTA San Andreas/data/melee.dat`.
 */
const COMBO_FIXTURE = [
  'START_COMBO\tUNARMED_1',
  '\tANIMGROUP\tmelee_1',
  '\tRANGES\t\t1.6',
  '\tATTACK1\t\t5.0\t\t10.0\t0.4\t\tH\t\t\t6\t\t5\t6',
  '\tATTACK2\t\t8.0\t\t17.0\t0.4\t\tH\t\t\t9\t\t5\t6',
  '\tATTACK3\t\t10.0\t20.0\t0.4\t\tH\t\t\t15\t\t1\t2',
  '\tAGROUND\t\t10.5\t20.0\t0.4\t\tG\t\t\t25\t\t4\t4\t\t8.5',
  '\tAMOVING\t\t7.0\t\t10.0\t0.4\t\tHL\t\t\t5\t\t5\t6',
  '\tABLOCK\t\t6.0\t\t11.0',
  '\tFLAGS\t\t0x60f',
  'END_COMBO',
  'START_COMBO\tKNIFE',
  '\tANIMGROUP\tknife_1',
  '\tRANGES\t\t1.6',
  '\tATTACK1\t\t8.0\t\t20.0\t0.4\t\tH\t\t\t10\t\t1\t2',
  '\tATTACK2\t\t9.0\t\t24.0\t0.4\t\tH\t\t\t10\t\t1\t2',
  '\tATTACK3\t\t10.0\t99.0\t0.4\t\tH\t\t\t25\t\t1\t2',
  '\tAGROUND\t\t11.0\t21.0\t0.4\t\tG\t\t\t25\t\t3\t3\t\t10.0',
  '\tAMOVING\t\t6.0\t\t10.0\t0.4\t\tHL\t\t\t10\t\t1\t2',
  '\tABLOCK\t\t6.0\t100.0',
  '\tFLAGS\t\t0x64f',
  'END_COMBO',
].join('\n');

const COMBOS = meleeCombos(COMBO_FIXTURE);
const FIST_ARM = meleeArmOfName(null)!;
const KNIFE_ARM = meleeArmOfName('KNIFE')!;

/** Scriptable input: tests press/release actions between updates. */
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

/** A static ped AABB target with a GTA Z-up center. */
function pedTarget(id: number, center: Vec3): WeaponHitTarget {
  return { center: (): Vec3 => center, halfExtents: [0.5, 0.5, 1], id, kind: 'ped' };
}

function playConfig(): Readonly<Config> {
  return { gameState: 'play' } as unknown as Readonly<Config>;
}

/** A camera at the scene origin looking down −Z: the shot/strike ray becomes GTA +Y. */
function sceneCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);

  return camera;
}

describe('meleeContact', () => {
  const origin: Vec3 = [0, 0, 0];
  const forward: Vec3 = [0, 1, 0]; // GTA +Y

  describe('negative cases', () => {
    it('refuses a target behind the strike direction', () => {
      expect(meleeContact(origin, forward, 1.6, 0.4, pedTarget(1, [0, -1, 0.9]))).toBe(false);
    });

    it('refuses a target beyond the reach (range + radius, plus the AABB depth)', () => {
      expect(meleeContact(origin, forward, 1.6, 0.4, pedTarget(1, [0, 2.6, 0.9]))).toBe(false);
    });

    it('refuses a target sideways beyond the radius', () => {
      expect(meleeContact(origin, forward, 1.6, 0.4, pedTarget(1, [1.2, 0.5, 0.9]))).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('accepts a target straight ahead inside the range', () => {
      expect(meleeContact(origin, forward, 1.6, 0.4, pedTarget(1, [0, 1.2, 0.9]))).toBe(true);
    });

    it('accepts a target within the radius of the strike segment (near miss of the line)', () => {
      expect(meleeContact(origin, forward, 1.6, 0.4, pedTarget(1, [0.4, 1.2, 0.9]))).toBe(true);
    });
  });
});

describe('composeMeleePose', () => {
  describe('negative cases', () => {
    it('neither presentation live composes nothing', () => {
      expect(composeMeleePose(null, null)).toBeNull();
    });

    it('an equal start (a same-instant swing and reaction) keeps the swing, not the reaction', () => {
      const swing = { clip: 'fighta_1', startedAtMs: 1000 };

      expect(composeMeleePose(swing, { clip: 'ko_skid_front', startedAtMs: 1000 })).toBe(swing);
    });
  });

  describe('positive cases', () => {
    it('a lone swing or a lone reaction composes through unchanged', () => {
      const swing = { clip: 'fighta_2', startedAtMs: 500 };

      expect(composeMeleePose(swing, null)).toBe(swing);
      expect(composeMeleePose(null, { clip: 'hita_1', startedAtMs: 900 })).toEqual({
        clip: 'hita_1',
        startedAtMs: 900,
      });
    });

    it('the most recent start wins (the one pose slot the weapon channel and the wire id share)', () => {
      const swing = { clip: 'fighta_1', startedAtMs: 1000 };
      const reaction = { clip: 'ko_skid_front', startedAtMs: 1100 };

      expect(composeMeleePose(swing, reaction)).toBe(reaction);
      expect(composeMeleePose({ ...swing, startedAtMs: 1200 }, reaction)).toEqual({
        clip: 'fighta_1',
        startedAtMs: 1200,
      });
    });
  });
});

describe('MeleeSwings', () => {
  let durationMs: number;
  let forward: Vec3;
  let now: number;
  let origin: Vec3;
  let raycast: ReturnType<typeof vi.fn<WeaponPhysicsRay['raycast']>>;
  let strikes: { bodypart: number; combo: string; damage: number; move: string; playerId: number; weaponId: number }[];
  let targets: WeaponHitTarget[];
  let warnings: string[];

  beforeEach(() => {
    durationMs = 600; // one swing clip, natural length
    forward = [0, 1, 0];
    now = 0;
    origin = [0, 0, 0];
    raycast = vi.fn((): null | { point: Vec3; toi: number } => null);
    strikes = [];
    targets = [pedTarget(7, [0, 1.2, 0.9])];
    warnings = [];
  });

  function buildSwings(): MeleeSwings {
    const swings = new MeleeSwings({
      combos: COMBOS,
      durationOf: (clip): number =>
        clip === 'fighta_1' || clip === 'fighta_2' ? durationMs / 1000 : clip === 'fighta_3' ? 0.8 : 0,
      forwardOf: (): Vec3 => forward,
      originOf: (): Vec3 => origin,
      playerBody: 99,
      raycast: raycast,
      targetsOf: (): readonly WeaponHitTarget[] => targets,
      warn: (message: string): void => {
        warnings.push(message);
      },
    });
    swings.onStrike((strike) => strikes.push(strike));

    return swings;
  }

  describe('negative cases', () => {
    it('sends nothing when no target is in radius', () => {
      const swings = buildSwings();
      targets = [];
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), true, FIST_ARM);

      expect(strikes).toEqual([]);
    });

    it('sends nothing when the target is out of range', () => {
      const swings = buildSwings();
      targets = [pedTarget(7, [0, 3, 0.9])];
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), true, FIST_ARM);

      expect(strikes).toEqual([]);
    });

    it('sends nothing when the target is behind the strike direction', () => {
      const swings = buildSwings();
      targets = [pedTarget(7, [0, -1.2, 0.9])];
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), true, FIST_ARM);

      expect(strikes).toEqual([]);
    });

    it('sends nothing when solid world obstructs the contact (blocked = miss)', () => {
      const swings = buildSwings();
      raycast.mockReturnValue({ point: [0, 0.5, 0.9], toi: 0.5 });
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), true, FIST_ARM);

      expect(strikes).toEqual([]);
      expect(raycast).toHaveBeenCalledTimes(1);
      const [calledOrigin, calledDir, calledToi, calledBody] = raycast.mock.calls[0];
      expect(calledOrigin).toEqual([0, 0, 0]);
      expect(calledDir[0]).toBeCloseTo(0);
      expect(calledDir[1]).toBeCloseTo(0.8); // toward the target center, not the strike forward
      expect(calledDir[2]).toBeCloseTo(0.6);
      expect(calledToi).toBeCloseTo(1.5);
      expect(calledBody).toBe(99);
    });

    it('does not swing without a fire edge (holding never machine-guns)', () => {
      const swings = buildSwings();
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM); // press → swing 1 starts
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), true, FIST_ARM); // hit fires
      swings.update((now += durationMs), true, FIST_ARM); // clip ends while still held
      swings.update((now += 100), true, FIST_ARM); // still held: no new swing

      expect(strikes).toHaveLength(1);
      expect(swings.presentation(now)).toBeNull();
    });

    it('does not swing with an unknown combo or no armed melee weapon', () => {
      const swings = buildSwings();
      swings.update(now, false, { combo: 'NOT_A_COMBO', weaponId: 0 });
      swings.update(now, true, { combo: 'NOT_A_COMBO', weaponId: 0 });
      swings.update(now, false, null);
      swings.update(now, true, null); // a gun is out

      expect(strikes).toEqual([]);
      expect(swings.presentation(now)).toBeNull();
    });

    it('refuses a swing whose clip is not loadable and reports it once', () => {
      const swings = buildSwings();
      swings.update(now, false, KNIFE_ARM); // knife:knife_1 has duration 0 in the stub library
      swings.update(now, true, KNIFE_ARM);
      swings.update(now + 10, true, KNIFE_ARM);

      expect(strikes).toEqual([]);
      expect(swings.presentation(now + 10)).toBeNull();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('knife:knife_1');
    });

    it('sends nothing before the native marker while an early chain press stays ignored', () => {
      const swings = buildSwings();
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM); // ATTACK1 starts
      const beforeHit = now + 100;
      swings.update(beforeHit, true, FIST_ARM); // press BEFORE the hit: ignored

      expect(strikes).toEqual([]);
      // The ATTACK1 contact still resolves at its own instant.
      swings.update(now + LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1, false, FIST_ARM);

      expect(strikes).toHaveLength(1);
      expect(strikes[0].move).toBe('ATTACK1');
    });
  });

  describe('positive cases', () => {
    it('uses the native first-marker crossing instead of half the natural clip duration', () => {
      durationMs = 1800;
      const swings = buildSwings();
      swings.update(1000, false, FIST_ARM);
      swings.update(1000, true, FIST_ARM);
      const markerMs = 0.1666666716337204 * 1000;
      expect(swings.snapshot(1000).contact?.markerMs).toBe(markerMs);
      swings.update(1000 + markerMs, false, FIST_ARM);
      expect(strikes).toEqual([]);
      swings.update(1000 + markerMs + 1, false, FIST_ARM);
      expect(strikes).toHaveLength(1);
      expect(swings.snapshot(1200).contact?.done).toBe(true);
      swings.update(1800, false, FIST_ARM);
      expect(strikes).toHaveLength(1);
    });

    it('keeps the legacy chain-input window independent of the earlier native hit marker', () => {
      const swings = buildSwings();
      swings.update(0, false, FIST_ARM);
      swings.update(0, true, FIST_ARM);
      swings.update(180, false, FIST_ARM);
      swings.update(200, true, FIST_ARM);
      expect(swings.snapshot(200).clip).toBe('fighta_1');
      swings.update(250, false, FIST_ARM);
      swings.update(310, true, FIST_ARM);
      expect(swings.snapshot(310).clip).toBe('fighta_2');
      expect(strikes).toHaveLength(1);
    });

    it('reports the game-update clock of the observed state (passive processing-time diagnostic)', () => {
      durationMs = 1800;
      const swings = buildSwings();
      swings.update(1000, false, FIST_ARM);
      swings.update(1000, true, FIST_ARM); // the swing starts on this update
      expect(swings.snapshot(1005).contact).toMatchObject({ done: false, lastUpdateMs: 1000, startedAtMs: 1000 });
      swings.update(1050, false, FIST_ARM); // a later pre-marker update
      expect(swings.snapshot(1060).contact).toMatchObject({ done: false, lastUpdateMs: 1050 });
      const markerMs = 0.1666666716337204 * 1000;
      swings.update(1000 + markerMs + 1, false, FIST_ARM); // the first crossing update
      expect(swings.snapshot(1000 + markerMs + 2).contact).toMatchObject({
        done: true,
        lastUpdateMs: 1000 + markerMs + 1,
      });
    });

    it('resolves the ATTACK1 contact once with the authored UNARMED_1 damage (6)', () => {
      const swings = buildSwings();
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      const hitAt = now + LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs;
      swings.update(hitAt + 1, true, FIST_ARM);
      swings.update(hitAt + 2, true, FIST_ARM); // a second tick must not double-report

      expect(strikes).toEqual([
        { bodypart: 3, combo: 'UNARMED_1', damage: 6, move: 'ATTACK1', playerId: 7, weaponId: 0 },
      ]);
    });

    it('chains ATTACK1 → ATTACK2 → ATTACK3 with the authored damage (6/9/15) and restarts after the third ends', () => {
      const swings = buildSwings();
      // Native attacks are edge commands (Pad.cpp:930-948): each strike is one press.
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM); // press → ATTACK1 (fighta_1)
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), false, FIST_ARM); // hit 1 resolves
      swings.update(now, true, FIST_ARM); // press past the hit → chain to ATTACK2
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), false, FIST_ARM); // hit 2 resolves
      swings.update(now, true, FIST_ARM); // press → chain to ATTACK3 (fighta_3 runs 800 ms)
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * 800 + 1), false, FIST_ARM); // hit 3 resolves
      swings.update((now += 800), false, FIST_ARM); // ATTACK3 clip ends
      swings.update(now, true, FIST_ARM); // the next press restarts at ATTACK1
      swings.update((now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1), false, FIST_ARM); // hit resolves

      expect(strikes.map((strike) => [strike.move, strike.damage])).toEqual([
        ['ATTACK1', 6],
        ['ATTACK2', 9],
        ['ATTACK3', 15],
        ['ATTACK1', 6],
      ]);
    });

    it('presents the evidenced swing clip from its start until the clip ends', () => {
      const swings = buildSwings();
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);

      expect(swings.presentation(now + 10)).toEqual({ clip: 'fighta_1', startedAtMs: now });
      expect(swings.presentation(now + durationMs + 1)).toBeNull();
    });

    it('uses the KNIFE combo damage when a knife arm swings (once its clips are loadable)', () => {
      durationMs = 500;
      const swings = new MeleeSwings({
        combos: COMBOS,
        // The flag-gated knife library loaded: the knife:knife_1 key answers.
        durationOf: (clip): number => (clip === 'knife:knife_1' ? durationMs / 1000 : 0),
        forwardOf: (): Vec3 => forward,
        originOf: (): Vec3 => origin,
        targetsOf: (): readonly WeaponHitTarget[] => targets,
        warn: (message: string): void => {
          warnings.push(message);
        },
      });
      swings.onStrike((strike) => strikes.push(strike));
      swings.update(now, false, KNIFE_ARM);
      swings.update(now, true, KNIFE_ARM);
      swings.update(now + 0.2666666805744171 * 1000 + 1, false, KNIFE_ARM);

      expect(strikes).toEqual([{ bodypart: 3, combo: 'KNIFE', damage: 10, move: 'ATTACK1', playerId: 7, weaponId: 4 }]);
    });

    it('aborts the in-flight swing (control-suspension boundary)', () => {
      const swings = buildSwings();
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      swings.abort();

      expect(swings.presentation(now + 1)).toBeNull();
      now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1;
      swings.update(now, false, FIST_ARM);

      expect(strikes).toEqual([]); // the aborted swing never resolves contact
    });

    it('drops the swing when the armed weapon changes mid-swing', () => {
      const swings = buildSwings();
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      swings.update(now + 10, true, KNIFE_ARM); // knife equipped (no loadable clip yet → no new swing)
      now += LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1;
      swings.update(now, false, KNIFE_ARM);

      expect(strikes).toEqual([]);
    });

    it('reports the Give payload through the frozen RPC 115 codec shape', () => {
      const swings = buildSwings();
      swings.update(now, false, FIST_ARM);
      swings.update(now, true, FIST_ARM);
      swings.update(now + LEGACY_CHAIN_FRACTION_OF_CLIP * durationMs + 1, false, FIST_ARM);

      const strike = strikes[0];
      // The host's exact RPC 115 Give composition (canvas-host → reportDamage):
      const bytes = encodeGiveTakeDamage({
        bodypart: strike.bodypart,
        damage: strike.damage,
        playerId: strike.playerId,
        taking: false,
        weaponId: strike.weaponId,
      });
      const decode = OnPlayerGiveTakeDamageCodec.decode;
      const decoded = decode?.call(OnPlayerGiveTakeDamageCodec, new BitStream(bytes));

      expect(decoded).toEqual({ Bodypart: 3, Damage: 6, PlayerID: 7, Taking: false, WeaponID: 0 });
    });
  });
});

describe('WeaponSystem melee gate', () => {
  let camera: PerspectiveCamera;
  let events: EventBus<GameEvents>;
  let hits: WeaponHitEvent[];
  let input: StubInput;
  let now: number;
  let physicsRay: ReturnType<typeof vi.fn<WeaponPhysicsRay['raycast']>>;
  let shots: WeaponShotEvent[];
  let strikes: unknown[];

  beforeEach(() => {
    camera = sceneCamera();
    events = new EventBus<GameEvents>();
    input = new StubInput();
    now = 0;
    physicsRay = vi.fn((): null | { point: Vec3; toi: number } => null);
    shots = [];
    hits = [];
    strikes = [];
  });

  function buildSystem(withMelee: boolean): WeaponSystem {
    const meleeTargets: WeaponHitTarget[] = [pedTarget(5, [0, 1.2, 0.9])];
    const swings = withMelee
      ? new MeleeSwings({
          combos: COMBOS,
          durationOf: (clip): number => (clip === 'fighta_1' ? 0.6 : 0),
          forwardOf: (): Vec3 => [0, 1, 0],
          originOf: (): Vec3 => [0, 0, 0],
          targetsOf: (): readonly WeaponHitTarget[] => meleeTargets,
          warn: (): void => undefined,
        })
      : null;
    swings?.onStrike((strike) => strikes.push(strike));
    const system = new WeaponSystem({
      camera,
      config: playConfig(),
      events,
      input,
      melee: swings ?? undefined,
      now: (): number => now,
      physics: { raycast: physicsRay },
      random: (): number => 0,
      weapons: loadWeaponIndex(null),
    });
    system.hits.on('weaponShot', (event) => shots.push(event));
    system.hits.on('weaponHit', (event) => hits.push(event));

    return system;
  }

  describe('negative cases', () => {
    it('behaves exactly as before without the melee driver: a knife fire press does nothing', () => {
      const system = buildSystem(false);
      expect(system.grant('KNIFE', 0)).toBe(true);
      input.press('fire');
      now += 16;
      system.update();
      now += 1000;
      system.update();

      expect(shots).toEqual([]);
      expect(hits).toEqual([]);
      expect(strikes).toEqual([]);
    });

    it('leaves gun fire byte-identical with the melee driver installed (no melee strike on a gun)', () => {
      const system = buildSystem(true);
      system.grant('PISTOL', 100);
      input.press('fire');
      now += 16;
      system.update();

      expect(shots).toHaveLength(1); // the ordinary pistol round, exactly as today
      expect(hits).toEqual([]); // misses (no targets registered)
      expect(strikes).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('drives a fist swing from the real fire path when nothing is equipped', () => {
      const system = buildSystem(true);
      input.press('fire'); // nothing granted: the armed state is fists
      now += 16;
      system.update();

      expect(strikes).toEqual([]); // no contact yet (the swing just started)
      now += LEGACY_CHAIN_FRACTION_OF_CLIP * 600 + 1;
      system.update();

      expect(strikes).toHaveLength(1); // the contact resolves on the fire path's tick
    });
  });
});
