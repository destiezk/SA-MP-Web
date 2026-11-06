import { type Object3D, Quaternion, Vector3 } from 'three';

import { AircraftDamageFx, type AircraftDamageSnapshot } from './aircraft-damage-fx';
import { AIRCRAFT_SMOKE_HEALTH } from './aircraft-damage-rules';
import {
  FRAMES_PER_SECOND,
  gearPose,
  gearRetractionStep,
  heliRotorAngleStep,
  heliRotorSpeedStep,
  hydraNozzleAngle,
  isRcHeli,
  propAngleStep,
  propSpeedStep,
} from './aircraft-visual-rules';

/** What the host knows about the aircraft this frame (the driver's sync, for a remote copy). */
export interface AircraftInputs {
  /** A driver is flying it: rotors/props are powered. */
  driven: boolean;
  /**
   * The local pilot's exact `m_LandingGearAngle` (+0x9CC; |angle| = how far the gear is folded). When given it replaces
   * the wire bit, which cannot tell a raising gear from a lowering one (both read 1).
   */
  gearAngle?: number;
  /** Wire `LandingGear` bit: SA-MP reports 1 whenever `m_LandingGearAngle != 0` (folded or moving). */
  gearRetracted: boolean;
  /** Vehicle health (1000 = pristine); below 250 the engine smokes and then burns (aircraft-damage-rules.ts). */
  health?: number;
  /** Wire `HydraThrustAngle` u32 (low half = nozzle word). */
  hydraWire: number;
  /** Host-simulated rotor speed (the local pilot's physics owns it); omit to use the native spin-up rule. */
  rotorSpeed?: number;
  /** Throttle -1..1 from the driver's accelerate/brake keys. */
  throttle: number;
}

interface Part {
  base: Quaternion;
  node: Object3D;
}

const SIM_STEP_CAP_SECONDS = 0.1;
const AXES = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) };
const spin = new Quaternion();

/**
 * Native aircraft frame animation on an already built vehicle model: the helicopter rotors (static frames
 * spin about Z / tail about X), the propellers (static frames spin about Y at twice the prop speed), the
 * folding landing gear and the Hydra nozzles. The `moving_*` copies stay hidden exactly like the native
 * alpha-0 render (CHeli::Render 0x6C4400). Frame rotation is applied on top of the baked frame matrix, which
 * is identity-rotated for every shipped aircraft.
 */
export class AircraftVisual {
  private damage: AircraftDamageFx | null = null;
  private heliAngles = { main: 0, tail: 0 };
  private propAngle = 0;
  private propSpeed = 0;
  private retraction = 0;
  private rotorSpeed = 0;

  private constructor(
    private readonly object: Object3D,
    private readonly model: string,
    private readonly parts: ReadonlyMap<string, Part[]>,
  ) {}

  /** Null when the model has nothing this class animates. */
  static create(object: Object3D, modelName: string): AircraftVisual | null {
    const model = modelName.toLowerCase();
    const wanted = new Set([
      'static_prop',
      'static_prop2',
      'static_rotor',
      'static_rotor2',
      ...gearPose(model, 1).map((entry) => entry.node),
      ...(model === 'hydra' ? ['wheel_lm_dummy', 'wheel_rm_dummy'] : []),
    ]);
    const parts = new Map<string, Part[]>();
    let found = 0;
    object.traverse((node) => {
      const name = node.name.toLowerCase();
      if (/^moving_(?:rotor2?|prop2?)$/.test(name)) {
        node.visible = false;

        return;
      }
      if (!wanted.has(name)) return;
      const list = parts.get(name) ?? [];
      list.push({ base: node.quaternion.clone(), node });
      parts.set(name, list);
      found += 1;
    });

    return found === 0 ? null : new AircraftVisual(object, model, parts);
  }

  /** Damage presentation read-out (browser gate); null until a health below 250 was ever reported. */
  damageSnapshot(): AircraftDamageSnapshot | null {
    return this.damage?.snapshot() ?? null;
  }

  /** Release the damage particles (the aircraft left the world). */
  dispose(): void {
    this.damage?.dispose();
    this.damage = null;
  }

  snapshot(): { propSpeed: number; retraction: number; rotorSpeed: number } {
    return { propSpeed: this.propSpeed, retraction: this.retraction, rotorSpeed: this.rotorSpeed };
  }

  update(dtSeconds: number, inputs: AircraftInputs): void {
    const dtFrames = Math.min(Math.max(dtSeconds, 0), SIM_STEP_CAP_SECONDS) * FRAMES_PER_SECOND;
    if (this.parts.has('static_rotor') || this.parts.has('static_rotor2')) this.updateHeli(dtFrames, inputs);
    if (this.parts.has('static_prop') || this.parts.has('static_prop2')) this.updateProps(dtFrames, inputs);
    if (gearPose(this.model, 1).length > 0) this.updateGear(dtFrames, inputs);
    if (this.model === 'hydra') {
      const angle = hydraNozzleAngle(inputs.hydraWire);
      this.rotate('wheel_lm_dummy', 'x', angle);
      this.rotate('wheel_rm_dummy', 'x', angle);
    }
    this.updateDamage(dtSeconds, inputs.health);
  }

  private rotate(name: string, axis: 'x' | 'y' | 'z', angle: number): void {
    for (const part of this.parts.get(name) ?? []) {
      spin.setFromAxisAngle(AXES[axis], angle);
      part.node.quaternion.copy(part.base).multiply(spin);
    }
  }

  /** A health that never dropped below the smoke threshold never allocates the effect. */
  private updateDamage(dtSeconds: number, health: number | undefined): void {
    if (health === undefined) return;
    if (this.damage === null) {
      if (!Number.isFinite(health) || health >= AIRCRAFT_SMOKE_HEALTH) return;
      this.damage = new AircraftDamageFx(this.object, this.model);
    }
    this.damage.update(dtSeconds, health);
  }

  private updateGear(dtFrames: number, inputs: AircraftInputs): void {
    this.retraction =
      inputs.gearAngle !== undefined && Number.isFinite(inputs.gearAngle)
        ? Math.min(1, Math.abs(inputs.gearAngle))
        : gearRetractionStep(this.retraction, dtFrames, inputs.gearRetracted);
    for (const entry of gearPose(this.model, this.retraction)) this.rotate(entry.node, entry.axis, entry.angle);
  }

  private updateHeli(dtFrames: number, inputs: AircraftInputs): void {
    this.rotorSpeed =
      inputs.rotorSpeed ?? heliRotorSpeedStep(this.rotorSpeed, dtFrames, inputs.driven, isRcHeli(this.model));
    this.heliAngles = heliRotorAngleStep(this.heliAngles, dtFrames, this.rotorSpeed, this.model);
    this.rotate('static_rotor', 'z', this.heliAngles.main);
    this.rotate('static_rotor2', 'x', this.heliAngles.tail);
  }

  private updateProps(dtFrames: number, inputs: AircraftInputs): void {
    this.propSpeed = propSpeedStep(this.propSpeed, dtFrames, inputs.driven, inputs.throttle);
    this.propAngle = propAngleStep(this.propAngle, dtFrames, this.propSpeed);
    this.rotate('static_prop', 'y', 2 * this.propAngle);
    this.rotate('static_prop2', 'y', -2 * this.propAngle);
  }
}
