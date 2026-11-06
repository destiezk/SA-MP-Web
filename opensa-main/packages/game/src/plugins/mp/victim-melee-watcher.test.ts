import { describe, expect, it } from 'vitest';

import type { Vec3 } from '../../interfaces/world-adapter.interface';

import { meleeCombos } from '../../weapons/melee-dat';
import { victimMeleeDamage } from '../../weapons/victim-melee';
import { type VictimMeleeDetection, type VictimMeleeObservation, VictimMeleeWatcher } from './victim-melee-watcher';

/** The UNARMED_1 block, verbatim from `melee.dat` (the standard fist combo; melee.dat:21-33). */
const UNARMED_1_BLOCK = [
  'START_COMBO\tUNARMED_1',
  '\tANIMGROUP\tmelee_1',
  '\tRANGES\t\t1.6',
  '\t#-----------hit-----chain---radius--hitlevel----damage--hit-altHit--groundLoop',
  '\tATTACK1\t\t5.0\t\t10.0\t0.4\t\tH\t\t\t6\t\t5\t6\t\t\t',
  '\tATTACK2\t\t8.0\t\t17.0\t0.4\t\tH\t\t\t9\t\t5\t6',
  '\tATTACK3\t\t10.0\t20.0\t0.4\t\tH\t\t\t15\t\t1\t2',
  '\tAGROUND\t\t10.5\t20.0\t0.4\t\tG\t\t\t25\t\t4\t4\t\t8.5',
  '\tAMOVING\t\t7.0\t\t10.0\t0.4\t\tHL\t\t\t5\t\t5\t6',
  '\tABLOCK\t\t6.0\t\t11.0',
  '\t#----------------',
  '\tFLAGS\t\t0x60f',
  'END_COMBO',
].join('\n');

/** The local player's collision-sphere radius (the character half-extent x used by the wiring). */
const MODEL_RADIUS = 0.3;
/** foot-sync Keys fire bit 4 (the same bit `footControls` encodes). */
const FIRE_KEYS = 4;
const ATTACKER_ID = 7;
/** 0.5 m north of the local player (front quarter): inside the FightStrike reach 0.3 + 0.4. */
const IN_REACH: Vec3 = [0, 0.5, 0];
/** 0.8 m: inside the authored RANGES 1.6 but outside the recovered FightStrike reach 0.7. */
const OUT_OF_REACH: Vec3 = [0, 0.8, 0];
const LOCAL: Vec3 = [0, 0, 0];
/** 50 ms observation steps keep every marker inside its strict-crossing window. */
const STEP_MS = 50;

type ObservationOverrides = Partial<
  Pick<VictimMeleeObservation, 'keys' | 'localHeading' | 'localHealth' | 'localPosition' | 'position' | 'weaponId'>
>;

const buildWatcher = (): VictimMeleeWatcher =>
  new VictimMeleeWatcher({ combos: meleeCombos(UNARMED_1_BLOCK), modelRadius: MODEL_RADIUS });

const observeRemote = (
  watcher: VictimMeleeWatcher,
  nowMs: number,
  overrides: ObservationOverrides = {},
): null | VictimMeleeDetection =>
  watcher.observe(ATTACKER_ID, nowMs, {
    keys: overrides.keys ?? 0,
    localHealth: overrides.localHealth ?? 50,
    localHeading: overrides.localHeading ?? 0,
    localPosition: overrides.localPosition ?? LOCAL,
    position: overrides.position ?? IN_REACH,
    weaponId: overrides.weaponId ?? 0,
  });

/** Feed held fire in 50 ms steps and collect every detection. */
const holdFire = (
  watcher: VictimMeleeWatcher,
  fromMs: number,
  toMs: number,
  overrides: ObservationOverrides = {},
): VictimMeleeDetection[] => {
  const detections: VictimMeleeDetection[] = [];
  for (let nowMs = fromMs; nowMs <= toMs; nowMs += STEP_MS) {
    const detection = observeRemote(watcher, nowMs, { ...overrides, keys: overrides.keys ?? FIRE_KEYS });
    if (detection !== null) {
      detections.push(detection);
    }
  }

  return detections;
};

describe('VictimMeleeWatcher', () => {
  describe('negative cases', () => {
    it('does not trigger without a fire edge (fire held from the first observation)', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0, { keys: FIRE_KEYS })).toBeNull(); // arrival seeds the baseline
      expect(holdFire(watcher, 50, 800)).toEqual([]);

      expect(watcher.snapshot()).toBeNull();
    });

    it('does not trigger for non-melee weapons (id 24)', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0, { weaponId: 24 })).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS, weaponId: 24 })).toBeNull();
      expect(holdFire(watcher, 150, 500, { weaponId: 24 })).toEqual([]);

      expect(watcher.snapshot()).toBeNull();
    });

    it('resolves no damage when the attacker is out of the FightStrike reach (still inside RANGES 1.6)', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS, position: OUT_OF_REACH })).toBeNull();
      expect(holdFire(watcher, 150, 300, { position: OUT_OF_REACH })).toEqual([]);
      // The ATTACK1 hit marker (5 frames ≈ 0.167 s) crossed while out of reach:
      // the miss is recorded, with no damage and no reaction.
      expect(watcher.snapshot()).toMatchObject({
        attackerId: ATTACKER_ID,
        damage: 0,
        detected: false,
        reaction: null,
        reactionPresented: null,
        move: 'ATTACK1',
        weaponId: 0,
      });
    });

    it('aborts the chain on a weapon change mid-attack, even to the same combo (0 → 1)', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull();
      expect(holdFire(watcher, 150, 300)).toHaveLength(1); // the ATTACK1 strike lands first
      observeRemote(watcher, 350, { keys: FIRE_KEYS, weaponId: 1 }); // BRASSKNUCKLE: same UNARMED_1, fire stays held
      expect(holdFire(watcher, 400, 800, { weaponId: 1 })).toEqual([]); // no chain continuation
    });

    it('drops a remote inferred state on leave so held fire cannot re-trigger', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull();
      watcher.forget(ATTACKER_ID);
      expect(holdFire(watcher, 150, 400)).toEqual([]); // re-arrival seeds, no edge
    });

    it('clears every state and the record on reset (local death)', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull();
      expect(holdFire(watcher, 150, 300)).toHaveLength(1);
      watcher.reset();

      expect(watcher.snapshot()).toBeNull();
      expect(holdFire(watcher, 350, 700)).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('detects one strike with the authored ATTACK1 damage and the KO fallback reaction at the hit marker', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull(); // baseline
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull(); // the edge starts the swing
      const detections = holdFire(watcher, 150, 400);

      expect(detections).toHaveLength(1);
      expect(detections[0]).toEqual({
        attackerId: ATTACKER_ID,
        damage: victimMeleeDamage(6), // the authored UNARMED_1 ATTACK1 column
        // UNARMED_1 authors no FALL_1 flag: the front hit takes the KO stagger fallback.
        reaction: { animId: 24, blend: 4, clip: 'ko_skid_front', forceParam: 0.5, kind: 'ko' },
        move: 'ATTACK1',
        weaponId: 0,
      });
    });

    it('chains to ATTACK2 with its authored damage and the front hita flinch while fire is held', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull();
      const detections = holdFire(watcher, 150, 900);

      expect(detections).toHaveLength(2);
      expect(detections[1]).toEqual({
        attackerId: ATTACKER_ID,
        damage: victimMeleeDamage(9),
        // UNARMED_1 authors no FALL flags at all: even front combo hits take the KO stagger.
        reaction: { animId: 24, blend: 4, clip: 'ko_skid_front', forceParam: 0.5, kind: 'ko' },
        move: 'ATTACK2',
        weaponId: 0,
      });
    });

    it('reaches ATTACK3 and ends the chain at its marker with no further strikes while fire stays held', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull();
      const detections = holdFire(watcher, 150, 1900);

      expect(detections).toHaveLength(3);
      expect(detections.map((detection) => detection.move)).toEqual(['ATTACK1', 'ATTACK2', 'ATTACK3']);
      expect(detections[2].damage).toBe(victimMeleeDamage(15));
      // The knife combo (0x64f) authors FALL_3, so its front ATTACK3 would flinch with
      // hita_3 — asserted at the selector level; fists stay on the KO stagger here.
      expect(detections[2].reaction).toEqual({
        animId: 24,
        blend: 4,
        clip: 'ko_skid_front',
        forceParam: 0.5,
        kind: 'ko',
      });
    });

    it('ends the attack after a fire release past the chain window and restarts at ATTACK1 on the next edge', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull();
      expect(holdFire(watcher, 150, 300)).toHaveLength(1);
      observeRemote(watcher, 400, { keys: 0 }); // released before the chain marker
      observeRemote(watcher, 450, { keys: 0 }); // past the ATTACK1 chain marker: attack over
      expect(observeRemote(watcher, 600, { keys: FIRE_KEYS })).toBeNull(); // fresh edge → fresh ATTACK1
      const detections = holdFire(watcher, 650, 850);

      expect(detections).toHaveLength(1);
      expect(detections[0].move).toBe('ATTACK1');
      expect(detections[0].damage).toBe(victimMeleeDamage(6));
    });

    it('records the strike instant in the snapshot with the caller-noted reaction clip', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS })).toBeNull();
      const detections = holdFire(watcher, 150, 300);
      expect(detections).toHaveLength(1);
      watcher.noteReaction('ko_skid_front'); // the caller presented the clip

      expect(watcher.snapshot()).toMatchObject({
        atMs: 300, // the first step past the 5-frame hit marker (≈0.167 s)
        attackerId: ATTACKER_ID,
        damage: 6,
        detected: true,
        reaction: { clip: 'ko_skid_front' },
        reactionPresented: 'ko_skid_front',
        move: 'ATTACK1',
        weaponId: 0,
      });
    });

    it('picks the KO quarter from the victim heading: east attacker of a north-facing victim staggers right', () => {
      const watcher = buildWatcher();
      expect(observeRemote(watcher, 0)).toBeNull();
      expect(observeRemote(watcher, 100, { keys: FIRE_KEYS, position: [0.5, 0, 0] })).toBeNull();
      const detections = holdFire(watcher, 150, 300, { position: [0.5, 0, 0] });

      expect(detections).toHaveLength(1);
      expect(detections[0].reaction).toEqual({
        animId: 27, // quarter 3 under the recovered formula (chirality = the report's documented unknown)
        blend: 4,
        clip: 'ko_spin_l',
        forceParam: 0.5,
        kind: 'ko',
      });
    });
  });
});
