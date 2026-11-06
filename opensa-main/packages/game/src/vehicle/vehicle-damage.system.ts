import type { Object3D } from 'three';

import { Quaternion, Vector3 } from 'three';

import type { System } from '../core/system';
import type { Logger } from '../diagnostics/logger';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { Impact, PhysicsWorld } from '../physics/physics-world';
import type { VehicleDamageState } from '../plugins/mp/vehicle-damage-status';
import type { VehiclePart } from './vehicle-part';

import { progressDoorDamage, progressPanelDamage, type RandomGate, vehiclePartClassOf } from './vehicle-part-damage';

/**
 * Contact force (N) above which a hit damages a part (calibrated in-browser: light≈207k, crash≈377k).
 * It stands in for the native damage-intensity gates (`CAutomobile::VehicleDamage` 0x6A7650
 * min 25, `CDamageManager::ApplyDamage` 0x6C24B0 ≤150 after the per-group multipliers ×
 * handling multiplier) — the Newton unit has no measured mapping to the native intensity,
 * so the native per-group scaling (door 3.2 / panel 2.5 / bonnet 1.4 …) is deliberately not
 * reproduced and the state machine below carries the native thresholds instead.
 */
const STRONG_HIT = 300000;
/** Seconds a detached part falls before it disappears. */
const FALL_TTL = 1.5;
/** Gravity for falling parts (GTA Z-up). */
const FALL_GRAVITY = -9.81;
/** Initial knock applied to a detached part (m/s): up + outward + tumble. */
const FALL_UP = 1.5;
const FALL_OUT = 1.5;
const FALL_SPIN = 6;

/** What a wire-driven (RPC 106) status asks the local twin to do with one part. */
export type LocalDamageActionKind = 'deform' | 'detach' | 'restore' | 'seed';

export interface LocalDamageContact {
  after: null | VehicleDamageState;
  at: number;
  before: null | VehicleDamageState;
  force: number;
  outcome: 'external' | 'no-part' | 'no-point' | 'processed' | 'same-frame' | 'weak';
  part: null | string;
  point: null | Vec3;
}

export interface LocalDamageSnapshot {
  contacts: LocalDamageContact[];
  states: { name: string; state: VehicleDamageState }[];
}

interface DamageVehicle {
  body: number;
  contacts: LocalDamageContact[];
  damaged: Set<VehiclePart>;
  object: Object3D;
  parts: VehiclePart[];
  /** Per-part local damage state for the classified (door/panel) parts — the native machine. */
  partStates: Map<string, VehicleDamageState>;
}

interface FallingPart {
  object: Object3D;
  spin: Vector3;
  ttl: number;
  velocity: Vector3;
}

/**
 * Collision damage on a registered twin: doors/panels follow the vanilla `CDamageManager`
 * progression at its native thresholds (`progressDoorDamage`/`progressPanelDamage` — a door
 * falls on its third qualifying hit behind a 1-in-8 gate, a panel on its damaged→off gate,
 * windscreen 1-in-2), every other `_ok`/`_dam` part keeps the plain two-hit rule: on a strong
 * impact the part nearest the hit swaps to its `_dam` mesh, and a second strong hit on an
 * already-damaged part detaches it (it falls to the ground and is removed after
 * {@link FALL_TTL}). Impacts come from the physics contact-force events
 * ({@link PhysicsWorld.takeImpacts}); wire-driven (RPC 106) states enter through
 * {@link applyWireAction} and seed the same machine.
 */
export class VehicleDamageSystem implements System {
  readonly name = 'vehicle-damage';

  private readonly dir = new Vector3();
  private readonly falling: FallingPart[] = [];
  private readonly logger: Logger;
  private readonly physics: PhysicsWorld;
  onLocalTransition: null | ((body: number, part: string, state: VehicleDamageState) => void) = null;
  private readonly quat = new Quaternion();
  private readonly random: RandomGate;
  private readonly vehicles: DamageVehicle[] = [];

  constructor(physics: PhysicsWorld, logger: Logger, random: RandomGate = Math.random) {
    this.physics = physics;
    this.logger = logger;
    this.random = random;
  }

  add(vehicle: { body: number; object: Object3D; parts: VehiclePart[] }): void {
    this.vehicles.push({
      body: vehicle.body,
      contacts: [],
      damaged: new Set(),
      object: vehicle.object,
      parts: [...vehicle.parts],
      partStates: new Map(),
    });
  }

  /**
   * Apply one wire-driven action to a registered twin's part by its `buildVehicle` name
   * (the RPC 106 route — see `localDamageActionsOf`). False when the vehicle is unknown
   * or the part is absent (the model has no such atomic, or it already fell off — the rig
   * cannot re-attach a detached pivot, so a wire `ok` cannot restore it either). The wire
   * state seeds the local machine, so later crashes continue from it.
   */
  applyWireAction(body: number, partName: string, kind: LocalDamageActionKind, state?: VehicleDamageState): boolean {
    const car = this.vehicles.find((v) => v.body === body);
    const part = car?.parts.find((p) => p.name === partName);
    if (car === undefined || part === undefined) {
      return false;
    }

    if (kind === 'seed') {
      car.partStates.set(partName, state ?? 'ok');
      return true;
    }

    if (kind === 'restore') {
      part.ok.visible = true;
      part.dam.visible = false;
      car.damaged.delete(part);
      car.partStates.set(partName, state ?? 'ok');

      return true;
    }

    if (kind === 'deform') {
      part.ok.visible = false;
      part.dam.visible = true;
      car.damaged.add(part);
      car.partStates.set(partName, state ?? 'damaged');

      return true;
    }

    car.partStates.set(partName, state ?? 'missing');
    this.detach(car, part);
    this.logger.log('damage', `wire detach ${part.name}`, { part: part.name });

    return true;
  }

  remove(body: number): void {
    const index = this.vehicles.findIndex((v) => v.body === body);
    if (index >= 0) {
      this.vehicles.splice(index, 1);
    }
  }

  /** Bounded diagnostic copy; reading it neither changes damage nor consumes a random value. */
  snapshot(body: number): LocalDamageSnapshot | null {
    const car = this.vehicles.find((v) => v.body === body);
    if (!car) return null;
    const names = new Set(
      [...car.parts.map((part) => part.name), ...car.partStates.keys()].filter(
        (name) => vehiclePartClassOf(name) !== 'other',
      ),
    );

    return {
      contacts: car.contacts.map((row) => ({ ...row, point: row.point ? ([...row.point] as Vec3) : null })),
      states: [...names].sort().map((name) => ({ name, state: car.partStates.get(name) ?? 'ok' })),
    };
  }

  update(delta: number): void {
    // One state change per part per frame: a multi-contact crash shouldn't deform AND
    // detach the same panel in the same instant.
    const touched = new Set<VehiclePart>();
    for (const impact of this.physics.takeImpacts()) {
      this.handleImpact(impact, touched);
    }
    this.advanceFalling(delta);
  }

  /** Advance detached parts: gravity + tumble, then remove once their time is up. */
  private advanceFalling(delta: number): void {
    for (let i = this.falling.length - 1; i >= 0; i -= 1) {
      const part = this.falling[i];
      part.velocity.z += FALL_GRAVITY * delta;
      part.object.position.addScaledVector(part.velocity, delta);
      part.object.rotateX(part.spin.x * delta);
      part.object.rotateY(part.spin.y * delta);
      part.object.rotateZ(part.spin.z * delta);
      part.ttl -= delta;
      if (part.ttl <= 0) {
        part.object.parent?.remove(part.object);
        this.falling.splice(i, 1);
      }
    }
  }

  /** Detach a damaged part: reparent to the world, knock it loose, schedule removal. */
  private detach(car: DamageVehicle, part: VehiclePart): void {
    // The falling component stays visible (native `SpawnFlyingComponent`); a part hidden by a
    // wire 'missing' status moments earlier would otherwise fall invisibly.
    if (!part.ok.visible && !part.dam.visible) {
      part.dam.visible = true;
    }
    car.parts = car.parts.filter((p) => p !== part);
    car.damaged.delete(part);
    car.object.parent?.attach(part.pivot); // keep its world transform under the streaming root
    this.falling.push({
      object: part.pivot,
      spin: new Vector3(rand(FALL_SPIN), rand(FALL_SPIN), rand(FALL_SPIN)),
      ttl: FALL_TTL,
      velocity: new Vector3(rand(FALL_OUT), rand(FALL_OUT), FALL_UP),
    });
  }

  private handleImpact(impact: Impact, touched: Set<VehiclePart>): void {
    // Every contact force, gated to `debug` — turn on `showLogs: 'debug'` to recalibrate STRONG_HIT.
    this.logger.debug('damage', `impact force=${impact.force.toFixed(0)}`, impact);
    const car = this.vehicles.find((v) => v.body === impact.bodyA || v.body === impact.bodyB);
    if (!car) return;
    const record = (
      outcome: LocalDamageContact['outcome'],
      part: null | string = null,
      before: null | VehicleDamageState = null,
      after: null | VehicleDamageState = null,
    ): void => {
      car.contacts.push({
        after,
        at: Date.now(),
        before,
        force: impact.force,
        outcome,
        part,
        point: impact.point ? ([...impact.point] as Vec3) : null,
      });
      if (car.contacts.length > 64) car.contacts.shift();
    };
    if (impact.force < STRONG_HIT || !impact.point) {
      record(impact.point ? 'weak' : 'no-point');

      return;
    }
    if (this.physics.isVehicleExternallyDriven(car.body)) {
      record('external');

      return;
    }
    const part = this.hitPart(car, impact.point);
    if (!part) {
      record('no-part');

      return;
    }
    if (touched.has(part)) {
      record('same-frame', part.name);

      return;
    }
    const before = car.partStates.get(part.name) ?? 'ok';
    touched.add(part);
    if (vehiclePartClassOf(part.name) === 'other') {
      if (car.damaged.has(part)) {
        this.detach(car, part); // already damaged → second hit knocks it off
        this.logger.log('damage', `detach ${part.name}`, { force: impact.force, part: part.name });
      } else {
        part.ok.visible = false;
        part.dam.visible = true;
        car.damaged.add(part);
        this.logger.log('damage', `deform ${part.name}`, { force: impact.force, part: part.name });
      }

      record('processed', part.name, null, null);

      return;
    }
    this.progressPart(car, part);
    const after = car.partStates.get(part.name) ?? 'ok';
    record('processed', part.name, before, after);
    if (after !== before) this.onLocalTransition?.(car.body, part.name, after);
  }

  /** The damageable part nearest the world-space contact point (mapped into the car's frame). */
  private hitPart(car: DamageVehicle, worldPoint: Vec3): null | VehiclePart {
    const { position, quaternion } = this.physics.readBody(car.body);
    this.quat.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]).invert();
    // World contact point → car-local space (so we compare against parts' vehicle-space positions).
    this.dir.set(worldPoint[0] - position[0], worldPoint[1] - position[1], worldPoint[2] - position[2]);
    this.dir.applyQuaternion(this.quat);

    let best: null | VehiclePart = null;
    let bestDistance = Infinity;
    for (const part of car.parts) {
      const dx = part.position[0] - this.dir.x;
      const dy = part.position[1] - this.dir.y;
      const dz = part.position[2] - this.dir.z;
      const distance = dx * dx + dy * dy + dz * dz;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = part;
      }
    }

    return best;
  }

  /** One native damage step on a classified (door/panel) part: deform it or knock it off at the vanilla thresholds. */
  private progressPart(car: DamageVehicle, part: VehiclePart): void {
    const state = car.partStates.get(part.name) ?? 'ok';
    const windscreen = part.name === 'windscreen';
    const progress =
      vehiclePartClassOf(part.name) === 'door'
        ? progressDoorDamage(state, this.random)
        : progressPanelDamage(state, windscreen, this.random);
    if (!progress.changed) {
      return;
    }
    car.partStates.set(part.name, progress.state);
    if (progress.detached) {
      this.detach(car, part);
      this.logger.log('damage', `detach ${part.name}`, { part: part.name });

      return;
    }
    part.ok.visible = false;
    part.dam.visible = true;
    car.damaged.add(part);
    this.logger.log('damage', `deform ${part.name} → ${progress.state}`, { part: part.name });
  }
}

/** A random value in [-magnitude, +magnitude]. */
function rand(magnitude: number): number {
  return (Math.random() * 2 - 1) * magnitude;
}
