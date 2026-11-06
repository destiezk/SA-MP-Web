import type { VehicleKind } from '../../interfaces/world-adapter.interface';
import type { WeaponInfo } from '../../weapons/weapon-info';

import { sampWeaponId } from './class-weapons';

export interface AutomobileBurnState {
  burningMs: number;
  exploded: boolean;
  health: number;
}

export interface VehicleBulletHealth {
  health: number;
  lethal: boolean;
  loss: number;
}

/** The bounded ordinary-car branch of ProcessCarOnFireAndExplode (0x6A7090).
 * Simulation time, never wall time, advances its native >5000 ms burn timer.
 * The caller resets on authority/life changes and supplies every server health
 * replacement, including zero; >=250 HP repairs extinguish it. Health zero alone
 * does not mean BlowUpCar ran. Drowning is not eligible. */
export class AutomobileBurn {
  private burningMs = 0;
  private exploded = false;

  advance(health: number, deltaMs: number, eligible: boolean): AutomobileBurnState {
    if (!eligible || !Number.isFinite(health) || health >= 250 || health < 0) {
      this.reset();

      return { burningMs: 0, exploded: false, health };
    }
    // BlowUpCar changes native status to WRECKED. Keep that completed transition
    // latched when its zero health returns through sync; only repair/reset clears it.
    if (this.exploded) return { burningMs: this.burningMs, exploded: false, health: 0 };
    if (Number.isFinite(deltaMs) && deltaMs > 0) this.burningMs += Math.floor(deltaMs);
    const exploded = this.burningMs > 5000;
    const newlyExploded = exploded && !this.exploded;
    this.exploded = exploded;

    return { burningMs: this.burningMs, exploded: newlyExploded, health: exploded ? 0 : health };
  }

  reset(): void {
    this.burningMs = 0;
    this.exploded = false;
  }
}

/** Ordinary local-driver automobile, with authoritative current health supplied
 * by the host. CanVehicleBeDamaged (0x6D1280) refuses bullets below 250 HP for
 * STATUS_PLAYER; InflictDamage (0x6D7C90) subtracts the raw intensity above it.
 * Story-completion bonuses, proof flags and non-automobile multipliers are excluded. */
export function applyDriverVehicleBullet(health: number, damage: number): null | VehicleBulletHealth {
  if (!Number.isFinite(health) || health < 250 || !Number.isFinite(damage) || damage <= 0) return null;
  const remaining = Math.max(0, health - damage);

  return { health: remaining, lethal: remaining === 0, loss: health - remaining };
}

/** Vehicle kinds that run the ordinary CAutomobile damage and fire code: cars and quads. A quad's m_nVehicleType
 * stays VEHICLE_TYPE_AUTOMOBILE (CQuadBike ctor 0x6CE370 only writes the subtype +0x594 = 2) and its vtable shares
 * VehicleDamage / BlowUpCar with CAutomobile; InflictDamage 0x6D81B6 tests +0x590 == 0 and ProcessCarOnFireAndExplode
 * 0x6A70F9 only singles out subtypes 3/4 (heli/plane). Bikes, bicycles, boats and aircraft have their own code. */
export function driverVehicleCombatKind(kind: undefined | VehicleKind): boolean {
  return kind === 'car' || kind === 'quad';
}

/** The host additionally requires native vehicles.ide kind='car'. Rhino's native
 * constructor sets bulletproof; the RC models have separate explosion paths. */
export function driverVehicleCombatModel(modelId: number): boolean {
  return Number.isInteger(modelId) && modelId >= 400 && modelId <= 611 && ![432, 441, 564].includes(modelId);
}

/** Single-ray firearm body damage only. Native wheel pieces take the tyre path;
 * shotgun pellets, explosives, occupants and non-automobile damage remain separate. */
export function vehicleBulletDamage(info: null | WeaponInfo): null | number {
  if (info === null || info.fireType !== 'INSTANT_HIT') return null;
  const id = sampWeaponId(info.name);
  if (id === undefined || (id >= 25 && id <= 27) || !Number.isFinite(info.damage) || info.damage <= 0) return null;

  // CWeapon::DoBulletImpact passes the raw weapon.dat row to CVehicle::InflictDamage;
  // the ped damage factor (0.33) does not apply to vehicle bodies.
  return info.damage;
}
