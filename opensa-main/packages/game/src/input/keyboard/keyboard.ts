/** Minimal read interface a system needs: is a key (by `KeyboardEvent.code`) held. */
export interface KeyboardInput {
  isDown(code: string): boolean;
  setAvailable?(available: boolean): void;
  stop?(): void;
}

/**
 * Tracks which keys are held, by `KeyboardEvent.code`, from window events.
 * Systems read it through {@link KeyboardInput} so they can be unit-tested with
 * a stub (no DOM).
 */
export class Keyboard implements KeyboardInput {
  private available = true;
  private readonly blocked = new Set<string>();
  private readonly pressed = new Set<string>();

  isDown(code: string): boolean {
    return this.pressed.has(code);
  }

  setAvailable(available: boolean): void {
    if (!available) {
      for (const code of this.pressed) this.blocked.add(code);
      this.pressed.clear();
    }
    this.available = available;
  }

  start(): void {
    window.addEventListener('keydown', this.onDown);
    // Focused chat/dialogs consume bubbling keyup, but must still release a previously held gameplay key.
    window.addEventListener('keyup', this.onUp, true);
  }

  stop(): void {
    window.removeEventListener('keydown', this.onDown);
    window.removeEventListener('keyup', this.onUp, true);
    this.pressed.clear();
    this.blocked.clear();
  }

  private readonly onDown = (event: KeyboardEvent): void => {
    if (!this.available) {
      this.blocked.add(event.code);

      return;
    }
    if (event.repeat && (!this.pressed.has(event.code) || this.blocked.has(event.code))) {
      this.blocked.add(event.code);

      return;
    }
    this.blocked.delete(event.code);
    this.pressed.add(event.code);
  };

  private readonly onUp = (event: KeyboardEvent): void => {
    this.pressed.delete(event.code);
    this.blocked.delete(event.code);
  };
}
