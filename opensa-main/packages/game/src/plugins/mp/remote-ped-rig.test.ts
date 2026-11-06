import type { AnimationData } from '@samp-web/netcode/index.js';

import { Object3D } from 'three';
import { beforeEach, describe, expect, it } from 'vitest';

import type { RigController, RigInput, ScriptedClip } from './remote-ped-rig';

import { createAnimationLibraryStore } from './animation-library-store';
import {
  liveRemoteRigsOf,
  RECOIL_MS,
  recoilKickOf,
  RemotePedRig,
  resetReportedAnimations,
  RIG_CLIPS,
  rigStateOf,
  scriptedClipOf,
  scriptedPhase,
} from './remote-ped-rig';

/** Every clip the rig can use, with the lengths (seconds) the timing tests count on. */
const FULL_LIBRARY: ReadonlyMap<string, number> = new Map([
  ['car_getin_lhs', 1.2],
  ['car_sit', 1],
  ['car_sitp', 1],
  ['gun_stand', 1],
  ['guncrouchbwd', 1],
  ['guncrouchfwd', 44 / 60],
  ['handsup', 1],
  ['idle_stance', 1],
  ['ko_shot_front', 2],
  ['phone_in', 1],
  ['phone_out', 0.8],
  ['phone_talk', 1],
  ['run_civi', 1],
  ['seat_idle', 1],
  ['walk_civi', 1],
  ['weapon_crouch', 1],
]);

/** Records every controller call so tests assert the exact clip/fade/loop/speed sequence. */
class MockController implements RigController {
  disposed = false;
  readonly kicks: number[] = [];
  readonly plays: { fade: number | undefined; loop: boolean | undefined; name: string }[] = [];
  readonly speeds: number[] = [];
  readonly updates: number[] = [];

  constructor(private readonly clips: ReadonlyMap<string, number> = FULL_LIBRARY) {}

  dispose(): void {
    this.disposed = true;
  }

  duration(name: string): number {
    return this.clips.get(name) ?? 0;
  }

  play(name: string, fade?: number, loop?: boolean): void {
    this.plays.push({ fade, loop, name });
  }

  /** The names played, in order. */
  played(): string[] {
    return this.plays.map((play) => play.name);
  }

  setRecoilKick(kick: number): void {
    this.kicks.push(kick);
  }

  setSpeed(scale: number): void {
    this.speeds.push(scale);
  }

  update(delta: number): void {
    this.updates.push(delta);
  }
}

function animationOf(overrides: Partial<AnimationData> = {}): AnimationData {
  return {
    delta: 4.1,
    freeze: false,
    lib: 'PED',
    lockX: false,
    lockY: false,
    loop: false,
    name: 'HANDSUP',
    time: 0,
    ...overrides,
  };
}

/** A recorder surface WITHOUT the optional recoil hook — the rig must not require one. */
function bareController(clips?: ReadonlyMap<string, number>): RigController {
  const base = new MockController(clips);

  return {
    dispose: (): void => base.dispose(),
    duration: (name: string): number => base.duration(name),
    play: (name: string, fade?: number, loop?: boolean): void => base.play(name, fade, loop),
    setSpeed: (scale: number): void => base.setSpeed(scale),
    update: (delta: number): void => base.update(delta),
  };
}

function inputOf(overrides: Partial<RigInput> = {}): RigInput {
  return {
    aiming: false,
    dead: false,
    enteringSinceMs: null,
    nowMs: 1000,
    scripted: null,
    seated: null,
    specialAction: 0,
    specialActionSinceMs: 0,
    speed: 0,
    ...overrides,
  };
}

/** A library missing the named clips. */
function libraryWithout(...names: string[]): MockController {
  const clips = new Map(FULL_LIBRARY);
  for (const name of names) {
    clips.delete(name);
  }

  return new MockController(clips);
}

function scriptedOf(overrides: Partial<ScriptedClip> = {}): ScriptedClip {
  return { fade: 0.2, freeze: false, loop: false, name: 'handsup', startedAt: 1000, time: 0, ...overrides };
}

/** A standing, idle, alive pose. */
const IDLE_POSE = {
  aiming: false,
  dead: false,
  enteringVehicle: false,
  seated: null,
  specialAction: 0,
  speed: 0,
} as const;

describe('rigStateOf', () => {
  describe('negative cases', () => {
    it('dead without the KO clip falls back to idle (the entity topples procedurally)', () => {
      const decision = rigStateOf(inputOf({ dead: true, speed: 5 }), libraryWithout(RIG_CLIPS.dead));

      expect(decision).toMatchObject({ clip: RIG_CLIPS.idle, source: 'locomotion' });
    });

    it('seated without the car clips falls back to idle', () => {
      const library = libraryWithout(RIG_CLIPS.driver, RIG_CLIPS.passenger);

      expect(rigStateOf(inputOf({ seated: 'driver' }), library)).toMatchObject({
        clip: RIG_CLIPS.idle,
        source: 'seated',
      });
      expect(rigStateOf(inputOf({ seated: 'passenger' }), library)).toMatchObject({
        clip: RIG_CLIPS.idle,
        source: 'seated',
      });
    });

    it('an unmapped special action (cuffed) or one whose clips are missing leaves locomotion in charge', () => {
      expect(rigStateOf(inputOf({ specialAction: 24, speed: 2 }), new MockController())).toMatchObject({
        clip: RIG_CLIPS.walk,
        source: 'locomotion',
      });
      expect(rigStateOf(inputOf({ specialAction: 10 }), libraryWithout('handsup'))).toMatchObject({
        clip: RIG_CLIPS.idle,
        source: 'locomotion',
      });
    });

    it('aiming without gun_stand leaves locomotion in charge', () => {
      expect(rigStateOf(inputOf({ aiming: true, speed: 5 }), libraryWithout(RIG_CLIPS.aim))).toMatchObject({
        clip: RIG_CLIPS.run,
        source: 'locomotion',
      });
    });

    it('an enter announcement older than the get-in clip no longer plays it', () => {
      const decision = rigStateOf(inputOf({ enteringSinceMs: 0, nowMs: 1200 }), new MockController());

      expect(decision).toMatchObject({ clip: RIG_CLIPS.idle, source: 'locomotion' });
    });

    it('a one-shot scripted clip past its length (no freeze) is over', () => {
      const scripted = scriptedOf({ startedAt: 0 });
      const decision = rigStateOf(inputOf({ nowMs: 1000, scripted, speed: 2 }), new MockController());

      expect(decision).toMatchObject({ clip: RIG_CLIPS.walk, source: 'locomotion' });
    });
  });

  describe('positive cases', () => {
    it('picks idle / walk / run by speed and scales walk/run playback to the authored speeds', () => {
      const library = new MockController();
      expect(rigStateOf(inputOf({ speed: 0.4 }), library)).toEqual({
        clip: RIG_CLIPS.idle,
        fade: 0.12,
        loop: true,
        source: 'locomotion',
        speed: 1,
      });
      expect(rigStateOf(inputOf({ speed: 1.52 }), library)).toMatchObject({
        clip: RIG_CLIPS.walk,
        loop: true,
        speed: 1,
      });
      expect(rigStateOf(inputOf({ speed: 4.31 }), library)).toMatchObject({
        clip: RIG_CLIPS.run,
        loop: true,
        speed: 1,
      });
      expect(rigStateOf(inputOf({ speed: 0.6 }), library).speed).toBeCloseTo(0.6); // clamped floor
      expect(rigStateOf(inputOf({ speed: 12 }), library).speed).toBeCloseTo(2.2); // clamped ceiling
      expect(rigStateOf(inputOf({ speed: 2.9 }), library).clip).toBe(RIG_CLIPS.walk); // below the midpoint
      expect(rigStateOf(inputOf({ speed: 2.92 }), library).clip).toBe(RIG_CLIPS.run);
    });

    it('dead plays the KO clip once (held) over everything else', () => {
      const scripted = scriptedOf({ loop: true });
      const decision = rigStateOf(
        inputOf({ aiming: true, dead: true, scripted, seated: 'driver', specialAction: 10, speed: 5 }),
        new MockController(),
      );

      expect(decision).toMatchObject({ clip: RIG_CLIPS.dead, loop: false, source: 'dead', speed: 1 });
    });

    it('a scripted clip beats seating, special actions, aiming and locomotion', () => {
      const scripted = scriptedOf({ fade: 0.25, loop: true });
      const decision = rigStateOf(
        inputOf({ aiming: true, scripted, seated: 'passenger', specialAction: 10, speed: 5 }),
        new MockController(),
      );

      expect(decision).toEqual({ clip: 'handsup', fade: 0.25, loop: true, source: 'scripted', speed: 1 });
    });

    it('a timed scripted clip with freeze holds its frame (speed 0) once the timer runs out', () => {
      const scripted = scriptedOf({ freeze: true, loop: true, time: 500 });
      const library = new MockController();

      expect(rigStateOf(inputOf({ nowMs: 1499, scripted }), library)).toMatchObject({ source: 'scripted', speed: 1 });
      expect(rigStateOf(inputOf({ nowMs: 1500, scripted }), library)).toMatchObject({ source: 'scripted', speed: 0 });
      expect(rigStateOf(inputOf({ nowMs: 99_000, scripted }), library)).toMatchObject({ source: 'scripted', speed: 0 });
    });

    it('seated plays the driver / passenger sit clips (and beats an enter announcement)', () => {
      const library = new MockController();

      expect(rigStateOf(inputOf({ enteringSinceMs: 1000, seated: 'driver' }), library)).toMatchObject({
        clip: RIG_CLIPS.driver,
        loop: true,
        source: 'seated',
      });
      expect(rigStateOf(inputOf({ seated: 'passenger' }), library)).toMatchObject({
        clip: RIG_CLIPS.passenger,
        source: 'seated',
      });
    });

    it('an enter announcement plays the get-in clip once while it lasts', () => {
      const decision = rigStateOf(inputOf({ enteringSinceMs: 1000, nowMs: 2100, speed: 3 }), new MockController());

      expect(decision).toMatchObject({ clip: RIG_CLIPS.enter, loop: false, source: 'entering' });
    });

    it('the cellphone action plays phone_in once, then loops phone_talk; stopping plays phone_out once', () => {
      const library = new MockController();

      expect(
        rigStateOf(inputOf({ nowMs: 1999, specialAction: 11, specialActionSinceMs: 1000 }), library),
      ).toMatchObject({ clip: 'phone_in', loop: false, source: 'special' });
      expect(
        rigStateOf(inputOf({ nowMs: 2000, specialAction: 11, specialActionSinceMs: 1000 }), library),
      ).toMatchObject({ clip: 'phone_talk', loop: true, source: 'special' });
      expect(
        rigStateOf(inputOf({ nowMs: 1500, specialAction: 13, specialActionSinceMs: 1000 }), library),
      ).toMatchObject({ clip: 'phone_out', loop: false, source: 'special' });
      expect(
        rigStateOf(inputOf({ nowMs: 1800, specialAction: 13, specialActionSinceMs: 1000 }), library),
      ).toMatchObject({ clip: RIG_CLIPS.idle, source: 'locomotion' });
    });

    it('keeps native duck as a base locomotion source while weapon aim/fire/reload overlays remain eligible', () => {
      const library = new MockController();
      expect(rigStateOf(inputOf({ aiming: true, specialAction: 1 }), library)).toMatchObject({
        clip: 'weapon_crouch',
        source: 'crouch',
        speed: 1,
      });
      expect(
        rigStateOf(inputOf({ aiming: true, specialAction: 1, speed: 2.740234375 / (44 / 60) }), library),
      ).toMatchObject({ clip: 'guncrouchfwd', source: 'crouch', speed: 1 });
      expect(
        rigStateOf(inputOf({ aiming: true, movingBackwards: true, specialAction: 1, speed: 1.853515625 }), library),
      ).toMatchObject({ clip: 'guncrouchbwd', source: 'crouch', speed: 1 });
      expect(rigStateOf(inputOf({ specialAction: 1, speed: 2 }), libraryWithout('guncrouchfwd'))).toMatchObject({
        clip: 'weapon_crouch',
        source: 'crouch',
        speed: 1,
      });
      expect(
        rigStateOf(inputOf({ specialAction: 1, speed: 2 }), libraryWithout('guncrouchfwd', 'weapon_crouch')),
      ).toMatchObject({ clip: 'walk_civi', source: 'locomotion' });
      expect(rigStateOf(inputOf({ seated: 'driver', specialAction: 1 }), library).source).toBe('seated');
      expect(rigStateOf(inputOf({ dead: true, specialAction: 1 }), library).source).toBe('dead');
      expect(rigStateOf(inputOf({ scripted: scriptedOf(), specialAction: 1 }), library).source).toBe('scripted');
    });

    it('hands-up / sitting / duck loop their clips and beat aiming', () => {
      const library = new MockController();

      expect(rigStateOf(inputOf({ aiming: true, specialAction: 10 }), library)).toMatchObject({
        clip: 'handsup',
        loop: true,
        source: 'special',
      });
      expect(rigStateOf(inputOf({ specialAction: 12 }), library).clip).toBe('seat_idle');
      expect(rigStateOf(inputOf({ specialAction: 1 }), library)).toMatchObject({
        clip: 'weapon_crouch',
        source: 'crouch',
      });
    });

    it('aiming loops gun_stand over locomotion', () => {
      expect(rigStateOf(inputOf({ aiming: true, speed: 5 }), new MockController())).toMatchObject({
        clip: RIG_CLIPS.aim,
        loop: true,
        source: 'aim',
        speed: 1,
      });
    });
  });
});

describe('scriptedClipOf', () => {
  describe('negative cases', () => {
    it('rejects every library but PED (the others are not packed)', () => {
      expect(
        scriptedClipOf(animationOf({ lib: 'DANCING', name: 'DAN_Down_A' }), 1000, new MockController()),
      ).toBeNull();
    });

    it('rejects a PED clip the library does not have', () => {
      expect(scriptedClipOf(animationOf({ name: 'DAN_Down_A' }), 1000, new MockController())).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('lowercases the name, accepts the library case-insensitively and turns the blend delta into a crossfade', () => {
      const clip = scriptedClipOf(
        animationOf({ freeze: true, lib: 'ped', loop: true, time: 250 }),
        1000,
        new MockController(),
      );

      expect(clip).toEqual({ fade: 1 / 4.1, freeze: true, loop: true, name: 'handsup', startedAt: 1000, time: 250 });
    });

    it('clamps the crossfade (a huge delta snaps, a tiny one fades at most a second; 0 = no fade)', () => {
      const library = new MockController();
      expect(scriptedClipOf(animationOf({ delta: 1000 }), 0, library)!.fade).toBe(0.05);
      expect(scriptedClipOf(animationOf({ delta: 0.1 }), 0, library)!.fade).toBe(1);
      expect(scriptedClipOf(animationOf({ delta: 0 }), 0, library)!.fade).toBe(0);
    });
  });
});

describe('scriptedPhase', () => {
  describe('negative cases', () => {
    it('a one-shot without freeze ends at its natural length', () => {
      const library = new MockController();
      expect(scriptedPhase(scriptedOf({ startedAt: 0 }), 999, library)).toBe('playing');
      expect(scriptedPhase(scriptedOf({ startedAt: 0 }), 1000, library)).toBe('ended');
    });

    it('a timed loop without freeze ends when the timer runs out', () => {
      expect(scriptedPhase(scriptedOf({ loop: true, startedAt: 0, time: 300 }), 300, new MockController())).toBe(
        'ended',
      );
    });
  });

  describe('positive cases', () => {
    it('an untimed loop plays forever', () => {
      expect(scriptedPhase(scriptedOf({ loop: true, startedAt: 0 }), 1e9, new MockController())).toBe('playing');
    });

    it('freeze holds once the clip or timer is over', () => {
      const library = new MockController();
      expect(scriptedPhase(scriptedOf({ freeze: true, startedAt: 0 }), 1000, library)).toBe('held');
      expect(scriptedPhase(scriptedOf({ freeze: true, loop: true, startedAt: 0, time: 10 }), 10, library)).toBe('held');
    });
  });
});

describe('recoilKickOf', () => {
  describe('negative cases', () => {
    it('no shot stamped (or one from the future) kicks nothing', () => {
      expect(recoilKickOf(null, 1000)).toBe(0);
      expect(recoilKickOf(1100, 1000)).toBe(0);
    });

    it('the kick is over at RECOIL_MS (and never negative)', () => {
      expect(recoilKickOf(1000, 1000 + RECOIL_MS)).toBe(0);
      expect(recoilKickOf(1000, 99_000)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('full kick at the shot, quadratic decay inside the window', () => {
      expect(recoilKickOf(1000, 1000)).toBe(1);
      expect(recoilKickOf(1000, 1045)).toBeCloseTo(0.5625);
      expect(recoilKickOf(1000, 1090)).toBeCloseTo(0.25);
    });
  });
});

describe('RemotePedRig recoil (packet 206)', () => {
  describe('negative cases', () => {
    it('a controller without the optional hook ignores shots entirely', () => {
      const rig = new RemotePedRig(bareController());

      expect(() => rig.applyRecoil(1000)).not.toThrow();
      expect(rig.apply(IDLE_POSE, 1000, 0.016).source).toBe('locomotion');
    });

    it('an unchanged pose writes exactly one play/speed/update per frame and no recoil at rest', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);
      rig.apply(IDLE_POSE, 1000, 0.016);
      rig.apply(IDLE_POSE, 1016, 0.016);
      rig.apply(IDLE_POSE, 1032, 0.016);

      expect(controller.plays).toHaveLength(3);
      expect(controller.speeds).toHaveLength(3);
      expect(controller.updates).toHaveLength(3);
      expect(controller.kicks).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('a shot kicks the controller and writes one final 0 to restore the pose', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      rig.applyRecoil(1000);
      rig.apply(IDLE_POSE, 1000, 0.016); // kick 1
      rig.apply(IDLE_POSE, 1045, 0.016); // 0.5625
      rig.apply(IDLE_POSE, 1090, 0.016); // 0.25
      rig.apply(IDLE_POSE, 1180, 0.016); // expired: the restoring 0
      rig.apply(IDLE_POSE, 1216, 0.016); // rest: no further write
      rig.apply(IDLE_POSE, 1232, 0.016);

      expect(controller.kicks).toEqual([1, 0.5625, 0.25, 0]);
    });

    it('the kick overlays the state machine (aim holds while the body rocks)', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      rig.applyRecoil(2000);
      const decision = rig.apply({ ...IDLE_POSE, aiming: true }, 2000, 0.016);

      expect(decision.source).toBe('aim');
      expect(controller.kicks).toEqual([1]);
    });

    it('a second shot re-stamps the kick (full-auto keeps the body working)', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      rig.applyRecoil(1000);
      rig.apply(IDLE_POSE, 1090, 0.016); // decayed to 0.25
      rig.applyRecoil(1100); // a fresh round mid-decay
      rig.apply(IDLE_POSE, 1100, 0.016);

      expect(controller.kicks).toEqual([0.25, 1]);
    });

    it('dispose forgets the stamp (a reused rig kicks nothing until a new shot)', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      rig.applyRecoil(1000);
      rig.apply(IDLE_POSE, 1000, 0.016);
      rig.dispose();
      rig.apply(IDLE_POSE, 1016, 0.016);

      expect(controller.kicks).toEqual([1]);
    });
  });
});

describe('RemotePedRig', () => {
  beforeEach(() => {
    resetReportedAnimations();
  });

  describe('negative cases', () => {
    it('ignores an animation from an unpacked library and reports it once per library, process-wide', () => {
      const warnings: string[] = [];
      const controller = new MockController();
      const rig = new RemotePedRig(controller, { warn: (message) => warnings.push(message) });
      const other = new RemotePedRig(new MockController(), { warn: (message) => warnings.push(message) });

      expect(rig.applyScripted(animationOf({ lib: 'DANCING', name: 'DAN_Down_A' }), 1000)).toBe(false);
      expect(other.applyScripted(animationOf({ lib: 'dancing', name: 'DAN_Loop_A' }), 1000)).toBe(false);
      expect(rig.applyScripted(animationOf({ lib: 'SMOKING', name: 'M_smklean_loop' }), 1000)).toBe(false);
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain('DANCING');
      expect(warnings[1]).toContain('SMOKING');

      expect(rig.apply({ ...IDLE_POSE, speed: 2 }, 1000, 0.016)).toMatchObject({
        clip: RIG_CLIPS.walk,
        source: 'locomotion',
      });
    });

    it('ignores an unknown PED clip (reported once) and keeps the pose-driven clip', () => {
      const warnings: string[] = [];
      const rig = new RemotePedRig(new MockController(), { warn: (message) => warnings.push(message) });

      expect(rig.applyScripted(animationOf({ name: 'NOPE' }), 1000)).toBe(false);
      expect(rig.applyScripted(animationOf({ name: 'nope' }), 1000)).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(rig.apply(IDLE_POSE, 1000, 0.016).source).toBe('locomotion');
    });

    it('a death ends the scripted clip (a respawn comes back to locomotion, not the animation)', () => {
      const rig = new RemotePedRig(new MockController());
      rig.applyScripted(animationOf({ loop: true }), 1000);
      expect(rig.apply(IDLE_POSE, 1000, 0.016).source).toBe('scripted');

      expect(rig.apply({ ...IDLE_POSE, dead: true }, 1100, 0.016).source).toBe('dead');
      expect(rig.apply(IDLE_POSE, 5000, 0.016).source).toBe('locomotion');
    });

    it('reports what it cannot play so the entity keeps its procedural stand-ins', () => {
      const rig = new RemotePedRig(libraryWithout(RIG_CLIPS.dead, 'handsup'));

      expect(rig.supportsDeath()).toBe(false);
      expect(rig.supportsSpecialAction(10)).toBe(false);
      expect(rig.supportsSpecialAction(24)).toBe(false);
      expect(rig.supportsSpecialAction(0)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('plays the decided clip, scales the speed and ticks the controller every frame', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      expect(rig.decisionOf()).toBeNull();
      const decision = rig.apply({ ...IDLE_POSE, speed: 2.28 }, 1000, 0.016);
      rig.apply({ ...IDLE_POSE, speed: 2.28 }, 1016, 0.016);

      expect(decision).toMatchObject({ clip: RIG_CLIPS.walk, fade: 0.12, loop: true, source: 'locomotion' });
      expect(decision.speed).toBeCloseTo(1.5);
      expect(rig.decisionOf()).toEqual(decision);
      expect(controller.plays).toEqual([
        { fade: 0.12, loop: true, name: RIG_CLIPS.walk },
        { fade: 0.12, loop: true, name: RIG_CLIPS.walk },
      ]);
      expect(controller.speeds).toHaveLength(2);
      expect(controller.speeds[1]).toBeCloseTo(1.5);
      expect(controller.updates).toEqual([0.016, 0.016]);
      expect(rig.supportsDeath()).toBe(true);
      expect(rig.supportsSpecialAction(10)).toBe(true);
      expect(rig.supportsSpecialAction(11)).toBe(true);
    });

    it('a scripted one-shot plays through and hands back to locomotion; clear ends it early', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      expect(rig.applyScripted(animationOf(), 1000)).toBe(true);
      expect(rig.apply({ ...IDLE_POSE, speed: 5 }, 1000, 0.016)).toMatchObject({
        clip: 'handsup',
        loop: false,
        source: 'scripted',
      });
      expect(rig.apply({ ...IDLE_POSE, speed: 5 }, 1999, 0.016).source).toBe('scripted');
      expect(rig.apply({ ...IDLE_POSE, speed: 5 }, 2000, 0.016)).toMatchObject({
        clip: RIG_CLIPS.run,
        source: 'locomotion',
      });

      rig.applyScripted(animationOf({ loop: true }), 3000);
      expect(rig.apply(IDLE_POSE, 3000, 0.016).source).toBe('scripted');
      rig.clearScripted();
      expect(rig.apply(IDLE_POSE, 3016, 0.016).source).toBe('locomotion');
      expect(controller.played()).toEqual(['handsup', 'handsup', 'run_civi', 'handsup', 'idle_stance']);
    });

    it('a frozen scripted clip holds its last frame (speed 0) until cleared', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);
      rig.applyScripted(animationOf({ freeze: true, loop: true, time: 200 }), 1000);

      rig.apply(IDLE_POSE, 1000, 0.016);
      rig.apply(IDLE_POSE, 1200, 0.016);
      expect(controller.speeds).toEqual([1, 0]);
      rig.clearScripted();
      expect(rig.apply(IDLE_POSE, 1216, 0.016)).toMatchObject({ clip: RIG_CLIPS.idle, speed: 1 });
    });

    it('times a special action intro from the tick its id first appeared and restarts it on a change', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      rig.apply({ ...IDLE_POSE, specialAction: 11 }, 1000, 0.016);
      rig.apply({ ...IDLE_POSE, specialAction: 11 }, 1999, 0.016);
      rig.apply({ ...IDLE_POSE, specialAction: 11 }, 2000, 0.016);
      rig.apply({ ...IDLE_POSE, specialAction: 0 }, 2100, 0.016);
      rig.apply({ ...IDLE_POSE, specialAction: 11 }, 2200, 0.016); // a fresh cellphone: the intro again

      expect(controller.played()).toEqual(['phone_in', 'phone_in', 'phone_talk', 'idle_stance', 'phone_in']);
    });

    it('an enter announcement plays the get-in clip once from its arrival, then idles until seated', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);

      rig.apply({ ...IDLE_POSE, enteringVehicle: true }, 1000, 0.016);
      rig.apply({ ...IDLE_POSE, enteringVehicle: true }, 2199, 0.016);
      rig.apply({ ...IDLE_POSE, enteringVehicle: true }, 2200, 0.016);
      rig.apply({ ...IDLE_POSE, enteringVehicle: false, seated: 'driver' }, 2300, 0.016);
      rig.apply({ ...IDLE_POSE, enteringVehicle: true }, 2400, 0.016); // a new announcement restarts the clock

      expect(controller.played()).toEqual([
        'car_getin_lhs',
        'car_getin_lhs',
        'idle_stance',
        'car_sit',
        'car_getin_lhs',
      ]);
    });

    it('dispose tears the controller down and forgets the state', () => {
      const controller = new MockController();
      const rig = new RemotePedRig(controller);
      rig.applyScripted(animationOf({ loop: true }), 1000);
      rig.apply(IDLE_POSE, 1000, 0.016);

      rig.dispose();
      expect(controller.disposed).toBe(true);
      expect(rig.decisionOf()).toBeNull();
    });

    it('tracks its rig clock and root, and stays in the live-rig registry until disposed (the browser diagnostic)', () => {
      const root = new Object3D();
      const rig = new RemotePedRig(new MockController(), { root });

      expect(rig.rootOf()).toBe(root);
      expect(rig.clockMs()).toBe(0);
      expect(liveRemoteRigsOf()).toContain(rig);
      rig.apply(IDLE_POSE, 1234, 0.016);
      rig.apply(IDLE_POSE, 1250, 0.016);
      expect(rig.clockMs()).toBe(1250); // advancing: the snapshot's rigClockMs proves the mixer is driven

      rig.dispose();
      expect(liveRemoteRigsOf()).not.toContain(rig);
    });
  });
});

describe('foot-sync victim reaction ids (melee-reactions-native 2026-10-28)', () => {
  // The watcher's exact reaction clip set (weapons/victim-melee.ts `victimMeleeReaction`), with the
  // table ids verified against animation-index-data.ts: hita_1..3 = 1170/1171/1172 (the front
  // flinches) and ko_skid_back/front + ko_spin_l/r = 1208/1209/1210/1211 (the KO staggers).
  const REACTION_IDS: readonly [number, string][] = [
    [1170, 'hita_1'],
    [1171, 'hita_2'],
    [1172, 'hita_3'],
    [1208, 'ko_skid_back'],
    [1209, 'ko_skid_front'],
    [1210, 'ko_spin_l'],
    [1211, 'ko_spin_r'],
  ];
  /** The PED combat clips the admitted id route needs on the controller. */
  const COMBAT_CLIPS: ReadonlyMap<string, number> = new Map([
    ['fighta_1', 0.6],
    ...REACTION_IDS.map(([, clip]) => [clip, 1] as const),
  ]);

  beforeEach(() => {
    resetReportedAnimations();
  });

  function combatController(): MockController {
    return new MockController(new Map([...FULL_LIBRARY, ...COMBAT_CLIPS]));
  }

  /** The id channel is store-gated; a store that can never load anything suffices for PED ids. */
  function combatRig(controller: RigController): RemotePedRig {
    return new RemotePedRig(controller, {
      libraries: createAnimationLibraryStore({
        hasLibrary: (): boolean => false,
        loadAnimations: () => Promise.resolve(new Map()),
      }),
    });
  }

  describe('negative cases', () => {
    it.each([
      [1173, 'HIT_BACK'],
      [1177, 'HIT_L'],
      [1189, 'IDLE_STANCE'],
      [1205, 'KO_SHOT_FACE'],
      [1206, 'KO_SHOT_FRONT'],
    ])('a PED id in the reaction window that is no reaction stays ignored (%i %s)', (id) => {
      const controller = combatController();
      const rig = combatRig(controller);

      rig.setAnimationId(id, 0);

      expect(rig.apply(IDLE_POSE, 10, 0.016).source).toBe('locomotion');
      expect(rig.poseAnimationState().id).toBe('ignored');
    });

    it.each([1813, 65_535, -5])('an out-of-range id %i is ignored, not a clip', (id) => {
      const controller = combatController();
      const rig = combatRig(controller);

      rig.setAnimationId(id, 0);

      expect(rig.apply(IDLE_POSE, 10, 0.016).source).toBe('locomotion');
      expect(rig.poseAnimationState().id).toBe('ignored');
    });

    it('a reaction id does nothing without a library store (the id channel stays store-gated)', () => {
      const controller = combatController();
      const rig = new RemotePedRig(controller);

      rig.setAnimationId(1170, 0);

      expect(rig.apply(IDLE_POSE, 10, 0.016).source).toBe('locomotion');
      expect(rig.poseAnimationState()).toEqual({ animationId: 0, id: 'none', special: 'none' });
    });

    it('a death ends the reaction like every id clip (the standard get-up chain takes over)', () => {
      const controller = combatController();
      const rig = combatRig(controller);
      rig.setAnimationId(1209, 0);
      expect(rig.apply(IDLE_POSE, 10, 0.016).source).toBe('animation');

      expect(rig.apply({ ...IDLE_POSE, dead: true }, 20, 0.016).source).toBe('dead');
      expect(rig.apply(IDLE_POSE, 30, 0.016).source).toBe('locomotion');
      expect(rig.poseAnimationState()).toEqual({ animationId: 0, id: 'none', special: 'none' });
    });
  });

  describe('positive cases', () => {
    it.each(REACTION_IDS)('reaction id %i plays its PED clip %s over locomotion', (id, clip) => {
      const controller = combatController();
      const rig = combatRig(controller);

      rig.setAnimationId(id, 0);

      expect(rig.apply(IDLE_POSE, 10, 0.016)).toMatchObject({ clip, loop: true, source: 'animation', speed: 1 });
      expect(rig.poseAnimationState()).toEqual({ animationId: id, id: 'playing', special: 'none' });
    });

    it('the accepted fight route still works beside the reaction admission (1136 → fighta_1)', () => {
      const controller = combatController();
      const rig = combatRig(controller);

      rig.setAnimationId(1136, 0);

      expect(rig.apply(IDLE_POSE, 10, 0.016)).toMatchObject({ clip: 'fighta_1', source: 'animation' });
      expect(rig.poseAnimationState()).toEqual({ animationId: 1136, id: 'playing', special: 'none' });
    });

    it('the relayed 0 after the sender presentation expires ends the reaction (back to locomotion)', () => {
      const controller = combatController();
      const rig = combatRig(controller);
      rig.setAnimationId(1170, 0);
      expect(rig.apply(IDLE_POSE, 10, 0.016).source).toBe('animation');

      rig.setAnimationId(0, 20);

      expect(rig.apply(IDLE_POSE, 30, 0.016).source).toBe('locomotion');
      expect(rig.poseAnimationState()).toEqual({ animationId: 0, id: 'none', special: 'none' });
    });
  });
});
