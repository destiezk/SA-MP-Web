import type { Vec3 } from '../interfaces/world-adapter.interface';

export interface FallingLanding {
  damage: number;
  impactSpeed: number;
  position: Vec3;
  sequence: number;
}

export interface FallingSnapshot {
  active: boolean;
  landings: number;
  lastLanding: FallingLanding | null;
  peakDownwardSpeed: number;
}

/** Tracks one contiguous physical flight; diagnostics remain bounded across lifecycle resets. */
export class FallingController {
  private active = false;
  private landings = 0;
  private lastLanding: FallingLanding | null = null;
  private peak = 0;

  reset(): void {
    this.active = false;
    this.peak = 0;
  }

  snapshot(): FallingSnapshot {
    return {
      active: this.active,
      landings: this.landings,
      lastLanding: this.lastLanding ? { ...this.lastLanding, position: [...this.lastLanding.position] } : null,
      peakDownwardSpeed: this.peak,
    };
  }

  step(grounded: boolean, velocityZ: number, position: Vec3, supported: boolean): FallingLanding | null {
    if (![velocityZ, ...position].every(Number.isFinite)) {
      this.reset();

      return null;
    }
    const impactSpeed = Math.max(0, -velocityZ);
    if (!grounded) {
      this.active = true;
      this.peak = Math.max(this.peak, impactSpeed);

      return null;
    }
    const landed = this.active && velocityZ < 0;
    this.reset();
    if (!landed) return null;
    this.landings += 1;
    this.lastLanding = {
      damage: supported ? nativeVerticalFallDamage(impactSpeed) : 0,
      impactSpeed,
      position: [...position],
      sequence: this.landings,
    };

    return { ...this.lastLanding, position: [...position] };
  }
}

/** Ordinary PLAYER1 vertical branch of native CPed::ProcessEntityCollision
 * (0x5E2E43–0x5E2EA6), followed by the player damage factor in
 * AccountForPedDamageStats (0x4AD45A–0x4AD463). GTA speed converts to m/s by ×50.
 * Horizontal crashes, soft materials and moving supports require separate handling.
 */
export function nativeVerticalFallDamage(impactSpeed: number): number {
  if (!Number.isFinite(impactSpeed) || impactSpeed <= 12.5) return 0;

  const rawDamage = impactSpeed > 30 ? 500 : (impactSpeed / 50 - 0.25) * 400;

  return rawDamage * 0.33;
}
