import type { WeaponInfo } from './weapon-info';

import { resolveWeaponAnimationGroup } from './weapon-animation-mapping';

export interface WeaponAnimationInput {
  acceptedShotSequence: number;
  aiming: boolean;
  /** Actual active duck task, not the raw input key. */
  crouching?: boolean;
  enabled: boolean;
  /** Optional native Z-up facing yaw supplied by the actual aim camera. */
  facing?: number;
  info: null | WeaponInfo;
  lastAcceptedShotMs: null | number;
  /**
   * An in-flight melee swing (the first melee slice) overriding the gun/idle
   * pose with the swing clip scrubbed from its start: present only while the
   * swing is live, so an omitted field is the exact previous behavior.
   */
  melee?: { clip: string; startedAtMs: number };
  nowMs: number;
  reloadDurationMs: number;
  reloading: boolean;
  reloadRemainingMs: number;
  weaponName: null | string;
}
export interface WeaponAnimationSnapshot {
  bank: null | string;
  clip: null | string;
  crouching: boolean;
  loaded: boolean;
  mode: 'aim' | 'fire' | 'idle' | 'missing' | 'reload';
  shotSequence: number;
  time: number;
}
const IDLE: WeaponAnimationSnapshot = {
  bank: null,
  clip: null,
  crouching: false,
  loaded: false,
  mode: 'idle',
  shotSequence: 0,
  time: 0,
};

/** Visual clock only. Accepted gameplay shots and existing reload deadlines are authoritative. */
export class WeaponAnimationPresentation {
  private current: WeaponAnimationSnapshot = { ...IDLE };
  private fireStartedAt: null | number = null;
  private key: null | string = null;
  private sequence = 0;

  markUnavailable(): void {
    this.current = { ...this.current, loaded: false, mode: 'missing' };
  }

  snapshot(): WeaponAnimationSnapshot {
    return { ...this.current };
  }

  update(
    input: null | WeaponAnimationInput,
    durationOf: (clip: string) => number,
    suspended = false,
  ): WeaponAnimationSnapshot {
    const priorSequence = this.sequence;
    if (input && Number.isFinite(input.acceptedShotSequence)) this.sequence = input.acceptedShotSequence;
    // A live melee swing owns the pose channel (upper body over locomotion, the
    // secondary-attack shape); an RPC-scripted channel suspends it as usual.
    if (input && !suspended && input.melee !== undefined) {
      const melee = this.meleeSnapshot(input.melee, input.nowMs, !!input.crouching, durationOf);
      if (melee !== null) {
        return melee;
      }
    }
    if (!canPresent(input, suspended)) {
      this.key = null;
      this.fireStartedAt = null;
      this.current = { ...IDLE, shotSequence: this.sequence };

      return this.snapshot();
    }
    const mapping = resolveWeaponAnimationGroup(input.info.animGroup);
    if (!mapping) {
      this.key = null;
      this.current = { ...IDLE, mode: 'missing', shotSequence: this.sequence };

      return this.snapshot();
    }
    // CTaskSimpleUseGun::StartAnim (0x624F30) selects both crouch associations with this flag.
    const crouching = !!input.crouching && (input.info.flags & 0x2000) !== 0;
    this.updateShotClock(input, priorSequence, crouching);
    const fireClip = crouching ? mapping.crouchFire : mapping.fire;
    const reloadClip = crouching ? mapping.crouchReload : mapping.reload;
    const fireDuration = clipDuration(fireClip, durationOf);
    const validFire = fireDuration > 0;
    const timeline = fireTimeline(input.info, fireDuration, crouching);
    if (!timeline || !fireClip) {
      this.current = {
        bank: mapping.bank,
        clip: fireClip,
        crouching,
        loaded: false,
        mode: 'missing',
        shotSequence: this.sequence,
        time: 0,
      };

      return this.snapshot();
    }
    const { end, fireAt, start } = timeline;
    const elapsed = this.fireStartedAt === null ? Infinity : (input.nowMs - this.fireStartedAt) / 1000;
    let clip: null | string = null;
    let mode: WeaponAnimationSnapshot['mode'] = 'idle';
    let time = 0;
    if (validFire && elapsed >= 0 && elapsed < end - fireAt) {
      clip = fireClip;
      mode = 'fire';
      time = fireAt + elapsed;
    } else if (input.reloading && reloadClip) {
      clip = reloadClip;
      mode = 'reload';
      time = clipDuration(reloadClip, durationOf) * reloadCycleProgress(input);
      this.fireStartedAt = null;
    } else if (input.aiming) {
      clip = fireClip;
      mode = 'aim';
      time = start;
    }
    const loaded = clipDuration(clip, durationOf) > 0;
    this.current = {
      bank: mapping.bank,
      clip,
      crouching,
      loaded,
      mode: clip && !loaded ? 'missing' : mode,
      shotSequence: this.sequence,
      time,
    };

    return this.snapshot();
  }

  /** The in-flight swing's pose (the clip scrubbed from its start); null when it presents nothing. */
  private meleeSnapshot(
    melee: { clip: string; startedAtMs: number },
    nowMs: number,
    crouching: boolean,
    durationOf: (clip: string) => number,
  ): null | WeaponAnimationSnapshot {
    const duration = clipDuration(melee.clip, durationOf);
    const elapsed = (nowMs - melee.startedAtMs) / 1000;
    if (duration <= 0 || elapsed < 0 || !Number.isFinite(nowMs)) {
      return null;
    }
    this.current = {
      bank: null,
      clip: melee.clip,
      crouching,
      loaded: true,
      mode: 'fire',
      shotSequence: this.sequence,
      time: Math.min(duration, elapsed),
    };

    return this.snapshot();
  }

  private updateShotClock(
    input: WeaponAnimationInput & { info: WeaponInfo },
    priorSequence: number,
    crouching: boolean,
  ): void {
    const key = `${input.weaponName}:${input.info.animGroup}:${crouching}`;
    if (this.key !== key) {
      this.key = key;
      this.fireStartedAt = null;
    }
    if (
      this.sequence !== priorSequence &&
      input.lastAcceptedShotMs !== null &&
      Number.isFinite(input.lastAcceptedShotMs)
    ) {
      this.fireStartedAt = input.lastAcceptedShotMs;
    }
  }
}

function canPresent(
  input: null | WeaponAnimationInput,
  suspended: boolean,
): input is WeaponAnimationInput & { info: WeaponInfo; weaponName: string } {
  return !!input && input.enabled && !suspended && !!input.info && !!input.weaponName && Number.isFinite(input.nowMs);
}

function clipDuration(clip: null | string, durationOf: (clip: string) => number): number {
  const duration = clip ? durationOf(clip) : 0;

  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function fireTimeline(
  info: WeaponInfo,
  duration: number,
  crouching: boolean,
): null | { end: number; fireAt: number; start: number } {
  const timings = crouching
    ? [info.crouchLoopStartSeconds, info.crouchLoopEndSeconds, info.crouchFireSeconds]
    : [info.loopStartSeconds, info.loopEndSeconds, info.fireSeconds];
  if (!timings.every(Number.isFinite)) return null;
  const start = Math.max(0, Math.min(duration, timings[0]));
  const end = Math.max(start, Math.min(duration, timings[1]));

  return { end, fireAt: Math.max(start, Math.min(end, timings[2])), start };
}

function reloadCycleProgress(input: WeaponAnimationInput): number {
  const progress =
    Number.isFinite(input.reloadDurationMs) && Number.isFinite(input.reloadRemainingMs) && input.reloadDurationMs > 0
      ? 1 - input.reloadRemainingMs / input.reloadDurationMs
      : 0;
  const bounded = Math.max(0, Math.min(1, progress));
  // StartAnim + FinishGunAnimCB repeat the reload association once for each native twin hand.
  const cycles = input.info && (input.info.flags & 0x800) !== 0 ? 2 : 1;

  return bounded === 1 ? 1 : (bounded * cycles) % 1;
}
