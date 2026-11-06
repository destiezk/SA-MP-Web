// game/adapters/** (and game/mods/**) are the only places allowed to import renderware.
import {
  type AssetCacheStats,
  assetCacheStats,
  type AssetFileSystem,
  breakableInstanceKey,
  buildCell,
  buildCellColliders,
  buildClump,
  buildCollisionIndex,
  buildCollisionWireframe,
  buildingRemoval,
  type BuildingRemoval,
  buildProcObjMeshes,
  buildSkinnedClump,
  buildTextureMap,
  buildTimecyc,
  buildVehicle,
  buildWater,
  buildWorldGrid,
  ColDamageEffect,
  convertTo24h,
  disposeWorldCell,
  getBreakable,
  groupRulesBySurface,
  type HandlingEntry,
  type IdeObjectDef,
  type MapDefinitions,
  type ObjectDatEntry,
  oceanFrame,
  parseBikeHandling,
  parseBoatHandling,
  parseCarcols,
  parseDff,
  parseDffCollision,
  parseHandling,
  parseIde,
  parseIfp,
  parseObjectDat,
  parseProcObj,
  parseSurfaceNames,
  parseTimecyc,
  parseTimedObjects,
  parseTxd,
  parseTxdParents,
  parseVehicleDefs,
  parseWater,
  type ProcObjBatch,
  type ProcObjCategoryName,
  procObjColliders,
  procObjLotteryCap,
  type ProcObjRule,
  type RegionColliders,
  type RegionMeshData,
  type RenderPart,
  resolveMap,
  scatterProcObjects,
  setTxdParents,
  type Timecyc,
  type VehicleColours,
  type VehicleDef,
  type WorldGrid,
} from '@opensa/renderware';
import { type AnimationClip, Group, type InstancedMesh, Matrix4, type Object3D, type Texture, Vector3 } from 'three';

import type { ModelColliders } from '../interfaces/collider.interface';
import type {
  CellRequest,
  CharacterModel,
  RegionRequest,
  VehicleHandling,
  VehicleModel,
  WorldAdapter,
  WorldObjectInfo,
} from '../interfaces/world-adapter.interface';
import type { WorldMod } from '../mods/mod.interface';
import type { RadarRaster } from '../radar/types';
import type { CellCoord } from '../streaming/grid';

import {
  type AnimatedWaterSurface,
  createAnimatedWaterSurface,
  type WaterSurfaceSample,
} from '../physics/water-surface';
import { FOLLOW_CLEARANCE_KEY } from '../core/follow-clearance';
import { createObjectModelLoader } from '../server-world/object-model-loader';
import { BicyclePedals } from '../vehicle/bicycle-pedals';
import { parseFlyingHandling } from '../vehicle/flying-handling';
import { trainFollowClearance } from '../vehicle/train-camera';
import { vehicleKind } from '../vehicle/vehicle-kind';
import { VehicleRig } from '../vehicle/vehicle-rig';
import { BoundedCache, type BoundedCacheStats } from './bounded-cache';
import { cellAssetNames, ensureAvailableAssets, modelAssetNames } from './gta-sa-demand-assets';
import { createObjectCollisionLoader } from './gta-sa-object-collision';
import { buildPedModelCatalog } from './gta-sa-ped-catalog';
import { GtaSaRadarAssets } from './gta-sa-radar-assets';
import { resolveGtaVehicleHandling } from './gta-sa-vehicle-handling';
import { buildNativePedClip } from './native-crouch-clips';

/** Sea level (Z) + a large background plane half-size so the ocean reaches the horizon. */
const SEA_LEVEL = 0;
const SEA_HALF = 16000;

/** object.dat collision-damage effects that smash a prop on impact (plan 045). Props with one of
 *  these but no RW Breakable atomic shatter their render geometry; props WITH an atomic break
 *  regardless. `none`/`changeModel` are excluded (not a shatter). */
const BREAKABLE_EFFECTS = new Set<number>([
  ColDamageEffect.breakable,
  ColDamageEffect.breakableThenRemoved,
  ColDamageEffect.changeThenSmash,
  ColDamageEffect.smashCompletely,
]);

/**
 * Built render cells kept after they left the scene (revisits skip the rebuild). Cells in the scene are not
 * counted. Measured in Node (`heap-2026-10-23/logs/cell-heap-probe-*.txt`): about 0.6 MB of JS heap and 0.7 MB of
 * ArrayBuffers per distinct HD/LOD cell, growing with every cell ever visited, so an uncapped cache grows with
 * the explored map.
 */
export const DEFAULT_CELL_CACHE_RETAINED = 64;
/** Cell collision data kept per interior:cell (the collision ring is ~150 m, so a few cells are live). */
export const DEFAULT_COLLIDER_CACHE_LIMIT = 64;
/** A cached cell used this recently is never dropped: its consumer may be about to add it to the scene. */
const CACHE_GRACE_MS = 5000;

export interface GtaSaWorldConfig {
  /** Grace in ms before an unused cell may be dropped (default 5000; tests use 0). */
  cellCacheGraceMs?: number;
  /** Retired cells to retain (default {@link DEFAULT_CELL_CACHE_RETAINED}). */
  cellCacheRetained?: number;
  cellSize: number;
  /** Cell colliders to retain (default {@link DEFAULT_COLLIDER_CACHE_LIMIT}). */
  colliderCacheLimit?: number;
  /** Standalone script-gated binary IPL groups to load (plan 042) — the world-state choice
   *  vanilla makes via mission-script LOAD_IPL/REMOVE_IPL (e.g. `truthsfarm`, `barriers1`). */
  extraIpl?: readonly string[];
  /** The asset source (plan 050) — all models/textures/data are read from here, not fetched. */
  fs: AssetFileSystem;
  /** Installed game mods (plan 039) — their `decoratePart` hooks run during cell builds. */
  mods?: readonly WorldMod[];
  /** Effective clutter density per category (0 when disabled) — keeps clutter COLLISION in sync
   *  with the rendered set. On a knob change, call {@link GtaSaWorldAdapter.invalidateColliderCache}
   *  and re-stream physics. Default: vanilla density 1 for every category. */
  procObjDensityOf?: (category: ProcObjCategoryName) => number;
  /** Hard cap on clutter instances per cell — over the limit, the highest-lottery placements
   *  are simply not RENDERED and therefore not collided either (one budget drives both; lowest
   *  lotteries win). The vanilla CProcObjectMan pools at ~300 for the same perf reason.
   *  Default: unlimited. */
  procObjLimit?: number;
}

/** Resolved carcol paint (RGB per slot); 3rd/4th present only for 4-colour cars. */
interface VehiclePaint {
  primary: [number, number, number];
  quaternary?: [number, number, number];
  secondary: [number, number, number];
  tertiary?: [number, number, number];
}

/**
 * Bridges the generic engine to GTA SA / renderware. Downloads the WIMG archive
 * and resolves the map, then builds instanced regions and reports picked objects.
 * The −90°X (GTA Z-up → three Y-up) lives here, not in the engine.
 */
export class GtaSaWorldAdapter implements WorldAdapter {
  readonly cellSize: number;

  private bikeHandling: null | ReturnType<typeof parseBikeHandling> = null;
  private boatHandling: null | ReturnType<typeof parseBoatHandling> = null;
  private flyingHandling: null | ReturnType<typeof parseFlyingHandling> = null;
  /** Lowercased model names that "smash" per object.dat but carry no RW Breakable atomic (plan 045) —
   *  their shatter mesh is synthesized from the render geometry. Built in {@link prepare}. */
  private readonly breakableModels = new Set<string>();
  private readonly buildingRemovalKeys = new Set<string>();
  private readonly buildingRemovals: BuildingRemoval[] = [];
  /** Render cells by `interior:cx,cy,lod|hd`: every cell ever built stays here, so only those out of the scene are bounded. */
  private readonly cellCache: BoundedCache<Object3D[]>;
  /** Collision data by `interior:cx,cy`. */
  private readonly colliderCache: BoundedCache<ModelColliders[]>;
  private readonly config: GtaSaWorldConfig;
  /** Composed mod build-hook (undefined when no mods) — see {@link GtaSaWorldConfig.mods}. */
  private readonly decoratePart?: (def: IdeObjectDef, part: RenderPart) => void;
  /** Catalog defs by lowercased model name — resolves procobj clutter models to their TXDs. */
  private defByName: Map<string, IdeObjectDef> | null = null;
  private defs: MapDefinitions | null = null;
  private readonly fs: AssetFileSystem;
  private genericVehicleTextures: Map<string, Texture> | null = null;
  private grid: null | WorldGrid = null;
  /** Parsed `handling.cfg`, kept for the later vehicle-physics phase. */
  private handling: Map<string, HandlingEntry> | null = null;
  private interior = 0;
  /** Parsed `object.dat` collision-damage tuning by lowercased model (plan 045); null when absent. */
  private objectDat: Map<string, ObjectDatEntry> | null = null;
  /** Raw membership is conservative: malformed object.dat rows still disqualify a building. */
  private objectModelNames: null | Set<string> = null;
  /** Parsed `peds.ide` defs by lowercased model name (TEMP: resolves the env-picked main character). */
  private peds: null | ReturnType<typeof buildPedModelCatalog> = null;
  /** procobj.dat rules by surface name; null when the data files are absent (no scatter). */
  private procObjRules: Map<string, ProcObjRule[]> | null = null;
  private readonly radarAssets: GtaSaRadarAssets;
  private removalsDirty = false;
  private readonly retiredCells = new Set<readonly Object3D[]>();
  private revision = 0;
  /** Surface-name table from surfinfo.dat (index = COL material id); pairs with procObjRules. */
  private surfaceNames: null | string[] = null;
  private vehicleColours: null | VehicleColours = null;
  private vehicleDefs: Map<string, VehicleDef> | null = null;
  private waterSurface: AnimatedWaterSurface = createAnimatedWaterSurface([]);

  constructor(config: GtaSaWorldConfig) {
    this.config = config;
    this.fs = config.fs;
    this.radarAssets = new GtaSaRadarAssets(this.fs);
    this.cellSize = config.cellSize;
    this.cellCache = new BoundedCache<Object3D[]>({
      evictable: (objects) => objects.every((object) => object.parent === null),
      graceMs: config.cellCacheGraceMs ?? CACHE_GRACE_MS,
      limit: config.cellCacheRetained ?? DEFAULT_CELL_CACHE_RETAINED,
      onEvict: disposeWorldCell, // permanently retired: never handed out again
    });
    this.colliderCache = new BoundedCache<ModelColliders[]>({
      graceMs: config.cellCacheGraceMs ?? CACHE_GRACE_MS,
      limit: config.colliderCacheLimit ?? DEFAULT_COLLIDER_CACHE_LIMIT,
    });
    const mods = config.mods ?? [];
    this.decoratePart =
      mods.length === 0
        ? undefined
        : (def, part): void => {
            for (const mod of mods) {
              mod.decoratePart?.(def, part);
            }
          };
  }

  /** `object.dat` collision-damage tuning for a model (plan 045), or undefined when absent. The
   *  break system gates on RW Breakable mesh data; this only tunes the impact threshold + marks
   *  indestructible (huge-mass) props. */
  breakableInfo(modelName: string): ObjectDatEntry | undefined {
    return this.objectDat?.get(modelName.toLowerCase());
  }

  buildingRemovalCount(): number {
    return this.buildingRemovals.length;
  }

  /** Cache occupancy and eviction counters (diagnostics for sustained-play runs). */
  cacheStats(): { assets: AssetCacheStats; cells: BoundedCacheStats; colliders: BoundedCacheStats } {
    return { assets: assetCacheStats(), cells: this.cellCache.stats(), colliders: this.colliderCache.stats() };
  }

  /** Identify a picked object: placed map instances via `userData.region`, scattered clutter
   *  via `userData.procObj` (position decomposed from the instance matrix). */
  describe(object: Object3D, instanceId?: number): null | WorldObjectInfo {
    const proc = object.userData.procObj as undefined | { category: string; model: string };
    if (proc && instanceId !== undefined) {
      const matrix = new Matrix4();
      (object as InstancedMesh).getMatrixAt(instanceId, matrix);
      const position = new Vector3().setFromMatrixPosition(matrix);

      return {
        modelName: `${proc.model} [procobj: ${proc.category}]`,
        position: [position.x, position.y, position.z],
        txdName: this.defByName?.get(proc.model)?.txdName ?? '?',
      };
    }
    const data = object.userData.region as RegionMeshData | undefined;
    const instance = instanceId === undefined ? undefined : data?.instances[instanceId];
    if (!data || !instance) {
      return null;
    }

    return { modelName: data.def.modelName, position: instance.position, txdName: data.def.txdName };
  }

  interiorOf(): number {
    return this.interior;
  }

  /** Drop the cached per-cell colliders (clutter knobs changed) — the collision streaming system
   *  then re-streams physics via {@link loadCellColliders}, rebuilding with the new density. */
  invalidateColliderCache(): void {
    this.colliderCache.clear();
  }

  listCells(): CellCoord[] {
    this.flushBuildingRemovals();
    if (!this.grid) {
      return [];
    }

    return [...this.grid.values()].map((cell): CellCoord => [cell.cx, cell.cy]);
  }

  /**
   * Load an IFP file (e.g. `anim/ped.ifp`) **directly** — like the original game, no packed archive —
   * into `THREE.AnimationClip`s keyed by lowercased animation name.
   */
  async loadAnimations(ifpName: string): Promise<Map<string, AnimationClip>> {
    await ensureAvailableAssets(this.fs, [ifpName]);
    const clips = new Map<string, AnimationClip>();
    // The build lowercases all packed asset keys (case-insensitive like GTA), so normalise the lookup.
    for (const anim of parseIfp(requireBuffer(this.fs, ifpName.toLowerCase()))) {
      clips.set(anim.name.toLowerCase(), buildNativePedClip(anim));
    }

    return clips;
  }

  async loadCellColliders(cx: number, cy: number): Promise<ModelColliders[]> {
    this.flushBuildingRemovals();
    if (!this.defs || !this.grid) {
      throw new Error('GtaSaWorldAdapter.loadCellColliders called before prepare()');
    }
    const key = `${this.interior}:${cx},${cy}`;
    let colliders = this.colliderCache.get(key);
    if (!colliders) {
      const revision = this.revision;
      const index = buildCollisionIndex(this.fs);
      const archive = this.fs;
      const breakableModels = this.breakableModels;
      const regions = buildCellColliders(index, this.defs, this.grid, cx, cy);
      await ensureAvailableAssets(
        this.fs,
        regions.map((region) => `${region.name.toLowerCase()}.dff`),
      );
      if (revision !== this.revision) return this.loadCellColliders(cx, cy);
      colliders = regions.map((region) => {
        const name = region.name.toLowerCase();
        const definition = this.defByName?.get(name);
        const isBreakable = getBreakable(archive, name) !== undefined || breakableModels.has(name);
        const model = tagBreakable(toModelColliders(region), isBreakable);
        // FileLoader::LoadObjectInstance creates CBuilding only with object-info index -1.
        // ObjectData assigns an object-info index to catalog models named in object.dat.
        // Missing object.dat cannot establish absence; procedural/server objects never pass here.
        if (
          this.objectModelNames !== null &&
          definition !== undefined &&
          !definition.anim &&
          !this.objectModelNames.has(name) &&
          !isBreakable
        ) {
          model.nativeCollisionKind = 'building';
        }

        return model;
      });
      // Clutter collision (plan 042): models that ship a COL collide (rocks/cacti/trees);
      // grass and flower patches have none, so they stay walk-through — like vanilla. The
      // collidable subset follows the live per-category density (no invisible obstacles).
      const batches = this.cellProcObjBatches(cx, cy);
      if (batches) {
        const clutter = procObjColliders(index, batches, {
          densityOf: this.config.procObjDensityOf,
          lotteryCap: procObjLotteryCap(batches, this.config.procObjLimit),
        });
        colliders.push(...clutter.map(toModelColliders));
      }
      this.colliderCache.set(key, colliders);
    }

    return colliders;
  }
  /**
   * Load a character DFF + TXD. Skinned models (peds) build a `SkinnedMesh` +
   * `Skeleton` (bind pose) and expose the named bones; otherwise a static clump
   * is returned with `skeleton: null`. The renderable is kept in **native** GTA
   * model space (no Z-up→Y-up conversion) — the caller stands it up under the
   * engine's `entityRoot`.
   */
  async loadCharacter(dffName: string, txdName: string): Promise<CharacterModel> {
    await ensureAvailableAssets(this.fs, [dffName, txdName]);
    // The build lowercases all packed asset keys (case-insensitive like GTA), so normalise the lookup —
    // e.g. a `player/Shrek.dff` request resolves to the packed `player/shrek.dff`.
    const dffBuffer = requireBuffer(this.fs, dffName.toLowerCase());
    const textures = buildTextureMap(parseTxd(requireBuffer(this.fs, txdName.toLowerCase())));
    const clump = parseDff(dffBuffer);

    const skinned = buildSkinnedClump(clump, textures);
    if (skinned) {
      return { bonesByName: skinned.bonesByName, object: skinned.root, skeleton: skinned.skeleton };
    }

    return { bonesByName: new Map(), object: buildClump(clump, textures, { convertToYUp: false }), skeleton: null };
  }

  /**
   * TEMP (bring-your-own-files): load a character by its `peds.ide` model name (e.g. `BMYPOL1`), resolving to
   * the archive's bare `model.dff` / `txd.txd` — for raw installs that have no loose `player/*` files.
   */
  async loadCharacterByModel(modelName: string): Promise<CharacterModel> {
    await ensureAvailableAssets(
      this.fs,
      this.fs.names.filter((name) => name.endsWith('.ide')),
    );
    this.peds ??= buildPedModelCatalog(this.fs);
    const def = this.peds.get(modelName.toLowerCase());
    if (!def) {
      throw new Error(`No ped definition for '${modelName}' in peds.ide`);
    }

    return this.loadCharacter(`${def.model}.dff`, `${def.txd}.txd`);
  }

  async loadHudTextures(): Promise<ReadonlyMap<string, RadarRaster>> {
    return this.radarAssets.loadHudTextures();
  }

  /** Shared immutable CPU rasters; missing or malformed assets return null/empty. */
  async loadRadarTile(index: number): Promise<null | RadarRaster> {
    return this.radarAssets.loadRadarTile(index);
  }

  /**
   * Load the timecyc (per-weather, per-hour colour/lighting table), always as 24h.
   * Uses the optional `timecyc_24h.dat` as-is when present, else converts the
   * mandatory vanilla `timecyc.dat` (8 keyframes/weather) to 24h.
   */
  async loadTimecyc(): Promise<Timecyc> {
    await Promise.resolve(); // VFS reads are synchronous; the WorldAdapter API is async
    const text24 = this.fs.getText('data/timecyc_24h.dat');
    if (text24 !== null) {
      return buildTimecyc(parseTimecyc(text24));
    }

    return buildTimecyc(convertTo24h(parseTimecyc(requireText(this.fs, 'data/timecyc.dat'))));
  }

  /**
   * Load a painted, wheeled vehicle by model name. Resolves its `vehicles.ide`
   * definition (txd + wheel scale) and carcol colours, merges the generic
   * `vehicle.txd` with the car's own TXD, builds the mesh, and extracts the
   * collision embedded in the DFF (model space — the caller sets the placement).
   * Native Z-up — the caller parents it under the −90°X streaming root.
   */
  async loadVehicle(modelName: string, colour?: string): Promise<VehicleModel> {
    await this.ensureVehicleData();
    const name = modelName.toLowerCase();
    const def = this.vehicleDefs?.get(name);
    if (!def) {
      throw new Error(`No vehicle definition for '${modelName}' in vehicles.ide`);
    }

    const genericTextures = await this.loadGenericVehicleTextures();
    await ensureAvailableAssets(this.fs, [
      `vehicles/${def.model}.dff`,
      `${def.model}.dff`,
      `vehicles/${def.txd}.txd`,
      `${def.txd}.txd`,
    ]);
    // Loose `vehicles/<name>` (fetch build) or the bare archive name (raw install, e.g. local loader).
    const dffBuffer = requireFirstBuffer(this.fs, [`vehicles/${def.model}.dff`, `${def.model}.dff`]);
    const carTxdBuffer = requireFirstBuffer(this.fs, [`vehicles/${def.txd}.txd`, `${def.txd}.txd`]);
    const textures = new Map<string, Texture>([...genericTextures, ...buildTextureMap(parseTxd(carTxdBuffer))]);
    const indices = colour
      ? colour
          .split(',')
          .map((cell) => Number(cell.trim()))
          .filter((value) => Number.isFinite(value))
      : undefined;
    const paint = this.resolveVehicleColours(name, indices);

    const built = buildVehicle(parseDff(dffBuffer), textures, { ...paint, wheelScale: def.wheelScale });
    const col = parseDffCollision(dffBuffer);
    const colliders = col ? toModelColliders({ col, name: col.name, transforms: [] }) : null;
    if (col && vehicleKind(def.type) === 'train') {
      // An 18 m train is wider than the 7 m follow orbit: keep the camera outside its single-sided hull.
      const clearance = trainFollowClearance(col.bounds);
      if (clearance > 0) built.root.userData[FOLLOW_CLEARANCE_KEY] = clearance;
    }
    // Half-extents from the collision bounds — robust to stray vertices in modded DFFs
    // (a mesh bbox can blow up); the COL is authored clean.
    const halfExtents: [number, number, number] = col
      ? [
          Math.max(Math.abs(col.bounds.min[0]), Math.abs(col.bounds.max[0])),
          Math.max(Math.abs(col.bounds.min[1]), Math.abs(col.bounds.max[1])),
          Math.max(Math.abs(col.bounds.min[2]), Math.abs(col.bounds.max[2])),
        ]
      : [1.2, 2.5, 0.7];

    return {
      animationGroup: def.animationGroup,
      colliders,
      collisionBounds: col ? { min: [...col.bounds.min], max: [...col.bounds.max] } : null,
      doors: built.doors,
      halfExtents,
      handling: this.vehicleHandling(def.handlingId),
      kind: vehicleKind(def.type),
      lod: built.lod,
      object: built.root,
      parts: built.parts,
      reflectiveMaterials: built.reflectiveMaterials,
      rig: new VehicleRig(built.wheels, def.type === 'bmx' ? new BicyclePedals(built.root) : undefined),
      seats: built.seats,
      wheels: built.wheels.map((wheel) => ({
        connection: wheel.connection,
        front: wheel.front,
        radius: wheel.radius,
      })),
    };
  }

  /**
   * Build the flat water surface from `water.dat`, textured with `waterclear256`.
   * `water.dat` only covers the map, so the ocean is a single large sea-level plane
   * (reaching the horizon); the file's non-sea-level polygons (lakes) are kept on
   * top. (Sea-level file polygons are dropped — the big plane covers them.)
   */
  async loadWater(waterName: string, txdName: string): Promise<Object3D> {
    await ensureAvailableAssets(this.fs, [waterName, txdName]);
    const waterText = requireText(this.fs, waterName);
    const texture = buildTextureMap(parseTxd(requireBuffer(this.fs, txdName))).get('waterclear256');
    if (!texture) {
      throw new Error(`Water texture 'waterclear256' not found in ${txdName}`);
    }

    // Real water.dat polygons (correct coverage — tunnels under land stay dry), plus an open-ocean
    // frame filling out to the horizon around the data's bounds (a full plane would flood tunnels).
    const quads = parseWater(waterText);

    const oceanWaves = quads[0]?.waves?.[0] ?? [0, 0];
    const outer = oceanFrame(quads, SEA_HALF, SEA_LEVEL).map((polygon) => ({
      ...polygon,
      waves: polygon.vertices.map((): [number, number] => [oceanWaves[0], oceanWaves[1]]),
    }));
    const polygons = quads.length === 0 ? [] : [...quads, ...outer];
    this.waterSurface = createAnimatedWaterSurface(polygons);
    this.waterSurface.setClock(0, 0);

    return buildWater(polygons, texture, { maxEdge: 8, maxSegments: 64 });
  }

  async loadWeaponIcon(weaponId: number): Promise<null | RadarRaster> {
    return this.radarAssets.loadWeaponIcon(weaponId);
  }

  /** Script-created native/addon objects borrow immutable model-local COL data. */
  objectCollisionLoader(): (modelId: number) => Promise<ModelColliders | null> {
    return createObjectCollisionLoader(this.fs);
  }

  /**
   * On-demand loader for script-created server objects (SA-MP CreateObject, RPC 44): numeric
   * object ModelID → textured renderable in **native** GTA Z-up, like {@link loadCharacter}.
   * The catalog scans every packed `.ide` once (not just gta.dat's list — server scripts may use
   * models the vanilla map never places); loads are memoized per id. An id no IDE defines — or a
   * dff/txd the packed build lacks — rejects, so the caller's failure cache keeps its fallback.
   */
  objectModelLoader(): (modelId: number) => Promise<Object3D> {
    return createObjectModelLoader(this.fs, {
      assembleModel: (dff, txd, parentTxds = []) => {
        const textures = new Map(parentTxds.flatMap((parent) => [...buildTextureMap(parseTxd(parent))]));
        for (const [name, texture] of buildTextureMap(parseTxd(txd))) textures.set(name, texture);

        return buildClump(parseDff(dff), textures, { convertToYUp: false });
      },
      parseIdeObjects: (text) => [...parseIde(text), ...parseTimedObjects(text)],
      parseTxdParents: (text) => new Map(parseTxdParents(text)),
    });
  }

  // eslint-disable-next-line
  async loadCell(request: CellRequest): Promise<Object3D[]> {
    this.flushBuildingRemovals();
    if (!this.defs || !this.grid) {
      throw new Error('GtaSaWorldAdapter.loadCell called before prepare()');
    }
    const key = `${this.interior}:${request.cx},${request.cy},${request.lod ? 'lod' : 'hd'}`;
    let meshes = this.cellCache.get(key);
    if (!meshes) {
      const revision = this.revision;
      await ensureAvailableAssets(this.fs, cellAssetNames(this.defs, this.grid, request.cx, request.cy, request.lod));
      if (revision !== this.revision) return this.loadCell(request);
      // Escalator steps are referenced by the native 2dfx implementation rather than IPL instances.
      const step = this.defByName?.get('esc_step');
      if (step) await ensureAvailableAssets(this.fs, modelAssetNames(step, this.defs.txdParents ?? new Map()));
      const batches = request.lod ? null : this.cellProcObjBatches(request.cx, request.cy);
      if (batches && this.defByName) {
        const dependencies = batches.flatMap((batch) => {
          const def = this.defByName?.get(batch.model.toLowerCase());

          return def ? modelAssetNames(def, this.defs?.txdParents ?? new Map()) : [];
        });
        await ensureAvailableAssets(this.fs, dependencies);
      }
      if (revision !== this.revision) return this.loadCell(request);
      // Native Z-up; the streaming root applies the −90°X (so no per-cell group).
      meshes = buildCell(this.fs, this.defs, this.grid, request.cx, request.cy, request.lod, {
        breakableModels: this.breakableModels,
        decoratePart: this.decoratePart,
      });
      // Procedural clutter (plan 042): deterministic scatter over the cell's collision faces.
      // HD cells only — the clutter draw distances are far below the LOD ring anyway.
      if (batches && this.defByName) {
        const defByName = this.defByName;
        meshes.push(
          ...buildProcObjMeshes(this.fs, batches, (model) => defByName.get(model), {
            decoratePart: this.decoratePart,
            lotteryCap: procObjLotteryCap(batches, this.config.procObjLimit),
          }),
        );
      }
      this.cellCache.set(key, meshes);
    }

    return meshes;
  }

  async prepare(onProgress?: (fraction: number) => void): Promise<void> {
    await ensureAvailableAssets(
      this.fs,
      this.fs.names.filter((name) => /\.(?:ide|ipl|col|dat|cfg|zon)$/.test(name)),
    );
    if (this.defs) {
      onProgress?.(1); // already prepared (e.g. a debug reload) — skip the heavy work

      return;
    }
    this.defs = resolveMap(this.fs, { extraIpl: this.config.extraIpl });
    setTxdParents(this.defs.txdParents ?? new Map<string, string>()); // wire txdp: area TXDs inherit *_gene parents
    this.grid = buildWorldGrid(this.defs, this.cellSize, this.interior, this.buildingRemovals);
    this.removalsDirty = false;
    this.defByName = new Map([...this.defs.catalog.values()].map((def) => [def.modelName.toLowerCase(), def]));
    // Procedural ground clutter (plan 042): both data files present → cells scatter; else skipped.
    const procObjText = this.fs.getText('data/procobj.dat');
    const surfInfoText = this.fs.getText('data/surfinfo.dat');
    if (procObjText !== null && surfInfoText !== null) {
      this.procObjRules = groupRulesBySurface(parseProcObj(procObjText));
      this.surfaceNames = parseSurfaceNames(surfInfoText);
    }
    // Breakable-prop tuning (plan 045) — absent-tolerant: no file, props still break at the default
    // threshold (the break gate is the RW Breakable mesh, not this table).
    const objectDatText = this.fs.getText('data/object.dat');
    if (objectDatText !== null) {
      this.objectModelNames = new Set(
        objectDatText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.startsWith(';') && !line.startsWith('#'))
          .map((line) => line.split(/[\s,]+/, 1)[0].toLowerCase()),
      );
      this.objectDat = parseObjectDat(objectDatText);
      for (const [name, entry] of this.objectDat) {
        if (BREAKABLE_EFFECTS.has(entry.colDamageEffect)) {
          this.breakableModels.add(name); // render-geometry shatter for atomic-less smash props
        }
      }
    }
    onProgress?.(1);
  }

  // eslint-disable-next-line
  async loadCollisionDebug(request: RegionRequest): Promise<Object3D[]> {
    this.flushBuildingRemovals();
    if (!this.defs || !this.grid) {
      throw new Error('GtaSaWorldAdapter.loadCollisionDebug called before prepare()');
    }
    const index = buildCollisionIndex(this.fs);
    const colliders: RegionColliders[] = [];
    for (const cell of this.grid.values()) {
      const x = (cell.cx + 0.5) * this.cellSize - request.center[0];
      const y = (cell.cy + 0.5) * this.cellSize - request.center[1];
      if (Math.hypot(x, y) <= request.radius + this.cellSize / Math.SQRT2) {
        colliders.push(...buildCellColliders(index, this.defs, this.grid, cell.cx, cell.cy));
      }
    }
    const root = new Group();
    root.rotation.x = -Math.PI / 2; // GTA Z-up → three.js Y-up (matches the streaming root)
    root.add(buildCollisionWireframe(colliders));

    return [root];
  }

  releaseCell(objects: readonly Object3D[]): void {
    this.flushBuildingRemovals();
    this.cellCache.touch(objects as Object3D[]); // its retention clock starts when it LEAVES the scene
    if (this.retiredCells.has(objects) && objects.every((object) => object.parent === null)) {
      disposeWorldCell(objects);
      this.retiredCells.delete(objects);
    }
  }

  /** Filter placements before batching, so native geometry, effects and COL use the same set. */
  removeBuilding(modelId: number, position: readonly [number, number, number], radius: number): void {
    const removal = buildingRemoval(modelId, position, radius);
    if (!removal) return;
    const key = `${removal.modelId}:${removal.radius}:${removal.position.join(',')}`;
    if (this.buildingRemovalKeys.has(key)) return;
    this.buildingRemovalKeys.add(key);
    this.buildingRemovals.push(removal);
    this.removalsDirty = true;
    this.revision++;
  }

  resetBuildingRemovals(): void {
    if (this.buildingRemovals.length === 0) return;
    this.buildingRemovals.length = 0;
    this.buildingRemovalKeys.clear();
    this.removalsDirty = true;
    this.revision++;
  }

  /** SA area 13 is a native wildcard, retained alongside the selected area's instances. */
  setInterior(interior: number): void {
    const next = Number.isInteger(interior) && interior >= 0 && interior <= 255 ? interior : 0;
    if (next === this.interior) return;
    this.interior = next;
    if (this.removalsDirty) this.flushBuildingRemovals();
    else if (this.defs) this.grid = buildWorldGrid(this.defs, this.cellSize, next, this.buildingRemovals);
    this.revision++;
  }

  setWaterClock(seconds: number, wavyness: number): void {
    this.waterSurface.setClock(seconds, wavyness);
  }

  /** Every carcol paint combo for a model (palette-index tuples) — 2-colour entries then 4-colour;
   *  empty if the car has none. Lets callers cycle paint on repeated spawns (each combo is its OWN car's). */
  async vehicleColourCombos(modelName: string): Promise<number[][]> {
    await this.ensureVehicleData();
    const name = modelName.toLowerCase();
    const colours = this.vehicleColours;

    return [...(colours?.cars.get(name) ?? []), ...(colours?.cars4.get(name) ?? [])].map((combo) => [...combo]);
  }

  waterClock(): { seconds: number; wavyness: number } {
    return this.waterSurface.clock;
  }

  /** Same authored polygons and outer ocean frame used by the visible water mesh. */
  waterHeightAt(x: number, y: number): null | number {
    return this.waterSurfaceAt(x, y)?.height ?? null;
  }

  waterSurfaceAt(x: number, y: number): null | WaterSurfaceSample {
    return this.interior === 0 ? this.waterSurface.sampleAt(x, y) : null;
  }

  worldRevision(): number {
    return this.revision;
  }

  /** Deterministic clutter batches for one cell (plan 042), or null when the procobj data files
   *  were absent. Shared by the render path (loadCell) and the collider path (loadCellColliders) —
   *  same inputs give byte-identical batches, so visuals and collision always agree. */
  private cellProcObjBatches(cx: number, cy: number): null | readonly ProcObjBatch[] {
    if (this.interior !== 0) return null;
    if (!this.defs || !this.grid || !this.procObjRules || !this.surfaceNames) {
      return null;
    }
    const colliders = buildCellColliders(buildCollisionIndex(this.fs), this.defs, this.grid, cx, cy);

    return scatterProcObjects(colliders, this.procObjRules, this.surfaceNames, cx, cy);
  }

  /** Lazily fetch + parse vehicles.ide, carcols.dat and handling.cfg (cached). */
  private async ensureVehicleData(): Promise<void> {
    await ensureAvailableAssets(this.fs, ['data/vehicles.ide', 'data/carcols.dat', 'data/handling.cfg']);
    if (this.vehicleDefs && this.vehicleColours && this.handling) {
      return;
    }
    const ide = requireText(this.fs, 'data/vehicles.ide');
    const carcols = requireText(this.fs, 'data/carcols.dat');
    const handling = requireText(this.fs, 'data/handling.cfg');
    this.vehicleDefs = parseVehicleDefs(ide);
    this.vehicleColours = parseCarcols(carcols);
    this.handling = parseHandling(handling); // stored for the later vehicle-physics phase
    this.bikeHandling = parseBikeHandling(handling);
    this.boatHandling = parseBoatHandling(handling);
    this.flyingHandling = parseFlyingHandling(handling);
  }

  private flushBuildingRemovals(): void {
    if (!this.removalsDirty || !this.defs) return;
    this.removalsDirty = false;
    for (const objects of this.cellCache.values()) this.retiredCells.add(objects);
    this.cellCache.clear();
    this.colliderCache.clear();
    for (const objects of this.retiredCells) {
      if (objects.some((object) => object.parent !== null)) continue;
      disposeWorldCell(objects);
      this.retiredCells.delete(objects);
    }
    this.grid = buildWorldGrid(this.defs, this.cellSize, this.interior, this.buildingRemovals);
  }

  /** The shared generic `vehicle.txd` texture map, parsed once. */
  private async loadGenericVehicleTextures(): Promise<Map<string, Texture>> {
    await ensureAvailableAssets(this.fs, ['models/generic/vehicle.txd']);
    if (!this.genericVehicleTextures) {
      this.genericVehicleTextures = buildTextureMap(parseTxd(requireBuffer(this.fs, 'models/generic/vehicle.txd')));
    }

    return this.genericVehicleTextures;
  }

  /** First carcol combo for a model → primary/secondary RGB (falls back to white).
   *  Missing 3rd/4th colours default to palette index 0 (black), like SA does for 2-colour cars. */
  private resolveVehicleColours(name: string, indices?: number[]): VehiclePaint {
    const colours = this.vehicleColours;
    const white: [number, number, number] = [255, 255, 255];
    const rgb = (index: number): [number, number, number] => colours?.palette[index] ?? white;
    const paint = (combo: readonly number[]): VehiclePaint => ({
      primary: rgb(combo[0]),
      quaternary: rgb(combo[3] ?? 0),
      secondary: rgb(combo[1] ?? combo[0]),
      tertiary: rgb(combo[2] ?? 0),
    });

    // Explicit carcols indices (e.g. '37,37' / '0,6,3,0') win.
    if (indices && indices.length > 0) {
      return paint(indices);
    }
    const combo = colours?.cars.get(name)?.[0];
    if (combo) {
      return paint(combo);
    }
    const combo4 = colours?.cars4.get(name)?.[0];
    if (combo4) {
      return paint(combo4);
    }

    return { primary: white, secondary: white };
  }

  /** Driving feel for a handling id (handling.cfg columns), with sane fallbacks. */
  private vehicleHandling(handlingId: string): VehicleHandling {
    return resolveGtaVehicleHandling(
      this.handling?.get(handlingId),
      this.bikeHandling?.get(handlingId),
      this.boatHandling?.get(handlingId),
      this.flyingHandling?.get(handlingId),
    );
  }
}

/** Convert renderware collision (COL model + placements) to the engine's generic shape. */
export function toModelColliders({ col, name, transforms }: RegionColliders): ModelColliders {
  const indices = new Uint32Array(col.faces.length * 3);
  col.faces.forEach((face, i) => {
    indices[i * 3] = face.a;
    indices[i * 3 + 1] = face.b;
    indices[i * 3 + 2] = face.c;
  });

  return {
    name,
    shape: {
      boxes: col.boxes.map((box) => ({
        max: box.max,
        min: box.min,
        surface: { material: box.surface.material, piece: box.surface.flag },
      })),
      indices,
      spheres: col.spheres.map((sphere) => ({
        center: sphere.center,
        radius: sphere.radius,
        surface: { material: sphere.surface.material, piece: sphere.surface.flag },
      })),
      // Historical parser `flag` is CColSurface.m_nPiece; triangles have no such byte.
      triangleSurfaces: col.faces.map((face) => ({ material: face.material, piece: null })),
      vertices: col.vertices,
    },
    transforms,
  };
}

/** Read a required binary asset from the file system (throws if absent). */
function requireBuffer(fs: AssetFileSystem, name: string): ArrayBuffer {
  const buffer = fs.get(name);
  if (!buffer) {
    throw new Error(`asset not found: ${name}`);
  }

  return buffer;
}

/** First present buffer among `names` (case-insensitive keys), throwing if none exist. */
function requireFirstBuffer(fs: AssetFileSystem, names: readonly string[]): ArrayBuffer {
  for (const name of names) {
    const buffer = fs.get(name.toLowerCase());
    if (buffer) {
      return buffer;
    }
  }
  throw new Error(`asset not found: ${names.join(' | ')}`);
}

/** Read a required text asset from the file system (throws if absent). */
function requireText(fs: AssetFileSystem, name: string): string {
  const text = fs.getText(name);
  if (text === null) {
    throw new Error(`asset not found: ${name}`);
  }

  return text;
}

/** Tag a model's collider placements with breakable instance keys (plan 045); a pass-through for
 *  non-breakable models. The key matches the render registry's (model + cm-rounded translation). */
function tagBreakable(model: ModelColliders, isBreakable: boolean): ModelColliders {
  if (!isBreakable) {
    return model;
  }
  const instanceKeys = model.transforms.map((matrix) =>
    breakableInstanceKey(model.name, [matrix.elements[12], matrix.elements[13], matrix.elements[14]]),
  );

  return { ...model, instanceKeys };
}
