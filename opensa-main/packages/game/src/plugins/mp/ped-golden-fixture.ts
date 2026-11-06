import type { AnimationData } from '@samp-web/netcode/index.js';

import { Group } from 'three';

import { LocalScriptedAnimation } from './local-scripted-animation';
import {
  type ClipLibrary,
  RemotePedRig,
  resetReportedAnimations,
  type RigController,
  type ScriptedClip,
  scriptedClipOf,
} from './remote-ped-rig';
import { RemotePlayerEntity } from './remote-player';

/**
 * Fixture of the PED golden matrix: the inputs and the observation of every route a PED
 * `ApplyAnimation` takes (pure resolver, remote rig, local owner, remote entity). The expected
 * table lives in `ped-golden-matrix.test.ts` and was recorded from the code BEFORE the animation
 * library work, so the test pins "flag off / PED = byte-for-byte the same".
 */

/** Durations (seconds) of the clips the fixture library knows; anything else is 0 (unknown). */
const DURATIONS: ReadonlyMap<string, number> = new Map([
  ['car_sit', 1],
  ['handsup', 2],
  ['idle_stance', 1],
  ['idle_tired', 3],
  ['ko_shot_front', 2],
  ['walk_civi', 1],
  ['wave', 1.5],
]);

export interface GoldenInput {
  anim: AnimationData;
  nowMs: number;
}

export interface GoldenObservation {
  entityLate: null | { clip: string; source: string };
  entityLive: null | { clip: string; source: string };
  localApplied: boolean;
  localEnd: null | { clip: string; fade: number; held: boolean; loop: boolean };
  localPresentation: null | { clip: string; fade: number; held: boolean; loop: boolean };
  localSnapshot: unknown;
  resolved: null | ScriptedClip;
  rigApplied: boolean;
  rigEndSource: string;
  rigFirst: { clip: string; fade: number; loop: boolean; source: string; speed: number };
  warnings: string[];
}

function a(
  lib: string,
  name: string,
  delta: number,
  loop: boolean,
  freeze: boolean,
  time: number,
  nowMs = 5000,
): GoldenInput {
  return { anim: { delta, freeze, lib, lockX: false, lockY: true, loop, name, time }, nowMs };
}

/** 40 inputs: PED clips in every case/delta/loop/freeze/time shape, unknown clips, and non-PED libraries. */
export const GOLDEN_INPUTS: readonly GoldenInput[] = [
  a('PED', 'handsup', 4.1, true, false, 0),
  a('ped', 'handsup', 4.1, true, false, 0),
  a('Ped', 'HandsUp', 4.1, true, false, 0),
  a('PED', 'wave', 4.1, false, false, 0),
  a('PED', 'wave', 4.1, false, true, 0),
  a('PED', 'wave', 4.1, false, true, 400),
  a('PED', 'wave', 4.1, true, false, 1500),
  a('PED', 'wave', 4.1, true, true, 1500),
  a('PED', 'idle_tired', 4.1, true, false, 0),
  a('PED', 'IDLE_TIRED', 0, true, false, 0),
  a('PED', 'handsup', 0, true, false, 0),
  a('PED', 'handsup', 0, false, false, 0),
  a('PED', 'handsup', -1, true, false, 0),
  a('PED', 'handsup', -0.5, false, true, 250),
  a('PED', 'handsup', 0.01, true, false, 0),
  a('PED', 'handsup', 0.1, true, false, 0),
  a('PED', 'handsup', 0.2, true, false, 0),
  a('PED', 'handsup', 0.24, true, false, 0),
  a('PED', 'handsup', 0.25, true, false, 0),
  a('PED', 'handsup', 0.5, true, false, 0),
  a('PED', 'handsup', 0.99, true, false, 0),
  a('PED', 'handsup', 1, true, false, 0),
  a('PED', 'handsup', 1.01, true, false, 0),
  a('PED', 'handsup', 2, true, false, 0),
  a('PED', 'handsup', 20, true, false, 0),
  a('PED', 'handsup', 1000, false, true, 100),
  a('PED', 'handsup', Number.NaN, true, false, 0),
  a('PED', 'handsup', 4.1, true, false, 0, 0),
  a('PED', 'handsup', 4.1, true, false, 3_600_000, 123_456),
  a('PED', 'no_such_clip', 4.1, true, false, 0),
  a('PED', 'no_such_clip', 4.1, true, false, 0, 9000),
  a('PED', 'NO_SUCH_CLIP', 0, false, true, 5),
  a('PED', '', 4.1, true, false, 0),
  a('PED', 'null', 4.1, true, false, 0),
  a('PED', ' handsup', 4.1, true, false, 0),
  a('PEDX', 'handsup', 4.1, true, false, 0),
  a('DANCING', 'DAN_Down_A', 4.1, true, false, 0),
  a('DANCING', 'handsup', 4.1, true, false, 0),
  a('WOP', 'dance_loop', 4.1, true, false, 0),
  a('', 'handsup', 4.1, true, false, 0),
  a('CARRY', 'null', 4.1, false, false, 0),
  a('FAT', 'idle_tired', 4.1, true, false, 0),
];

const library: ClipLibrary = { duration: (name: string): number => DURATIONS.get(name) ?? 0 };

const IDLE_POSE = {
  aiming: false,
  dead: false,
  enteringVehicle: false,
  seated: null,
  specialAction: 0,
  speed: 0,
} as const;

/** Run one input through every PED route on freshly reset process state. */
export function observeGolden(input: GoldenInput): GoldenObservation {
  const { anim, nowMs } = input;
  const warnings: string[] = [];
  const warn = (message: string): void => {
    warnings.push(message);
  };
  resetReportedAnimations();
  const resolved = scriptedClipOf(anim, nowMs, library);

  resetReportedAnimations();
  const rig = new RemotePedRig(mockController(), { warn });
  const rigApplied = rig.applyScripted(anim, nowMs);
  const rigFirst = rig.apply(IDLE_POSE, nowMs + 1, 0.016);
  const rigEnd = rig.apply(IDLE_POSE, nowMs + 100_000_000, 0.016);
  rig.dispose();

  resetReportedAnimations();
  const owner = new LocalScriptedAnimation({ library, warn });
  const localApplied = owner.apply(anim, nowMs);
  const localPresentation = owner.presentation(nowMs + 1);
  const localSnapshot = owner.snapshot(nowMs + 1);
  const localEnd = owner.presentation(nowMs + 100_000_000);

  resetReportedAnimations();
  const live = new RemotePlayerEntity('live', null);
  const liveRig = new RemotePedRig(mockController(), { warn });
  live.attach(new Group(), liveRig);
  live.applyScriptedAnimation(anim, nowMs);
  live.update(nowMs + 1);

  resetReportedAnimations();
  const late = new RemotePlayerEntity('late', null);
  late.applyScriptedAnimation(anim, nowMs);
  const lateRig = new RemotePedRig(mockController(), { warn });
  late.attach(new Group(), lateRig);
  late.update(nowMs + 1);

  const observation: GoldenObservation = {
    entityLate: viewOf(lateRig),
    entityLive: viewOf(liveRig),
    localApplied,
    localEnd,
    localPresentation,
    localSnapshot,
    resolved,
    rigApplied,
    rigEndSource: rigEnd.source,
    rigFirst: {
      clip: rigFirst.clip,
      fade: rigFirst.fade,
      loop: rigFirst.loop,
      source: rigFirst.source,
      speed: rigFirst.speed,
    },
    warnings,
  };
  live.dispose();
  late.dispose();
  resetReportedAnimations();

  return observation;
}

function mockController(): RigController {
  return {
    duration: (name: string): number => library.duration(name.toLowerCase()),
    play: (): void => undefined,
    setSpeed: (): void => undefined,
    update: (): void => undefined,
  };
}

function viewOf(rig: null | RemotePedRig): null | { clip: string; source: string } {
  const decision = rig?.decisionOf() ?? null;

  return decision === null ? null : { clip: decision.clip, source: decision.source };
}
