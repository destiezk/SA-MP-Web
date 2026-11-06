import {
  AdditiveBlending,
  type Camera,
  CanvasTexture,
  type Color,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';

import type { System } from '../core/system';
import type { HeadlightConfig } from '../interfaces/config.interface';

/** Glow / corona colours by light type (rendered colour, not the marker colour): warm-white head, red tail. */
const HEAD_COLOR = 0xfff2d0;
const TAIL_COLOR = 0xff1808;
/** Lamp-glass emissive strengths (× config `intensity`). Modest so bloom gives a tight halo, not a wash. */
const HEAD_EMISSIVE = 1.2;
const TAIL_RUN_EMISSIVE = 0.6;
const TAIL_BRAKE_EMISSIVE = 2;
/** Rear corona/glass is dim "running" at night, full when braking (× config). */
const REAR_RUNNING = 0.4;

/** Lamps whose corona must stay dark. A missing key means the lamp is intact. */
export interface VehicleLampBroken {
  frontLeft?: boolean;
  frontRight?: boolean;
  rearLeft?: boolean;
  rearRight?: boolean;
}

export interface VehicleLampSource {
  /** Keep the caller's current automatic behavior when no explicit override exists. */
  automaticOn(): boolean;
  braking?(): boolean;
  /** Broken lamps lose only their corona; the shared tinted glass is per material type, not per lamp. */
  broken?(): null | undefined | VehicleLampBroken;
  /** Already resolved using the shared vehicle parameter policy: null means auto. */
  override?(): boolean | null;
  /** Null suppresses hidden/retired/claimed presentation regardless of override. */
  target(): null | VehicleLampTarget;
}

/** Render-only model target. The model may be nested under a remote pose wrapper. */
export interface VehicleLampTarget {
  halfExtents: readonly [number, number, number];
  object: Object3D;
}

/** Per-target tagged glass and coronas. No vehicle control, params or physics mutation. */
export class VehicleLampSystem implements System {
  readonly name: string = 'vehicle-lamps';

  private readonly camera: Camera;
  private readonly cameraWorld = new Vector3();
  private readonly config: () => HeadlightConfig;
  /** Lamp coronas: [frontRight, frontLeft, rearRight, rearLeft] (native `isRight` = the dummy's own side). */
  private readonly coronas: Sprite[];
  private readonly dir = new Vector3();
  private disposed = false;
  private readonly forward = new Vector3();
  private lit: null | VehicleLampTarget = null;
  private readonly originalEmission = new Map<MeshStandardMaterial, { color: Color; intensity: number }>();
  private readonly root: Object3D;
  private readonly source: VehicleLampSource;
  /** The lit car's tail/brake glass materials — their emissive brightens per-frame while braking. */
  private tails: MeshStandardMaterial[] = [];
  private readonly texture: CanvasTexture;
  private readonly tmp = new Vector3();

  constructor(
    source: VehicleLampSource,
    root: Object3D,
    config: () => HeadlightConfig,
    glowLayer: number,
    camera: Camera,
  ) {
    this.source = source;
    this.root = root;
    this.config = config;
    this.camera = camera;

    const map = coronaTexture(); // soft round glow
    this.texture = map;
    this.coronas = [HEAD_COLOR, HEAD_COLOR, TAIL_COLOR, TAIL_COLOR].map((color) => {
      const corona = new Sprite(
        new SpriteMaterial({ blending: AdditiveBlending, color, depthWrite: false, fog: false, map }),
      );
      corona.visible = false;
      corona.name = 'HeadlightCorona';
      corona.layers.set(glowLayer); // excluded from the SSAO normal prepass (see GLOW_LAYER)
      root.add(corona);

      return corona;
    });
  }

  /** Release only owned coronas/texture; the caller owns model geometry/materials. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.restoreLamps();
    this.lit = null;
    this.tails = [];
    for (const corona of this.coronas) {
      corona.removeFromParent();
      corona.material.dispose();
    }
    this.texture.dispose();
  }

  update(): void {
    if (this.disposed) return;
    const active = this.source.target();
    const target = active && (this.source.override?.() ?? this.source.automaticOn()) ? active : null;
    const cfg = this.config();
    if (target?.object !== this.lit?.object) {
      if (this.lit) {
        this.tails = [];
        this.restoreLamps();
      }
      if (target) {
        this.tails = setLamps(target, cfg.intensity, this.originalEmission);
      }
    }
    this.lit = target;
    if (!target) {
      for (const corona of this.coronas) {
        corona.visible = false;
      }

      return;
    }
    const braking = this.source.braking?.() ?? false;
    const tail = (braking ? TAIL_BRAKE_EMISSIVE : TAIL_RUN_EMISSIVE) * cfg.intensity;
    for (const mat of this.tails) {
      mat.emissiveIntensity = tail;
    }
    this.placeCoronas(target, cfg, braking, this.source.broken?.() ?? null);
  }

  /** Place + fade the four lamp coronas at the model's `headlights`/`taillights` dummies (mirrored ±X), each
   *  dimmed by how much its lamp faces the camera (front +Y, rear −Y) so it only shows from the right side.
   *  Rear coronas run dim and brighten on braking. */
  private placeCoronas(
    vehicle: VehicleLampTarget,
    cfg: HeadlightConfig,
    braking: boolean,
    broken: null | VehicleLampBroken,
  ): void {
    const [hx, hy, hz] = vehicle.halfExtents;
    const front = (vehicle.object.userData.headlightDummy as [number, number, number] | null) ?? [
      hx * 0.7,
      hy * 0.9,
      -hz * 0.3,
    ];
    const rear = (vehicle.object.userData.taillightDummy as [number, number, number] | null) ?? [
      hx * 0.7,
      -hy * 0.9,
      -hz * 0.3,
    ];
    vehicle.object.updateWorldMatrix(true, false);
    this.root.updateWorldMatrix(true, false);
    this.camera.getWorldPosition(this.cameraWorld);
    const rearIntensity = cfg.coronaIntensity * (braking ? 1 : REAR_RUNNING);
    // [localX, localY, localZ, index, isRear, isBroken]
    const lamps: [number, number, number, number, boolean, boolean][] = [
      [front[0], front[1], front[2], 0, false, broken?.frontRight === true],
      [-front[0], front[1], front[2], 1, false, broken?.frontLeft === true],
      [rear[0], rear[1], rear[2], 2, true, broken?.rearRight === true],
      [-rear[0], rear[1], rear[2], 3, true, broken?.rearLeft === true],
    ];
    for (const [lx, ly, lz, index, isRear, isBroken] of lamps) {
      const corona = this.coronas[index];
      if (isBroken) {
        corona.visible = false;
        continue;
      }
      this.tmp.set(lx, ly, lz);
      vehicle.object.localToWorld(this.tmp);
      corona.position.copy(this.tmp);
      this.root.worldToLocal(corona.position);
      this.forward.set(0, isRear ? -1 : 1, 0).transformDirection(vehicle.object.matrixWorld);
      this.dir.copy(this.cameraWorld).sub(this.tmp).normalize();
      const facing = Math.max(this.forward.dot(this.dir), 0);
      const fade = facing * facing; // sharpen so the corona is clearly off from the side/behind
      corona.material.opacity = (isRear ? rearIntensity : cfg.coronaIntensity) * fade;
      corona.visible = fade > 0.01;
      corona.scale.setScalar(cfg.coronaSize * (isRear && braking ? 1.25 : 1));
    }
  }

  private restoreLamps(): void {
    for (const [material, original] of this.originalEmission) {
      material.emissive.copy(original.color);
      material.emissiveIntensity = original.intensity;
    }
    this.originalEmission.clear();
  }
}

/** A soft round corona (gentle glow, faint halo — NOT a solid disc) for the additive lamp flares. */
function coronaTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
  gradient.addColorStop(0.18, 'rgba(255,255,255,0.45)');
  gradient.addColorStop(0.5, 'rgba(255,255,255,0.12)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  return new CanvasTexture(canvas);
}

/**
 * Borrow the car's tagged lamp glass, retaining its exact original emission for retirement.
 * Returns tail materials so the caller can apply the existing brake brightness.
 */
function setLamps(
  vehicle: VehicleLampTarget,
  intensity: number,
  originals: Map<MeshStandardMaterial, { color: Color; intensity: number }>,
): MeshStandardMaterial[] {
  const tails: MeshStandardMaterial[] = [];
  vehicle.object.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) {
      return;
    }
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const mat = material as MeshStandardMaterial;
      const type = mat.userData.lightType as 'head' | 'tail' | undefined;
      if (!type) {
        continue;
      }
      if (!originals.has(mat)) {
        originals.set(mat, { color: mat.emissive.clone(), intensity: mat.emissiveIntensity });
      }
      mat.emissive.setHex(type === 'head' ? HEAD_COLOR : TAIL_COLOR);
      mat.emissiveIntensity = (type === 'head' ? HEAD_EMISSIVE : TAIL_RUN_EMISSIVE) * intensity;
      if (type === 'tail') {
        tails.push(mat);
      }
    }
  });

  return tails;
}
