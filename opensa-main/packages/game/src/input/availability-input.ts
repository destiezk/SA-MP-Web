import type { Action, InputState, LookDelta, MoveVector } from './input-state';

const ACTIONS: Record<Action, true> = {
  aim: true,
  crouch: true,
  dive: true,
  enterExit: true,
  fire: true,
  horn: true,
  jump: true,
  leanBack: true,
  leanForward: true,
  nextWeapon: true,
  prevWeapon: true,
  reload: true,
  run: true,
};

/** DOM-free input gate. The host supplies availability; each held semantic control
 * must return to neutral after suspension before it can activate again.
 */
export class AvailabilityInput implements InputState {
  private available = true;
  private readonly blockedActions = new Set<Action>();
  private readonly blockedMove: MoveVector = { x: 0, y: 0 };

  constructor(private readonly source: InputState) {}

  consumeLook(): LookDelta {
    const delta = this.source.consumeLook();

    return this.available ? delta : { x: 0, y: 0 };
  }

  consumeZoom(): number {
    const delta = this.source.consumeZoom();

    return this.available ? delta : 0;
  }

  isActive(action: Action): boolean {
    const held = this.source.isActive(action);
    if (!held) this.blockedActions.delete(action);
    else if (!this.available) this.blockedActions.add(action);

    return this.available && held && !this.blockedActions.has(action);
  }

  isAvailable(): boolean {
    return this.available;
  }

  move(): MoveVector {
    const move = this.source.move();

    return { x: this.axis('x', move.x), y: this.axis('y', move.y) };
  }

  /** Host source-release callbacks can observe neutral input between renderer frames. */
  observeReleases(): void {
    for (const action of Object.keys(ACTIONS) as Action[]) this.isActive(action);
    this.move();
  }

  /** Call before resetting raw sources and before publishing neutral network intent.
   * Resume also samples held controls: no renderer tick is required while unavailable.
   */
  setAvailable(available: boolean): boolean {
    if (this.available === available) return false;
    for (const action of Object.keys(ACTIONS) as Action[]) {
      if (this.source.isActive(action)) this.blockedActions.add(action);
    }
    const move = this.source.move();
    if (Number.isFinite(move.x) && move.x !== 0) this.blockedMove.x = Math.sign(move.x);
    if (Number.isFinite(move.y) && move.y !== 0) this.blockedMove.y = Math.sign(move.y);
    this.source.consumeLook();
    this.source.consumeZoom();
    this.available = available;

    return true;
  }

  private axis(name: 'x' | 'y', raw: number): number {
    const value = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const direction = Math.sign(value);
    if (direction === 0 || direction !== this.blockedMove[name]) this.blockedMove[name] = 0;
    if (!this.available && direction !== 0) this.blockedMove[name] = direction;

    return this.available && this.blockedMove[name] === 0 ? value : 0;
  }
}
