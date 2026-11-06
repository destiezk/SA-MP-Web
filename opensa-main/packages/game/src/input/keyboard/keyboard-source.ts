import type { ControlsConfig } from '../../interfaces/config.interface';
import type { Action, InputState, LookDelta, MoveVector } from '../input-state';
import type { KeyboardInput } from './keyboard';

/** Enter/exit-vehicle key — not part of the remappable movement bindings yet (was a constant in the system). */
const ENTER_VEHICLE_KEY = 'Enter';

/** Weapon-key fallbacks (used when {@link ControlsConfig} has no binding): hold Z to aim, L-Ctrl to fire. */
const AIM_FALLBACK_KEY = 'KeyZ';
const FIRE_FALLBACK_KEY = 'ControlLeft';
const RELOAD_FALLBACK_KEY = 'KeyR';
/** CControllerConfigManager::InitDefaultControlConfiguration (native VEHICLE_HORN). */
const HORN_FALLBACK_KEYS: readonly string[] = ['CapsLock', 'KeyH'];
/** Native PED_CYCLE_WEAPON_RIGHT / LEFT defaults (ControllerConfigManager): E = next, Q = previous. The mouse wheel
 * (native wheel down / up) is not a weapon source here: it already feeds camera zoom. */
const NEXT_WEAPON_FALLBACK_KEY = 'KeyE';
const PREV_WEAPON_FALLBACK_KEY = 'KeyQ';

/**
 * Translates held keyboard keys into the device-agnostic {@link InputState} the game reads. The key-code
 * bindings ({@link ControlsConfig}) live here, in the source, instead of being baked into the systems —
 * so a touch / gamepad source can produce the same signals (plan 055).
 */
export class KeyboardSource implements InputState {
  constructor(
    private readonly keyboard: KeyboardInput,
    private readonly controls: ControlsConfig,
  ) {}

  /** A keyboard has no look axis. */
  consumeLook(): LookDelta {
    return { x: 0, y: 0 };
  }

  /** A keyboard has no zoom axis. */
  consumeZoom(): number {
    return 0;
  }

  isActive(action: Action): boolean {
    switch (action) {
      case 'aim':
        return this.keyboard.isDown(this.controls.aim ?? AIM_FALLBACK_KEY);
      case 'crouch':
        return this.keyboard.isDown(this.controls.crouch ?? 'KeyC');
      case 'dive':
        return this.keyboard.isDown(this.controls.dive ?? 'KeyX');
      case 'enterExit':
        return this.keyboard.isDown(ENTER_VEHICLE_KEY);
      case 'fire':
        return this.keyboard.isDown(this.controls.fire ?? FIRE_FALLBACK_KEY);
      case 'horn':
        return this.controls.horn !== undefined
          ? this.keyboard.isDown(this.controls.horn)
          : HORN_FALLBACK_KEYS.some((code) => this.keyboard.isDown(code));
      case 'jump':
        return this.keyboard.isDown(this.controls.jump);
      case 'leanBack':
        return this.keyboard.isDown(this.controls.leanBack ?? 'ArrowDown');
      case 'leanForward':
        return this.keyboard.isDown(this.controls.leanForward ?? 'ArrowUp');
      case 'nextWeapon':
        return this.keyboard.isDown(this.controls.nextWeapon ?? NEXT_WEAPON_FALLBACK_KEY);
      case 'prevWeapon':
        return this.keyboard.isDown(PREV_WEAPON_FALLBACK_KEY);
      case 'reload':
        return this.keyboard.isDown(this.controls.reload ?? RELOAD_FALLBACK_KEY);
      case 'run':
        return this.controls.run !== undefined && this.keyboard.isDown(this.controls.run);
    }
  }

  move(): MoveVector {
    return {
      x: this.axis(this.controls.right, this.controls.left),
      y: this.axis(this.controls.forward, this.controls.back),
    };
  }

  setAvailable(available: boolean): void {
    this.keyboard.setAvailable?.(available);
  }

  stop(): void {
    this.keyboard.stop?.();
  }

  private axis(positive: string, negative: string): number {
    return (this.keyboard.isDown(positive) ? 1 : 0) - (this.keyboard.isDown(negative) ? 1 : 0);
  }
}
