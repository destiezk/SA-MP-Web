import type { PlayerEffect, WorldStateEvent } from '@samp-web/client/samp-session.js';

import { DrunkState } from './drunk-level';
import { WidescreenState } from './widescreen';

/** The facade's connection state (`MpConnection.status().connection`). */
export type ScriptEffectsConnection = 'closed' | 'connecting' | 'online';

/**
 * The local view's server-script effects (RPC 111 widescreen, RPC 35 drunk level) and the rules that clear them.
 * The session clears them itself on RPC 40 (gamemode reload, see SampSession.resetScriptEffects) and emits the
 * resulting events, so a reload needs no rule here; this class covers the connection ending.
 */
export class ScriptEffects {
  readonly drunk = new DrunkState();
  readonly widescreen = new WidescreenState();

  applyPlayerEffect(effect: Readonly<PlayerEffect>): void {
    if (effect.kind === 'drunkLevel') this.drunk.set(effect.level);
  }

  applyWorldState(state: Readonly<WorldStateEvent>): void {
    if (state.kind === 'widescreen') this.widescreen.set(state.enabled);
  }

  /** Forget everything (a connection that dropped or restarted). */
  reset(): void {
    this.widescreen.reset();
    this.drunk.reset();
  }

  snapshot(): Readonly<{ drunkLevel: number; widescreen: boolean }> {
    return { drunkLevel: this.drunk.level(), widescreen: this.widescreen.enabled() };
  }

  /**
   * Call every frame. Level-triggered: whenever the connection is closed the effects are cleared, even if the
   * frame loop never saw it online (an effect that raced ahead of the status, then a close). `connecting` is left
   * alone on purpose: an effect arriving then belongs to the new session and would be lost for good (the server
   * never repeats it).
   */
  syncConnection(connection: ScriptEffectsConnection): void {
    if (connection === 'closed') this.reset();
  }
}
