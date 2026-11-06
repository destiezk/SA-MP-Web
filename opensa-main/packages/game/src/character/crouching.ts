/** Native ped.ifp root displacement / authored cycle duration (ANP3 uses 60 ticks/s). */
export const CROUCH_FORWARD_SPEED = 2.740234375 / (44 / 60);
export const CROUCH_BACKWARD_SPEED = 1.853515625;
export const CROUCH_IDLE_SPEED = 0.1;

export interface CrouchingSnapshot {
  active: boolean;
  eligible: boolean;
  reason: null | string;
}

/** An edge-triggered player duck task. Blocked input cannot queue a later crouch. */
export class CrouchingController {
  private active = false;
  private held = false;
  private state: CrouchingSnapshot = { active: false, eligible: false, reason: 'unavailable' };

  reset(held = false): void {
    this.active = false;
    this.held = held;
    this.state = { active: false, eligible: false, reason: 'reset' };
  }

  snapshot(): CrouchingSnapshot {
    return { ...this.state };
  }

  step(held: boolean, reason: null | string, running = false): void {
    const pressed = held && !this.held;
    this.held = held;
    if (reason !== null) this.active = false;
    else if (pressed && (this.active || !running)) this.active = !this.active;
    this.state = {
      active: this.active,
      eligible: reason === null && (this.active || !running),
      reason: reason ?? (!this.active && running ? 'running' : null),
    };
  }
}

/** Native CTaskSimpleDuck::SetMoveAnim uses forward/backward gun-crouch clips. Rolls remain separate. */
export function crouchLocomotion(speed: number, backwards = false): { clip: string; playback: number } {
  if (speed <= CROUCH_IDLE_SPEED) return { clip: 'weapon_crouch', playback: 1 };

  return {
    clip: backwards ? 'guncrouchbwd' : 'guncrouchfwd',
    playback: Math.max(0.6, speed / (backwards ? CROUCH_BACKWARD_SPEED : CROUCH_FORWARD_SPEED)),
  };
}

export function isNativeCrouchClip(name: string): boolean {
  return (
    name.toLowerCase() === 'weapon_crouch' ||
    name.toLowerCase() === 'guncrouchfwd' ||
    name.toLowerCase() === 'guncrouchbwd'
  );
}
