import type { InputState } from '../input/input-state';

export interface DriverInput {
  enabled: boolean;
  exit: boolean;
  handbrake: boolean;
  horn: boolean;
  lean: number;
  steerInput: number;
  throttle: number;
}

export interface DriverInputContext {
  /** Health/engine eligibility is separate from the rider's permission to use controls. */
  canDrive: boolean;
  canLean: boolean;
  /** Actual driver role, independent of propulsion/health permission. */
  driver: boolean;
  enabled: boolean;
  seated: boolean;
}

type Control = 'exit' | 'handbrake' | 'horn' | 'leanBack' | 'leanForward' | 'steer' | 'throttle';

/** Shared rider intent for physics and native sync; disabled held input must return to neutral. */
export class DriverInputPolicy {
  private readonly blocked = new Map<Control, number>();

  read(input: InputState, context: DriverInputContext): DriverInput {
    const move = input.move();
    const throttle = this.control('throttle', axis(move.y), context.enabled);
    const steerInput = this.control('steer', axis(move.x), context.enabled);
    const leanForward = this.control('leanForward', Number(input.isActive('leanForward')), context.enabled);
    const leanBack = this.control('leanBack', Number(input.isActive('leanBack')), context.enabled);
    const handbrake = this.control('handbrake', Number(input.isActive('jump')), context.enabled) !== 0;
    const horn =
      this.control('horn', Number(input.isActive('horn')), context.enabled && context.driver && context.seated) !== 0;
    const exit = this.control('exit', Number(input.isActive('enterExit')), context.enabled) !== 0;
    const driving = context.enabled && context.driver && context.canDrive && context.seated;

    return {
      enabled: context.enabled,
      exit,
      handbrake: driving && handbrake,
      horn,
      lean: driving && context.canLean ? leanForward - leanBack : 0,
      steerInput: driving ? steerInput : 0,
      throttle: driving ? throttle : 0,
    };
  }

  private control(name: Control, value: number, enabled: boolean): number {
    const direction = Math.sign(value);
    if (direction === 0 || this.blocked.get(name) !== direction) this.blocked.delete(name);
    if (!enabled && direction !== 0) this.blocked.set(name, direction);

    return enabled && !this.blocked.has(name) ? value : 0;
  }
}

function axis(value: number): number {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}
