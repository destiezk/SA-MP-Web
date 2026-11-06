import type { Action, InputState, LookDelta, MoveVector } from '../input-state';

const LEFT = 1;
const RIGHT = 2;

/** Canvas-owned pointer gestures. `buttons` also carries chord changes delivered as pointermove. */
export class MouseButtonsSource implements InputState {
  private available = true;
  private blocked = 0;
  private buttons = 0;
  private owned = false;

  constructor(private readonly target: HTMLElement) {}

  consumeLook(): LookDelta {
    return { x: 0, y: 0 };
  }

  consumeZoom(): number {
    return 0;
  }

  isActive(action: Action): boolean {
    return action === 'fire' ? (this.buttons & LEFT) !== 0 : action === 'aim' && (this.buttons & RIGHT) !== 0;
  }

  move(): MoveVector {
    return { x: 0, y: 0 };
  }

  setAvailable(available: boolean): void {
    if (!available) this.resetGesture();
    this.available = available;
  }

  start(): void {
    window.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove, true);
    window.addEventListener('pointerup', this.onPointerUp, true);
    window.addEventListener('pointercancel', this.onPointerCancel, true);
    window.addEventListener('blur', this.onBlur);
    this.target.addEventListener('contextmenu', this.onContextMenu);
  }

  stop(): void {
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove, true);
    window.removeEventListener('pointerup', this.onPointerUp, true);
    window.removeEventListener('pointercancel', this.onPointerCancel, true);
    window.removeEventListener('blur', this.onBlur);
    this.target.removeEventListener('contextmenu', this.onContextMenu);
    this.buttons = this.blocked = 0;
    this.owned = false;
  }

  private readonly onBlur = (event: FocusEvent): void => {
    if (event.target === window) this.resetGesture();
  };

  private readonly onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    this.buttons = this.blocked = 0;
    this.owned = false;
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    if (!this.available) {
      this.blocked |= event.buttons;

      return;
    }
    if (document.pointerLockElement !== this.target && event.target !== this.target) return;
    const changed = event.button === 0 ? LEFT : event.button === 2 ? RIGHT : 0;
    // On a newly owned gesture only the new down is fresh; other held buttons may originate outside the game.
    if (!this.owned) this.blocked |= event.buttons & ~changed;
    this.owned = true;
    // A real new button press can rearm that button; other buttons held across suspension remain blocked.
    this.blocked &= ~changed;
    this.reconcile(event.buttons);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    if (!this.available) {
      this.blocked = event.buttons;

      return;
    }
    if (this.owned) this.reconcile(event.buttons);
    else this.blocked &= event.buttons;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    this.blocked &= event.buttons;
    if (this.owned) this.reconcile(event.buttons);
  };

  private reconcile(mask: number): void {
    this.blocked &= mask;
    this.buttons = mask & ~this.blocked;
    if (mask === 0) this.owned = false;
  }

  private resetGesture(): void {
    this.blocked |= this.buttons;
    this.buttons = 0;
    this.owned = false;
  }
}
