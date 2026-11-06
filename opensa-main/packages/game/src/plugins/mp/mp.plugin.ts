import type { Plugin } from '../plugin';
import type { MpWorld } from './mp-world';

/**
 * Engine plugin that drives the {@link MpWorld} once per frame: pushes the
 * local player's pose into the SAMP session, drains remote updates into the
 * interpolated remote-player entities. The connection itself is owned by the
 * app layer (connect UI); the plugin only ticks the world.
 */
export class MpPlugin implements Plugin {
  readonly name = 'mp';

  constructor(private readonly world: MpWorld) {}

  dispose(): void {
    this.world.dispose();
  }

  /** Deliberately empty — the world holds no scene resources of its own; safe to register after `game.init()`. */
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- the Plugin lifecycle requires the hook
  install(): void {}

  update(): void {
    this.world.tick(performance.now());
  }
}
