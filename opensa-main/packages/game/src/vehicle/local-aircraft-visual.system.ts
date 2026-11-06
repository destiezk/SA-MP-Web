import type { System } from '../core/system';
import type { PhysicsWorld } from '../physics/physics-world';
import type { AircraftVisual } from './aircraft-visual';

/** Drives the rotor/propeller/gear/nozzle frames of the local physics twins from their own dynamics. */
export class LocalAircraftVisualSystem implements System {
  readonly name = 'local-aircraft-visual';

  private readonly health = new Map<number, number>();
  private readonly visuals = new Map<number, AircraftVisual>();

  constructor(private readonly physics: PhysicsWorld) {}

  add(body: number, visual: AircraftVisual): void {
    this.visuals.set(body, visual);
  }

  /** Damage presentation read-out of a registered visual (browser gate); null when none or never damaged. */
  damageSnapshotOf(body: number): null | ReturnType<AircraftVisual['damageSnapshot']> {
    return this.visuals.get(body)?.damageSnapshot() ?? null;
  }

  remove(body: number): void {
    this.visuals.get(body)?.dispose();
    this.visuals.delete(body);
    this.health.delete(body);
  }

  /** The twin's vehicle health (the host feeds the pool/RPC 147 value); unset = pristine, no damage effect. */
  setHealth(body: number, health: number): void {
    this.health.set(body, health);
  }

  /** Live propeller / gear / rotor state of a registered visual (browser-gate read-out); null when none. */
  snapshotOf(body: number): null | ReturnType<AircraftVisual['snapshot']> {
    return this.visuals.get(body)?.snapshot() ?? null;
  }

  update(delta: number): void {
    for (const [body, visual] of this.visuals) {
      const dynamics = this.physics.vehicleDynamicsOf(body);
      if (dynamics?.kind === 'heli') {
        visual.update(delta, {
          driven: dynamics.pilot,
          gearRetracted: false,
          health: this.health.get(body),
          hydraWire: 0,
          rotorSpeed: dynamics.rotorSpeed,
          throttle: 0,
        });

        continue;
      }
      if (dynamics?.kind === 'plane') {
        // Throttle: the pilot's own accel field ([+0x994], the snapshot's `accelInput`) drives the powered
        // propeller target (CPlane::ProcessFlyingCarStuff exe 0x6CC1A6-0x6CC200); a missing or non-finite
        // value keeps the idle target.
        visual.update(delta, {
          driven: dynamics.pilot,
          gearAngle: dynamics.gearAngle,
          gearRetracted: dynamics.gearAngle !== 0,
          health: this.health.get(body),
          hydraWire: dynamics.nozzleWord,
          throttle: Number.isFinite(dynamics.accelInput) ? dynamics.accelInput : 0,
        });
      }
    }
  }
}
