import type { CharacterPlacement } from '@opensa/game/character/orient-character';
import type { ScriptCameraPose } from '@opensa/game/core/camera-controller';
import type { HeadlightConfig } from '@opensa/game/interfaces/config.interface';
import type { Vec3 } from '@opensa/game/interfaces/world-adapter.interface';
import type { CharacterModel } from '@opensa/game/interfaces/world-adapter.interface';
import { withoutPlaneTyreDamage } from '@opensa/game/vehicle/aircraft-damage-rules';
import {
  applyVehicleDamageStatusVisual,
  decodeVehicleDamageStatus,
  localDamageActionsOf,
  overlayLocalDamageTransitions,
  type VehicleDamageState,
} from '@opensa/game/plugins/mp/vehicle-damage-status';
import type { RemoteVehicleEntity } from '@opensa/game/plugins/mp/remote-vehicle';
import type { RootAttachmentTarget } from '@opensa/game/server-world/object-attachments';
import type { LazyNativeTextRenderer } from '@opensa/game/textdraws/native-text-render';
import type { SpawnedVehicle, VehiclePlacement } from '@opensa/game/vehicle/vehicle-lod.system';
import type { WeaponHitTarget } from '@opensa/game/weapons/hit-events';
import type { PassengerDriveByCandidate, WeaponCombatContext } from '@opensa/game/weapons/passenger-combat';
import type { RemotePassengerSync } from '@samp-web/mp-sync/incoming-passenger.js';
import type { PlayerCreatePickup, ShowDialog } from '@samp-web/netcode/index.js';
import type { SendGameText } from '@samp-web/netcode/index.js';

import { Game } from '@opensa/game';
import { CJ_ASSET_FILES, disposeDefaultCjModel, loadDefaultCjModel } from '@opensa/game/adapters/gta-sa-cj-loader';
import { ensureAvailableAssets } from '@opensa/game/adapters/gta-sa-demand-assets';
import { createObjectMaterialTextureLoader } from '@opensa/game/adapters/gta-sa-object-materials';
import { OneShotFx, type OneShotFxLibrary } from '@opensa/game/adapters/gta-sa-one-shot-fx';
import { resolvePedBoneWorldMatrix } from '@opensa/game/adapters/gta-sa-ped-bones';
import { buildPedModelCatalog } from '@opensa/game/adapters/gta-sa-ped-catalog';
import { createGtaSaWeaponModelLoader } from '@opensa/game/adapters/gta-sa-weapon-model';
import { GtaSaWorldAdapter } from '@opensa/game/adapters/gta-sa-world.adapter';
import { SfxAudioSystem } from '@opensa/game/audio/audio.system';
import {
  engineLoopRef,
  footstepRef,
  painRef,
  SFX_BANK,
  WEAPON_FIRE_SOUNDS,
  weaponShotRef,
} from '@opensa/game/audio/sound-ids';
import { AnimationController } from '@opensa/game/character/animation-controller';
import { CharacterAnimationSystem } from '@opensa/game/character/character-animation.system';
import { orientCharacter } from '@opensa/game/character/orient-character';
import { setupCharacter } from '@opensa/game/character/setup-character';
import { SwimmingController } from '@opensa/game/character/swimming';
import { type FrameStatsApi, installFrameStats } from '@opensa/game/diagnostics/frame-stats';
import { Transform, Velocity } from '@opensa/game/ecs/components';
import { CameraShake, type ShakeOffset } from '@opensa/game/effects/camera-shake';
import {
  explosionFlashForType,
  ExplosionFlashFx,
  type ExplosionFlashStats,
} from '@opensa/game/effects/explosion-flash';
import { WeaponAttachedFx } from '@opensa/game/effects/weapon-attached-fx';
import {
  AIM_DIRECTION_FRESH_MS,
  gtaFireDirection,
  gtaFirePoint,
  isWeaponFireHeld,
  weaponFireEffectOf,
} from '@opensa/game/effects/weapon-fire-rules';
import { TouchInputSource } from '@opensa/game/input';
import { MouseButtonsSource } from '@opensa/game/input/mouse/mouse-buttons-source';
import { createWindMod } from '@opensa/game/mods/wind.mod';
import { BoatWakeMesh } from '@opensa/game/physics/boat-wake-mesh';
import { waterWeatherWavyness } from '@opensa/game/physics/water-waves';
import { PlayerAttachmentsSystem } from '@opensa/game/player-attachments/player-attachments.system';
import { cloudProfile } from '@opensa/game/plugins/cloud-profile';
import { FogPlugin } from '@opensa/game/plugins/fog.plugin';
import { ActorSystem } from '@opensa/game/plugins/mp/actors';
import { idOfClip } from '@opensa/game/plugins/mp/animation-index';
import { animationLibrariesSnapshot } from '@opensa/game/plugins/mp/animation-library-diagnostics';
import { ANIMATION_LIBRARIES_ENABLED } from '@opensa/game/plugins/mp/animation-library-flag';
import { createAnimationLibraryStore } from '@opensa/game/plugins/mp/animation-library-store';
import { AudioStreamPlayer } from '@opensa/game/plugins/mp/audio-stream';
import {
  AudioStreamDiagnostics,
  type StreamDiagnosticsSnapshot,
} from '@opensa/game/plugins/mp/audio-stream-diagnostics';
import { CameraScript } from '@opensa/game/plugins/mp/camera-script';
import { spawnClassIdOf } from '@opensa/game/plugins/mp/class-select';
import {
  resetClassWeapons,
  sampNonFirearmSlot,
  sampWeaponId,
  sampWeaponName,
  SpawnArmedWeaponGate,
} from '@opensa/game/plugins/mp/class-weapons';
import { DestinationPlacement } from '@opensa/game/plugins/mp/destination-placement';
import { DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { planExplosion } from '@opensa/game/plugins/mp/explosion-rules';
import { GameTextStore } from '@opensa/game/plugins/mp/game-text';
import { type KillFeedParticipant, type KillFeedPush, KillFeedStore } from '@opensa/game/plugins/mp/kill-feed';
import { createLocalLibraryClips } from '@opensa/game/plugins/mp/local-library-clips';
import { disposeOwnedLocalPedModel, LocalPedAppearance } from '@opensa/game/plugins/mp/local-ped-appearance';
import {
  driverControls,
  driverDriveByKeys,
  footControls,
  heliYawKeys,
  nativeVelocity,
  passengerControls,
} from '@opensa/game/plugins/mp/local-player-sync';
import { LocalScriptedAnimation } from '@opensa/game/plugins/mp/local-scripted-animation';
import { LocalWeaponTaskSync } from '@opensa/game/plugins/mp/local-weapon-task-sync';
import { MpConnection, releaseSlotOnPageHide } from '@opensa/game/plugins/mp/mp-connection';
import { MpHealth, sampDamageByWeaponId } from '@opensa/game/plugins/mp/mp-health';
import { OfflineRespawn } from '@opensa/game/plugins/mp/offline-respawn';
import { MpWorld, type RemotePlayerInfo } from '@opensa/game/plugins/mp/mp-world';
import { MpPlugin } from '@opensa/game/plugins/mp/mp.plugin';
import { parachuteAnimationId } from '@opensa/game/plugins/mp/parachute-sync';
import { raycastPedHitZones, samplePedHitZones } from '@opensa/game/plugins/mp/ped-hit-zones';
import { createRemotePedRig, retargetedClipsOf } from '@opensa/game/plugins/mp/ped-rig-factory';
import { buildPedSkinIndex, resolvePedSkin } from '@opensa/game/plugins/mp/ped-skins';
import { PedWeaponVisual } from '@opensa/game/plugins/mp/ped-weapon-visual';
import { liveRemoteRigsOf, type LoadedPed, type RemotePedRig } from '@opensa/game/plugins/mp/remote-ped-rig';
import { headingQuaternion } from '@opensa/game/plugins/mp/remote-vehicle';
import { RemoteVehicleCollision } from '@opensa/game/plugins/mp/remote-vehicle-collision';
import { RemoteVehicleLampSystem, remoteLightDamageApplies } from '@opensa/game/plugins/mp/remote-vehicle-lights';
import { initialTrainTrackPose, loadTrainTracks, type TrainTrack } from '@opensa/game/vehicle/train-track';
import { stepTrainRailBody, trainRailBodyPose, type TrainRailBody } from '@opensa/game/vehicle/train-rail-body';
import { trainSpeedWire } from '@opensa/game/vehicle/train-wire';
import { trainTwinMode, type TrainTwinMode } from '@opensa/game/vehicle/train-twin-mode';
import { seedTrainSpeed } from '@opensa/game/vehicle/train-capture';
import { TrainChainSystem } from '@opensa/game/plugins/mp/remote-train-chain';
import { isRailVehicleModel } from '@opensa/game/vehicle/train-camera';
import { trainBoardingAllowed, trainDerailsAfterStep, trainNodeIndexAt, trainTurnDot } from '@opensa/game/vehicle/train-derail';
import { isWeaponAimCameraMode, RemoteWeaponTaskState } from '@opensa/game/plugins/mp/remote-weapon-task-state';
import { cssColor } from '@opensa/game/plugins/mp/scoreboard';
import { ScriptEffects } from '@opensa/game/plugins/mp/script-effects';
import { serverSoundLayers } from '@opensa/game/plugins/mp/server-sounds';
import { SpawnPlacementTrace, spawnPositionOf, streamingFocusOf } from '@opensa/game/plugins/mp/spawn-placement';
import { type SpectateCameraPlan, spectateCameraPlan } from '@opensa/game/plugins/mp/spectate-mode';
import {
  ServerTeleportFallGuard,
  snapTeleportZ,
  TELEPORT_RAY_MARGIN,
  TELEPORT_RAY_REACH,
} from '@opensa/game/plugins/mp/teleport-guard';
import {
  applyDriverVehicleBullet,
  AutomobileBurn,
  driverVehicleCombatKind,
  driverVehicleCombatModel,
  vehicleBulletDamage,
} from '@opensa/game/plugins/mp/vehicle-combat';
import { VehicleHitHistory } from '@opensa/game/plugins/mp/vehicle-combat-history';
import { buildVehicleModelIndex, resolveVehicleModel } from '@opensa/game/plugins/mp/vehicle-model-ids';
import { vehicleOccupantDeath } from '@opensa/game/plugins/mp/vehicle-occupant-death';
import { VehicleTuningController } from '@opensa/game/plugins/mp/vehicle-tuning-controller';
import { VictimHitHistory } from '@opensa/game/plugins/mp/victim-hit-history';
import { VictimMeleeWatcher } from '@opensa/game/plugins/mp/victim-melee-watcher';
import { WeaponSkillProfiles } from '@opensa/game/plugins/mp/weapon-skill-profiles';
import { WorldBoundsState } from '@opensa/game/plugins/mp/world-bounds';
import { PostFxPlugin } from '@opensa/game/plugins/postfx.plugin';
import { playableAudioStreamUrl } from '@opensa/game/plugins/render-fix-audio-url';
import { worldGangZoneQuadsEnabled } from '@opensa/game/plugins/render-fix-gangzone-quads';
import { SkyPlugin, type SkySample } from '@opensa/game/plugins/sky.plugin';
import { VehicleReflectionPlugin } from '@opensa/game/plugins/vehicle-reflection/vehicle-reflection.plugin';
import { WaterPlugin, type WaterSample } from '@opensa/game/plugins/water.plugin';
import { PickupsSystem } from '@opensa/game/server-world/pickups.system';
import { ServerObjectsSystem } from '@opensa/game/server-world/server-objects.system';
import { TextdrawLayer } from '@opensa/game/src/textdraws/textdraw-layer.tsx';
import { CollisionStreamingSystem } from '@opensa/game/streaming/collision-streaming.system';
import { StreamingSystem } from '@opensa/game/streaming/streaming.system';
import { FONTS_DAT } from '@opensa/game/textdraws/font-metrics';
import { createLazyNativeTextRenderer } from '@opensa/game/textdraws/native-text-render';
import { createFsSpriteTxdLoader } from '@opensa/game/textdraws/sprite-txd-source';
import { createTextdrawImageResolvers, type TextdrawImageResolvers } from '@opensa/game/textdraws/textdraw-resolvers';
import { disposeObjectTree } from '@opensa/game/textdraws/three-preview-renderer';
import { clockNightFactor } from '@opensa/game/time/hour-window';
import { serverClockRate, type ServerClockState, serverWeatherSeconds } from '@opensa/game/time/server-clock-policy';
import { TimedObjectSystem } from '@opensa/game/time/timed-object.system';
import { hydraThrustWire, landingGearWire } from '@opensa/game/vehicle/aircraft-sync-fields';
import { AircraftVisual } from '@opensa/game/vehicle/aircraft-visual';
import { isRcHeli } from '@opensa/game/vehicle/aircraft-visual-rules';
import { type EnterableVehicle, EnterVehicleSystem, headingFromQuat } from '@opensa/game/vehicle/enter-vehicle.system';
import { LocalAircraftVisualSystem } from '@opensa/game/vehicle/local-aircraft-visual.system';
import { evaluateNativeStaticImpact } from '@opensa/game/vehicle/native-static-impact-policy';
import { hasTowBar, type HitchCandidate, HitchTracker, isHitchTrailerModel } from '@opensa/game/vehicle/trailer-hitch';
import { TuningTemplateCache } from '@opensa/game/vehicle/tuning-template-cache';
import { VehicleDamageSystem } from '@opensa/game/vehicle/vehicle-damage.system';
import { VehicleHeadlightSystem } from '@opensa/game/vehicle/vehicle-headlight.system';
import { VehicleLodSystem } from '@opensa/game/vehicle/vehicle-lod.system';
import { spawnableVehicleModels } from '@opensa/game/vehicle/vehicle-models';
import {
  vehicleManualEntryAllowed,
  vehicleParameterOverride,
  vehiclePropulsionEnabled,
} from '@opensa/game/vehicle/vehicle-parameter-policy';
import { VehiclePhysicsSystem } from '@opensa/game/vehicle/vehicle-physics.system';
import { vehicleRiderPose } from '@opensa/game/vehicle/vehicle-rider-pose';
import { type DriveByAim, driveByAim, occupantCombatSnapshot } from '@opensa/game/weapons/driveby-aim';
import { isHeldNonFirearm } from '@opensa/game/weapons/held-weapon-models';
import { meleeCombos } from '@opensa/game/weapons/melee-dat';
import { composeMeleePose, type MeleeStrike, MeleeSwings } from '@opensa/game/weapons/melee-swing';
import { passengerCombatContext, passengerDriveByEligible } from '@opensa/game/weapons/passenger-combat';
import {
  aggregateShotgunPellets,
  shotgunCoarseNormal,
  shotgunFallbackAxis,
} from '@opensa/game/weapons/shotgun-pellets';
import { TargetDummies } from '@opensa/game/weapons/target-dummies';
import { type VictimMeleeReaction } from '@opensa/game/weapons/victim-melee';
import { resolveWeaponAnimationGroup } from '@opensa/game/weapons/weapon-animation-mapping';
import { loadWeaponIndex } from '@opensa/game/weapons/weapon-info';
import { GunfireFx } from '@opensa/game/weapons/gunfire-fx';
import type { GunfireShot } from '@opensa/game/weapons/gunfire-plan';
import { remoteBulletShot } from '@opensa/game/plugins/mp/remote-bullet-fx';
import { GUNSHOT_SMOKE_EMISSION_S, GUNSHOT_SMOKE_SYSTEM } from '@opensa/game/weapons/gunshot-fx';
import { WeaponSystem } from '@opensa/game/weapons/weapon-system';
import { weatherForCity } from '@opensa/game/weather/weather-zones';
import { CheckpointSystem } from '@opensa/game/world-markers/checkpoint-system';
import { GangZoneSystem } from '@opensa/game/world-markers/gangzone-system';
import { TextLabelSystem } from '@opensa/game/world-markers/text-label-system';
import type { LabelScreenRect } from '@opensa/game/world-markers/text-label-style';
import { type CityBox, cityFromLevel, isDesertZone } from '@opensa/game/zones/city';
import { CityZoneSystem } from '@opensa/game/zones/city-zone.system';
import { type NamedZone, ZoneNameSystem } from '@opensa/game/zones/zone-name.system';
import {
  type AssetFileSystem,
  breakBreakable,
  buildTextureMap,
  buildVehicle,
  coronaMaterial,
  dnBalanceUniform,
  getBreakableByKey,
  GLOW_LAYER,
  gxtKeyHash,
  loadGxtText,
  type MapZone,
  nearestBreakable,
  nightFillRim,
  nightFillUniform,
  parseCarcols,
  parseDff,
  parseFxp,
  parseTxd,
  parseVehicleDefs,
  parseZones,
  particleTimeUniform,
  particleViewportUniform,
  sampleTimecycBlend,
  setFxLibrary,
  setRoadsignFont,
  updateAnimatedObjects,
  updateDebris,
  updateEscalators,
  updateParticleEffects,
  updateProcObjMeshes,
  updateUvAnimations,
  WEATHER_NAMES,
  windowGlowUniform,
  worldDayTintUniform,
  worldShadowUniforms,
  worldTintUniform,
} from '@opensa/renderware';
import { frameMatrix } from '@opensa/renderware/three/build-clump';
import {
  type BoardEntry,
  BODY_PART,
  type ClassInfo,
  type LocalAimState,
  type LocalPassengerState,
  type LocalPlayerState,
  type LocalSeating,
  type LocalVehicleState,
  quatFromZAngle,
  type RemoteUpdate,
  textLabelKey,
} from '@samp-web/client/samp-session.js';
import { completeWeaponSlots } from '@samp-web/client/weapon-slots.js';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import {
  AnimationMixer,
  CameraHelper,
  Color,
  Matrix4,
  type Mesh,
  type Object3D,
  Quaternion,
  SRGBColorSpace,
  type Texture,
  Vector3,
} from 'three';

import type { DebugActions } from './debug/debug-overlay';
import type { RadarSource } from './radar/radar-state';

import { GAME_CONFIG, type GameId, HUMAN_HALF_EXTENTS } from '../game-config';
import { isTouchDevice } from './controls/is-touch-device';
import { TouchControls } from './controls/touch-controls';
import { DebugOverlay } from './debug/debug-overlay';
import { ClassSelectPanel } from './hud/class-select-panel';
import { DialogPanel } from './hud/dialog-panel';
import { HiddenWhileWidescreen } from './hud/hidden-while-widescreen';
import {
  Hud,
  type HudClock,
  type HudGameText,
  type HudKillFeed,
  type HudVehicleName,
  type HudVitals,
  type HudWanted,
  type HudWidescreen,
} from './hud/hud';
import { loadFonts } from './hud/load-fonts';
import { Overlay } from './hud/overlay';
import { buildVehicleHudIndex, hudVehicleOf } from './hud/vehicle-hud-info';
import { observeInputAvailability } from './input-availability';
import { MenuHost } from './menu/menu-host';
import { DestinationStatus } from './mp/destination-status';
import { MultiplayerPanel } from './mp/multiplayer-panel';
import { createChatBubble, createNametag } from './mp/nametag';
import { serverCharacterGravity } from './mp/server-character-gravity';
import { createVehicleModelLoads } from './mp/vehicle-model-loads';
import { vehicleTwinLifecycle } from './mp/vehicle-twin-lifecycle';
import { withHeading } from './mp/vehicle-twin-yaw';
import { Radar, type RadarAssets } from './radar/radar';
import { radarVehicleOf } from './radar/radar-range';
import { createRadarSource } from './radar/radar-source';
import {
  AUDIO_MASTER_GAIN,
  dbToGain,
  ENGINE_PITCH_TOP_SPEED,
  engineClassOf,
  FOOTSTEP_STRIDE_MAX_S,
  FOOTSTEP_STRIDE_MIN_S,
  gtaToScene,
} from './sfx-hooks';
import { copyVehiclePaint, createLatestOnlyRunner } from './vehicle-paint';
import { createVehicleTuningAssets } from './vehicle-tuning-loader';

const BASE = import.meta.env.VITE_STATIC_URL;

const CELL_SIZE = 250; // streaming grid cell edge — shared by Config.streaming + the adapter
const OFFLINE_SECONDS_PER_GAME_MINUTE = 1.5; // online the multiplayer clock policy takes over (server-clock-policy.ts)
const OFFLINE_WEATHER_TRANSITION_SECONDS = 6;
const WORLD_READY_TIMEOUT_MS = 12000; // reveal the game even if grounding is delayed
/** Class-panel status poll — React state is async, so the panel trails the session by ≤ this. */
const CLASS_UI_POLL_MS = 200;

// The animation (idle/walk) stands the skeleton up in GTA Z-up, so the model needs
// NO rotation; offset nudges the feet onto the box base. (Tune offset/scale here.)
const PLAYER_PLACEMENT: CharacterPlacement = { offset: [0, 0, 0.04], rotation: [0, 0, 0], scale: 1 };

// Selectable weathers for the debug Weather tab — all timecyc weathers except rain/storm/underwater
// and the cutscene EXTRACOLOURS entries (per the "sunny/cloudy/etc, no rain/storm" ask).
const WEATHERS: readonly { index: number; label: string }[] = WEATHER_NAMES.map((label, index) => ({
  index,
  label,
})).filter(({ label }) => !/RAINY|SANDSTORM|UNDERWATER|EXTRACOLOUR/.test(label));

export interface AudioDiagnostics {
  audio: SfxAudioSystem;
  counts: {
    engineLoops: number;
    footsteps: number;
    gunshots: number;
    pain: number;
    streams: number;
    streamsRejected: number;
  };
  /** The last few audio-stream URLs the script sent that were NOT playable (relative/templated/non-http), truncated. */
  rejectedStreamUrls: string[];
  /** Audio-stream request status (mixed-content / autoplay / error), see audio-stream-diagnostics. */
  streamStatus: () => StreamDiagnosticsSnapshot;
}

/**
 * SFX hook tallies exposed on `window.__opensaAudio` (with the system itself) for
 * browser-side verification — sound can't be heard in CI, the counters prove the hooks fire.
 */
/** The M5-10 HUD surfaces the bootstrap hands to the React layer (game text / kill feed / wanted / clock). */
export interface MpHudSurfaces {
  clockShown: HudClock;
  gameText: HudGameText;
  killFeed: HudKillFeed;
  /** The vehicle the local player is in (area name hidden in aircraft, vehicle name shown on entering). */
  vehicleName: HudVehicleName;
  wanted: HudWanted;
  widescreen: HudWidescreen;
}

/** Rig hook exposed on `window.__opensaRigs` (the `__opensaAudio` precedent) for browser-side verification. */
export interface RigDiagnostics {
  snapshot: () => { actors: RigDiagnosticsRow[]; players: RigDiagnosticsRow[] };
}

/** One rendered remote/actor's rig state — a `window.__opensaRigs.snapshot()` row. */
export interface RigDiagnosticsRow {
  /** The playing ped.ifp clip (null before the rig's first tick). */
  clip: null | string;
  /** Whether the ped animates through a rig (false = the procedural stand-ins). */
  hasRig: boolean;
  id: number;
  name: null | string;
  /** The rig clock at the rig's last tick — advancing proves the mixer is driven. */
  rigClockMs: number;
  /** The decision's source (dead/scripted/seated/entering/special/aim/locomotion). */
  source: null | string;
  /** The clip's playback scale (locomotion speed match). */
  speed: number;
}

interface Bootstrap {
  /** The SFX output layer (audio track O1) — resume() from a user gesture, then per-frame hooks. */
  audio: SfxAudioSystem;
  /** Whether enter/exit-vehicle is actionable now — gates the mobile Enter button's visibility. */
  canEnterExit: () => boolean;
  debugActions: DebugActions;
  destination: DestinationPlacement;
  game: Game;
  /** The multiplayer session surface the UI panel drives (idle until connected). */
  mp: MpConnection;
  /** The M5-10 HUD surfaces (game text / kill feed / wanted level / clock toggle). */
  mpHud: MpHudSurfaces;
  /**
   * The local player's multiplayer vitals (victim-side combat + server-set base —
   * M3.2/M5): the composed surface the HUD polls (MpHealth alone is the damage ledger).
   */
  mpVitals: HudVitals;
  radar: RadarSource;
  radarAssets: RadarAssets;
  /** Resolves a skin ModelID to its peds.ide model name ('' when unknown — the class panel). */
  skinName: (modelId: number) => string;
  /** Style-4 sprite (TXD textures) and style-5 model-preview resolvers for the textdraw layer. */
  textdrawImages: TextdrawImageResolvers;
  /** Native-atlas text renderer for textdraw styles 0-3 (lazy fonts.txd; null answers = web font). */
  textdrawNativeText: LazyNativeTextRenderer;
  /** On-screen touch input source (present only on touch devices); drives `<TouchControls>`. */
  touchInput: null | TouchInputSource;
  weaponIcon: GtaSaWorldAdapter['loadWeaponIcon'];
  /** The weapon system — seeds the HUD readout (its `'weapon-state'` events only fire on change). */
  weapons: WeaponSystem;
}

type VehicleCollisionDiagnosticsRow = ReturnType<RemoteVehicleCollision['snapshot']> & {
  authored: boolean;
  claimed: boolean;
  interior: null | number;
  modelId: number;
  position: null | number[];
  shapeCounts: { boxes: number; spheres: number; triangles: number };
  twinBody: null | number;
  vehicleId: number;
};

/** Read map.zon and map its boxes to city AABBs ([] when absent → everything classifies as Countryside). */
function loadCityBoxes(fs: AssetFileSystem, name: string): CityBox[] {
  const text = fs.getText(name);
  if (text === null) {
    return [];
  }

  return parseZones(text).flatMap((zone) => {
    const city = cityFromLevel(zone.level);

    return city ? [{ city, max: zone.max, min: zone.min }] : [];
  });
}

/**
 * Read a `.gxt` text archive as a `hash → readable text` map (null when absent). The Russian build ships its table as
 * `american.gxt` in an ASCII-slot Cyrillic layout; `loadGxtText` decodes it and prefers the English name the western
 * tables agree on (see `gxt-text.ts`).
 */
function loadGxt(fs: AssetFileSystem, name: string): Map<number, string> | null {
  return loadGxtText(fs, name);
}

/** Read info.zon's zones ([] when absent). Drives both the desert boxes (by name) and the zone-name HUD. */
function loadInfoZones(fs: AssetFileSystem, name: string): MapZone[] {
  const text = fs.getText(name);

  return text === null ? [] : parseZones(text);
}

/** Parse a standalone .txd into a name→Texture map (null when absent). */
function loadTxd(fs: AssetFileSystem, name: string): Map<string, Texture> | null {
  const buffer = fs.get(name);

  return buffer ? buildTextureMap(parseTxd(buffer)) : null;
}

// One bootstrap per page load, kept at module scope so React StrictMode's
// double-mount (dev) doesn't spin up a second renderer / archive download.
let bootstrapped: null | Promise<Bootstrap> = null;

/**
 * The single React surface: mounts the canvas the {@link Game} renders into and
 * the DOM debug overlay. React never touches the scene graph — it just wires the
 * canvas, forwards resize/pointer events, and shows load state.
 */
interface CanvasHostProps {
  fs: AssetFileSystem;
  /** The selected game id — selects its `GAME_CONFIG` entry (spawn, vehicles, teleports, …). */
  gameId: GameId;
  /** Called once the world has settled (player grounded) — the shell reveals the game on this. */
  onWorldReady?: () => void;
  /** Freeze the game (physics + control + clock) while the pause menu is up. */
  paused?: boolean;
}

export function CanvasHost({ fs, gameId, onWorldReady, paused = false }: CanvasHostProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [game, setGame] = useState<Game | null>(null);
  const [actions, setActions] = useState<DebugActions | null>(null);
  const [destination, setDestination] = useState<DestinationPlacement | null>(null);
  const [audio, setAudio] = useState<null | SfxAudioSystem>(null);
  const [mp, setMp] = useState<MpConnection | null>(null);
  const [mpVitals, setMpVitals] = useState<HudVitals | null>(null);
  const [mpHud, setMpHud] = useState<MpHudSurfaces | null>(null);
  const [radar, setRadar] = useState<null | RadarSource>(null);
  const [radarAssets, setRadarAssets] = useState<null | RadarAssets>(null);
  const [weaponIcon, setWeaponIcon] = useState<GtaSaWorldAdapter['loadWeaponIcon'] | null>(null);
  const [weaponSystem, setWeaponSystem] = useState<null | WeaponSystem>(null);
  const [touchInput, setTouchInput] = useState<null | TouchInputSource>(null);
  const [canEnterExit, setCanEnterExit] = useState<(() => boolean) | null>(null);
  const [phase, setPhase] = useState<'error' | 'loading' | 'ready'>('loading');
  const [errorText, setErrorText] = useState('');
  const [locked, setLocked] = useState(false);
  const [textdrawSelecting, setTextdrawSelecting] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const debugEnabledRef = useRef(false);
  // The open SA-MP dialog (RPC 61) + its pure interaction state; a version nudge
  // re-renders after in-place state-machine mutations (arrow selection).
  const [dialog, setDialog] = useState<null | ShowDialog>(null);
  const [, nudgeDialog] = useState(0);
  const dialogStateRef = useRef<DialogInteraction | null>(null);
  const dialogHostRef = useRef<HTMLDivElement>(null);
  // Manual class selection (M5-7): visibility/data polled off the connection
  // (isSelectingClass flips false on spawn — a server-forced spawn hides the
  // panel), the optimistic class id lives in a ref so rapid ◀ ▶ presses keep
  // counting while responses are in flight.
  const [classUi, setClassUi] = useState<{ count: number; info: ClassInfo | null; selecting: boolean }>({
    count: 0,
    info: null,
    selecting: false,
  });
  const classIdRef = useRef(0);
  const classHostRef = useRef<HTMLDivElement>(null);
  const [skinNameResolver, setSkinNameResolver] = useState<((modelId: number) => string) | null>(null);
  const [textdrawImages, setTextdrawImages] = useState<null | TextdrawImageResolvers>(null);
  const [textdrawNativeText, setTextdrawNativeText] = useState<LazyNativeTextRenderer | null>(null);
  // The canvas CSS size — the textdraw overlay's 640×448 design grid stretches onto it.
  const [canvasSize, setCanvasSize] = useState({ height: 0, width: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    let disposed = false;

    bootstrap(canvas, fs, gameId, onWorldReady)
      .then((ready) => {
        if (!disposed) {
          setGame(ready.game);
          setActions(ready.debugActions);
          setDestination(ready.destination);
          setAudio(ready.audio);
          setMp(ready.mp);
          setMpVitals(ready.mpVitals);
          setMpHud(ready.mpHud);
          setRadar(ready.radar);
          setRadarAssets(ready.radarAssets);
          setWeaponIcon(() => ready.weaponIcon);
          setSkinNameResolver(() => ready.skinName);
          setTextdrawImages(ready.textdrawImages);
          setTextdrawNativeText(ready.textdrawNativeText);
          setWeaponSystem(ready.weapons);
          setTouchInput(ready.touchInput);
          setCanEnterExit(() => ready.canEnterExit);
          setPhase('ready');
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setErrorText(String(error));
          setPhase('error');
        }
      });

    return (): void => {
      disposed = true;
    };
  }, [fs, gameId, onWorldReady]);

  // Autoplay policy: unlock the SFX context from the first user gesture (pointer/key);
  // resume() is idempotent and cheap once the context is running.
  useEffect(() => {
    if (audio === null) {
      return;
    }
    const unlock = (): void => {
      void audio.resume().catch(() => undefined);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    return (): void => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [audio]);

  // Page teardown (reload / tab close): free the server slot with the same graceful bye as the
  // Disconnect button, so a same-nickname reconnect is not denied "name in use".
  useEffect(() => {
    if (mp === null) {
      return;
    }

    return releaseSlotOnPageHide(window, mp);
  }, [mp]);

  // Dialog lifecycle (RPC 61 → RPC 62): the connection pushes the open dialog (and null
  // whenever it closes — server hide or our own response); a replace while open swaps the state.
  useEffect(() => {
    if (mp === null) {
      return;
    }

    return mp.onDialog((next) => {
      dialogStateRef.current = next === null ? null : new DialogInteraction(next);
      setDialog(next);
    });
  }, [mp]);

  // The modal owns the keyboard while open: move focus into it so key events target the
  // host (and stay out of the window-level game listeners). Input styles keep focus in
  // the panel's own autoFocus input instead — it is inside the host, so routing still holds.
  useEffect(() => {
    if (dialog !== null && !dialogStateRef.current?.isInputStyle()) {
      dialogHostRef.current?.focus();
    }
  }, [dialog]);

  /** Forward a finished interaction as RPC 62 and dismiss locally — never wait for the
   * server's close (a broken server must not trap the player behind the modal). */
  function submitDialog(response: number, listItem: number, text: string): void {
    mp?.respondDialog(response, listItem, text);
    dialogStateRef.current = null;
    setDialog(null);
  }

  // Key routing for the open dialog — drives dialog-ui's state machine (no reimplementation):
  // arrows move the list selection, Enter = FirstButton (Response 1), Escape = SecondButton
  // (Response 0 — always resolves, even one-button dialogs), Tab stays trapped. Every event is
  // stopped at the host, exactly like the multiplayer chat input's swallowKeys — the window-level
  // game sources (movement, TAB scoreboard, the K+M fly chord, the app's Escape pause) never see it.
  function onDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation();
    const state = dialogStateRef.current;
    if (state === null) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      state.moveSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      state.moveSelection(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault(); // also keeps a focused button from double-firing its click
      const payload = state.submitFirst();
      submitDialog(payload.Response, payload.ListItem, payload.Text);

      return;
    } else if (event.key === 'Escape') {
      event.preventDefault();
      const payload = state.submitSecond();
      submitDialog(payload.Response, payload.ListItem, payload.Text);

      return;
    } else if (event.key === 'Tab') {
      event.preventDefault(); // focus stays trapped in the modal
    }
    nudgeDialog((version) => version + 1);
  }

  function onDialogKeyUp(event: React.KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation();
  }

  // Manual class selection (M5-7): poll the connection for panel visibility + data.
  // isSelectingClass() derives from the session state ("classSelection" + the mode flag),
  // so the panel hides itself the moment the spawn completes — server-forced included.
  // The optimistic id ref follows the confirmed replies too, so a slow response never
  // rewinds a rapid ◀ ▶ sequence by more than one step.
  useEffect(() => {
    if (mp === null) {
      return;
    }
    const offInfo = mp.onClassInfo((info) => {
      classIdRef.current = info.classId;
    });
    const poll = window.setInterval(() => {
      setClassUi((prev) => {
        const next = {
          count: mp.classCount(),
          info: mp.classInfoOf(),
          selecting: mp.isSelectingClass(),
        };

        return next.selecting === prev.selecting && next.info === prev.info && next.count === prev.count ? prev : next;
      });
    }, CLASS_UI_POLL_MS);

    return (): void => {
      offInfo();
      window.clearInterval(poll);
    };
  }, [mp]);

  // The panel owns the keyboard while visible (the dialog precedent): focus the
  // host so key events target it and never reach the window-level game sources.
  useEffect(() => {
    if (classUi.selecting) {
      classHostRef.current?.focus();
    }
  }, [classUi.selecting]);

  /** ◀ ▶ — cycle the class (wrap at the server's class count; vanilla's 320-slot
   * pool bound when the server reports none) and send the request immediately. */
  function cycleClass(delta: number): void {
    if (!mp || !classUi.selecting) {
      return;
    }
    const count = classUi.count > 0 ? classUi.count : 320;
    const next = (classIdRef.current + delta + count) % count;
    classIdRef.current = next;
    mp.requestClass(next);
  }

  /** SHIFT / ENTER — spawn on the selected class (RPC 129; the status poll hides the panel). */
  function spawnSelectedClass(): void {
    // Selectable === 0: the server denied this class — the panel shows SPAWN disabled, so the keys must not bypass it.
    if (!mp || !classUi.selecting || classUi.info?.Selectable === 0) {
      return;
    }
    // Re-assert the selection first (2026-10-17 finding 7): a fast <arrow>-then-Enter can
    // race the last 128 reply — resending the CONFIRMED (displayed) id makes the spawned
    // class deterministic (the server applies RPCs in order, then the 129 spawns on it);
    // the optimistic ref only bridges a missing reply (never on the rendered panel).
    mp.requestClass(spawnClassIdOf(classUi.info?.classId ?? null, classIdRef.current));
    mp.requestSpawn();
  }

  // Key routing for the class panel — arrows cycle, Enter/Shift spawns. Every event is
  // stopped at the host exactly like the dialog's: the game's window-level sources
  // (movement, TAB, K+M chord, the Escape pause) never see the selection keys.
  function onClassKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation();
    if (event.repeat) {
      event.preventDefault();

      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      cycleClass(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      cycleClass(1);
    } else if (event.key === 'Enter' || event.key === 'Shift') {
      event.preventDefault(); // also keeps a focused button from double-firing its click
      spawnSelectedClass();
    }
  }

  function onClassKeyUp(event: React.KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation();
  }

  // Pause/resume the game (frozen physics + control + clock) when the shell shows the pause menu.
  useEffect(() => {
    game?.setGameState(paused ? 'pause' : 'play');
    if (paused && document.pointerLockElement) {
      document.exitPointerLock(); // free the cursor for the pause menu
    }
  }, [game, paused]);

  // Track mouse capture (pointer lock) — the look uses movementX/Y, continuous + cursor-hidden while locked.
  useEffect(() => {
    const onChange = (): void => setLocked(document.pointerLockElement === canvasRef.current);
    document.addEventListener('pointerlockchange', onChange);

    return (): void => document.removeEventListener('pointerlockchange', onChange);
  }, []);

  // Textdraw selection mode (RPC 83): the cursor is freed, so the "Click to play" prompt must not cover the UI.
  useEffect(() => {
    if (mp === null) {
      return;
    }
    setTextdrawSelecting(mp.textdrawSelectOf() !== null);

    return mp.onTextdrawSelect((event) => setTextdrawSelecting(event.type === 'begin'));
  }, [mp]);

  // Keep the renderer/camera in sync with the canvas size, and only raycast on
  // click while the debug overlay is open (a full-map pick is not free).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !game) {
      return;
    }
    const observer = new ResizeObserver(() => {
      game.resize(canvas.clientWidth, canvas.clientHeight);
      setCanvasSize({ height: canvas.clientHeight, width: canvas.clientWidth }); // the textdraw overlay's surface
    });
    observer.observe(canvas);
    const off = game.events.on('map-viewer', ({ enabled }) => (debugEnabledRef.current = enabled));
    // Single sink for gated diagnostics (silent unless `showLogs` is set). Already
    // level-filtered by the Logger; filter further by `type` here when debugging a
    // specific area, e.g. `if (type !== 'enter-vehicle') return;`.
    const offLog = game.events.on('log', ({ data, level, message, type }) => {
      // eslint-disable-next-line no-console -- this is the single intentional diagnostics sink
      console[level](`[${type}] ${message}`, data ?? '');
    });

    return (): void => {
      observer.disconnect();
      off();
      offLog();
    };
  }, [game]);

  // Screenshot camera: K+M toggles free-fly (detached camera, arrows + mouse). Opening the
  // debugger (F2) drops it. Camera-only — nothing else in the game is affected.
  useEffect(() => {
    if (!game) {
      return;
    }
    let kDown = false;
    let mDown = false;
    let fly = false;
    let chordFired = false;
    const setFly = (on: boolean): void => {
      fly = on;
      game.setFlyCamera(on);
    };
    function onKeyDown(e: KeyboardEvent): void {
      kDown ||= e.code === 'KeyK';
      mDown ||= e.code === 'KeyM';
      if (kDown && mDown && !chordFired) {
        chordFired = true;
        setFly(!fly);
      }
      if (e.key === 'F2' && !__DEBUGGER_HIDE__) {
        if (fly) {
          setFly(false); // entering the debugger leaves fly mode
        }
        if (document.pointerLockElement) {
          document.exitPointerLock(); // free the cursor for the debug panel
        }
      }
    }
    function onKeyUp(e: KeyboardEvent): void {
      if (e.code === 'KeyK' || e.code === 'KeyM') {
        kDown = kDown && e.code !== 'KeyK';
        mDown = mDown && e.code !== 'KeyM';
        chordFired = false;
      }
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [game]);

  function handleClick(event: React.MouseEvent<HTMLCanvasElement>): void {
    if (!game || !debugEnabledRef.current) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    game.pick(ndcX, ndcY);
  }

  function capture(): void {
    // Newer browsers return a Promise that can reject (denied / unsupported); swallow it either way.
    void Promise.resolve(canvasRef.current?.requestPointerLock()).catch(() => undefined);
  }

  return (
    <>
      <canvas onClick={handleClick} ref={canvasRef} style={{ display: 'block', height: '100%', width: '100%' }} />
      {game && !locked && !paused && !touchInput && !textdrawSelecting && !menuVisible ? (
        <button className="sa-capture" onClick={capture} type="button">
          Click to play
        </button>
      ) : null}
      {game && touchInput && !paused && <TouchControls canEnterExit={canEnterExit ?? undefined} source={touchInput} />}
      {phase === 'loading' && <LoadOverlay text="Loading map…" />}
      {phase === 'error' && <LoadOverlay text={`Failed to load map: ${errorText}`} />}
      {destination !== null && <DestinationStatus placement={destination} />}
      {game && (
        <Overlay>
          <Hud
            clockShown={mpHud?.clockShown ?? null}
            game={game}
            gameText={mpHud?.gameText ?? null}
            killFeed={mpHud?.killFeed ?? null}
            nativeTextRenderer={textdrawNativeText?.render ?? null}
            scoreboard={mp}
            vehicleName={mpHud?.vehicleName ?? null}
            vitals={mpVitals}
            wanted={mpHud?.wanted ?? null}
            weaponIcon={weaponIcon}
            weapons={weaponSystem}
            widescreen={mpHud?.widescreen ?? null}
          />
          {radar && radarAssets && (
            <HiddenWhileWidescreen widescreen={mpHud?.widescreen ?? null}>
              <Radar assets={radarAssets} game={game} source={radar} />
            </HiddenWhileWidescreen>
          )}
          {mp !== null && (
            <TextdrawLayer
              modelPreviewResolver={textdrawImages?.modelPreview ?? null}
              nativeText={textdrawNativeText}
              source={mp}
              spriteResolver={textdrawImages?.sprite}
              viewport={canvasSize}
            />
          )}
        </Overlay>
      )}
      {/* Multiplayer (SA-MP) connect box + chat — a player-facing surface, so it is shown in the deploy build too (the F2 debugger is disabled there). */}
      {game && mp ? <MultiplayerPanel mp={mp} paused={paused} /> : null}
      {/* Manual class selection (M5-7) — bottom strip while the session is in class
          selection; hides on spawn (status-driven). Focus-hosted like the dialog so its
          key routing owns the keyboard; see onClassKeyDown. The host is keyboard
          ownership only: pointer-events none, or its full-viewport fixed box (z 35)
          swallows every click meant for the textdraw layer below (server character
          panels like Valrise's own "SPAWN CHARACTER" — its hit rects sit at z auto);
          the panel's own buttons carry pointer-events auto. */}
      {game && mp && classUi.selecting && classUi.info !== null && (
        <div
          onKeyDown={onClassKeyDown}
          onKeyUp={onClassKeyUp}
          ref={classHostRef}
          style={{ inset: 0, outline: 'none', position: 'fixed', zIndex: 35, pointerEvents: 'none' }}
          tabIndex={-1}
        >
          <ClassSelectPanel
            classCount={classUi.count}
            info={classUi.info}
            onCycle={cycleClass}
            onSpawn={spawnSelectedClass}
            skinName={skinNameResolver ?? (() => '')}
          />
        </div>
      )}
      {/* Server menu (RPC 76/77/78): own capture-phase key routing; suspended while a dialog is open or the game is paused. */}
      {game && mp && <MenuHost onVisibleChange={setMenuVisible} source={mp} suspended={dialog !== null || paused} />}
      {/* The open SA-MP dialog (RPC 61) — modal, centred, above every other panel. Focus-hosted
          (tabIndex) so its key routing owns the keyboard; see onDialogKeyDown. */}
      {game && mp && dialog !== null && dialogStateRef.current !== null && (
        <div
          onKeyDown={onDialogKeyDown}
          onKeyUp={onDialogKeyUp}
          ref={dialogHostRef}
          style={{ inset: 0, outline: 'none', position: 'fixed', zIndex: 40 }}
          tabIndex={-1}
        >
          <DialogPanel dialog={dialog} onSubmit={submitDialog} state={dialogStateRef.current} />
        </div>
      )}
      {game && actions && (
        <DebugOverlay actions={actions} game={game} teleports={GAME_CONFIG[gameId].teleports ?? []} />
      )}
    </>
  );
}

export function LoadOverlay({ text }: { text: string }): ReactElement {
  return (
    <div
      style={{
        alignItems: 'center',
        color: '#fff',
        display: 'flex',
        fontFamily: 'sans-serif',
        height: '100%',
        justifyContent: 'center',
        left: 0,
        position: 'fixed',
        top: 0,
        width: '100%',
      }}
    >
      {text}
    </div>
  );
}

function bootstrap(
  canvas: HTMLCanvasElement,
  fs: AssetFileSystem,
  gameId: GameId,
  onWorldReady?: () => void,
): Promise<Bootstrap> {
  bootstrapped ??= (async (): Promise<Bootstrap> => {
    const config = GAME_CONFIG[gameId];
    const game = Game.getInstance(canvas, {
      camera: {
        followDistance: 7,
        followHeight: 1.2,
        followLerp: 3,
        followMaxPolar: Math.PI / 2 - 0.05,
        followMinPolar: 0.25,
        followPolar: 1.15,
        followZoom: true,
        followZoomMax: 10,
        followZoomMin: 4,
      },
      controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD', run: 'ShiftLeft' },
      fog: { distance: 800 },
      fonts: { hud: { clock: 'SixCaps-Regular', zone: 'SixCaps-Regular' } },
      gameState: 'play',
      graphics: {
        bloom: { enabled: true, intensity: 0.7, threshold: 0.7 },
        clouds: { coverage: 0.5, opacity: 0.85 },
        // World 2dfx particle effects (plan 044) — drawDistance replaces the systems' authored
        // CULLDIST (vanilla culls fire at 35 m — too close).
        effects: { drawDistance: 150, enabled: true },
        headlights: { coronaIntensity: 0.8, coronaSize: 0.28, intensity: 1 },
        lights: { enabled: true, nightEndHour: 6, nightStartHour: 20 },
        moon: { brightness: 1, elevationDeg: 5, size: 55 },
        night: {
          coronaDrawDistance: 120,
          dynamicObjectsFill: { rim: 0.1, strength: 0.8 }, // plan 034: dynamic-object night fill
          litFade: { dawnEnd: 7, dawnStart: 6, duskEnd: 20, duskStart: 19 },
          skylight: 0.6,
          windowGlow: 1.0,
        },
        // Procedural ground clutter (procobj.dat; plan 042) — per-category, live-tunable in debug → ProcObj.
        procobj: {
          bushes: { density: 1, drawDistance: 80, enabled: true },
          cacti: { density: 1, drawDistance: 100, enabled: true },
          flowers: { density: 1, drawDistance: 50, enabled: true },
          grass: { density: 1, drawDistance: 50, enabled: true },
          rocks: { density: 1, drawDistance: 80, enabled: true },
          trees: { density: 1, drawDistance: 150, enabled: true },
          underwater: { density: 1, drawDistance: 60, enabled: true },
        },
        shadows: { enabled: true },
        sky: { density: 0.96, exposure: 0.5, weight: 0.4 },
        ssao: { enabled: true, intensity: 1.5, radius: 0.2 },
        stars: { enabled: true },
        sun: { godrays: true, godraysSize: 30, sunSize: 15 },
        toneMapping: true,
        vehicleReflection: { intensity: 0.25, preset: 'enhanced' },
        water: { darkness: 0.9, glint: 0.5, reflection: 0.2 },
        // SA prelit world (plan 038) calibration — live-tunable in debug → Atmosphere.
        worldLight: {
          dayBrightness: 0.85,
          duskBrightness: 0.45,
          lodNightAmbScale: 1.6,
          nightPrelitBrightness: 0.7,
          shadowStrength: 0.55,
        },
      },
      hud: {
        clock: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 52 },
        zone: { borderColor: '#000', borderWidth: 1, color: '#fff', fontSize: 40 },
      },
      mapViewer: false,
      movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 3.5, runSpeed: 7, walkSpeed: 2 },
      showCollision: false,
      // Diagnostics off by default. Flip to 'debug' | 'log' | 'warn' | 'error' here to stream
      // gated `log` events to the console; filter by `type` in the subscriber below.
      showLogs: false,
      staticUrl: BASE,
      // lodDrawDistance kept just past fog.distance (800): geometry is culled shortly after it's fully
      // fogged, so the distant skyline isn't rendered as pale ghosts (and it's cheaper).
      streaming: { cellSize: CELL_SIZE, collisionDrawDistance: 150, hdDrawDistance: 300, lodDrawDistance: 1000 },
      time: { secondsPerGameMinute: OFFLINE_SECONDS_PER_GAME_MINUTE },
      vehicle: { hdDistance: 80, lodDistance: 250, unloadDistance: 500 },
      weatherTransitionSeconds: OFFLINE_WEATHER_TRANSITION_SECONDS,
    });
    // Frame-allocation counters (frame-alloc audit): published as __opensaFrameStats; wraps
    // systems/plugins only while ?framestats=1 opts in.
    installFrameStats(window as unknown as { __opensaFrameStats?: FrameStatsApi }, window.location.search).attach(game);
    // Game mods (plan 039): installMod wires their per-frame update; the adapter runs their
    // decoratePart build hooks (one mod object, both registrations).
    const windMod = createWindMod();
    game.installMod(windMod);
    const adapter = new GtaSaWorldAdapter({
      cellSize: CELL_SIZE,
      // Script-gated placement groups (plan 042) — our permanent "world state". Available:
      // truthsfarm (Truth's weed farm), barriers1/2 (SF+LV unlock roadblocks — left off: the map
      // is fully open here), carter/crack (mission-state crack-palace pieces — left off).
      extraIpl: ['truthsfarm'],
      fs,
      mods: [windMod],
      // Clutter collision follows the live per-category knobs (0 when disabled) — see setProcObj.
      procObjDensityOf: (category): number => {
        const setting = game.getConfig().graphics.procobj[category];

        return setting.enabled ? setting.density : 0;
      },
      // Clutter cap per cell: over the limit, the highest-lottery placements are not rendered
      // and therefore not collided either — one budget drives both (vanilla pools at ~300 for
      // the same perf reason: physics bodies are the expensive part).
      procObjLimit: 150,
    });

    // Timecyc (sky/sun/light table by time of day) — loaded before the scene so the sky plugin has it.
    // Phase 1: a gradient sky dome from the EXTRASUNNY_LA skyTop/skyBot colours; sun/fog come next.
    const timecyc = await adapter.loadTimecyc();
    const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
    const skySample = (hour: number): SkySample => {
      const { from, t, to } = game.getWeatherBlend();
      const e = sampleTimecycBlend(timecyc, from, to, hour, t);
      const a = cloudProfile(WEATHER_NAMES[from] ?? '');
      const b = cloudProfile(WEATHER_NAMES[to] ?? '');

      return {
        amb: e.amb,
        ambObj: e.ambObj,
        cloudBottom: e.bottomClouds,
        cloudCover: lerp(a.coverage, b.coverage, t),
        cloudDark: lerp(a.darkness, b.darkness, t),
        cloudTop: e.lowClouds,
        dir: e.dir,
        skyBot: e.skyBot,
        skyTop: e.skyTop,
        spriteBright: e.spriteBright,
        spriteSize: e.spriteSize,
        sunCore: e.sunCore,
        sunCorona: e.sunCorona,
        sunSize: e.sunSize,
      };
    };
    const waterSample = (hour: number): WaterSample => {
      const { from, t, to } = game.getWeatherBlend();
      const e = sampleTimecycBlend(timecyc, from, to, hour, t);

      return {
        horizon: e.skyBot,
        sun: e.sunCore,
        water: [e.water[0], e.water[1], e.water[2]],
        waterAlpha: e.water[3] / 255,
      };
    };
    // The moon uses the SA `coronamoon` texture from particle.txd (alpha-shaped); null if it can't be loaded.
    await ensureAvailableAssets(fs, ['models/particle.txd', 'models/effectspc.txd']);
    const particleTextures = loadTxd(fs, 'models/particle.txd');
    const moonTexture = particleTextures?.get('coronamoon') ?? null;
    // Road-sign text (plan 042 item 5): the glyph atlas the sign quads UV into. Installed before
    // any cell builds, so every streamed sign model gets its text parts.
    setRoadsignFont(particleTextures?.get('roadsignfont') ?? null);
    // 2dfx particle effects (plan 044): the FX library — systems from effects.fxp + sprites from
    // effectsPC.txd. Both absent-tolerant: no files, no particles.
    const fxpText = fs.getText('models/effects.fxp');
    const fxSprites = loadTxd(fs, 'models/effectspc.txd');
    let oneShotLibrary: null | OneShotFxLibrary = null;
    if (fxpText && fxSprites) {
      const fxSystems = parseFxp(fxpText);
      setFxLibrary(fxSystems, fxSprites);
      oneShotLibrary = { systems: fxSystems, textures: fxSprites };
    }
    const sky = new SkyPlugin(skySample, () => game.getHours(), moonTexture); // sky dome + sun/moon + lights
    const reflection = new VehicleReflectionPlugin(() => game.getHours()); // sky-probe reflections on spawned cars

    // Water mesh (geometry from the adapter) loaded up front so the WaterPlugin can own its material;
    // parented under the −90°X streaming root (which `game.init` adds to the scene).
    const water = await adapter.loadWater('data/water.dat', 'models/particle.txd');
    game.getStreamingRoot().add(water);
    let waterSeconds = 0;
    game.addSystem({
      fixedUpdate(step): void {
        if (game.getConfig().gameState !== 'play') return;
        waterSeconds += step;
        const weather = game.getWeatherBlend();
        adapter.setWaterClock(waterSeconds, waterWeatherWavyness(weather.from, weather.to, weather.t));
      },
      name: 'water-surface-clock',
    });

    const waterPlugin = new WaterPlugin(
      water as Mesh,
      waterSample,
      () => game.getHours(),
      () => sky.getSunDirection(),
      () => adapter.waterClock(),
    );

    game
      .setWorldAdapter(adapter)
      .addPlugin(new FogPlugin(() => skySample(game.getHours()).skyBot)) // fog fades into the sky horizon
      .addPlugin(sky)
      .addPlugin(waterPlugin)
      .addPlugin(reflection) // vehicle env-map reflections (preset-driven)
      // Post-FX host: god rays + bloom + tone mapping + SSAO (GLOW_LAYER is hidden from its normal prepass).
      .addPlugin(new PostFxPlugin(sky.godraysSource, GLOW_LAYER));

    await loadFonts(game.getConfig().fonts); // register HUD fonts before the scene/HUD render
    await game.init();
    // Corona Points live on GLOW_LAYER (excluded from the SSAO normal prepass) — the camera must see it.
    game.getCamera().layers.enable(GLOW_LAYER);
    // Single source of truth for where the player starts: the game's spawn seeds the initial collision zone
    // (so there's ground under the drop) AND the player capsule. Clock/weather are load/session params.
    const spawn = config.playerSpawn;
    await game.loadGame(spawn, {
      radius: config.loadGame.radius,
      startMinutes: config.loadGame.startMinutes,
      weather: WEATHER_NAMES.indexOf(config.loadGame.weather),
    });

    // The model is native GTA model-space (up = +Y); `orientCharacter` stands it up in GTA Z-up under a
    // wrapper the render-sync system positions. `mainCharacter` picks the player ped from peds.ide.
    const nativeCj = gameId === 'original-extend' && CJ_ASSET_FILES.every((name) => fs.names.includes(name));
    const model = nativeCj ? await loadDefaultCjModel(fs) : await adapter.loadCharacterByModel(config.mainCharacter);
    const player = orientCharacter(model.object, PLAYER_PLACEMENT);
    let collisionStreaming!: CollisionStreamingSystem;
    let collisionView = (): Vec3 => spawn;
    const character = await setupCharacter(game, player, spawn, {
      bonesByName: model.bonesByName,
      halfExtents: config.playerHalfExtents ?? HUMAN_HALF_EXTENTS,
      preparePhysics: async (physics) => {
        collisionStreaming = new CollisionStreamingSystem(adapter, physics, () => collisionView(), game.getConfig());
        await collisionStreaming.prepareAt(spawn);
      },
      skeleton: model.skeleton,
    });
    collisionView = character.viewOf;
    game.addSystem(collisionStreaming);
    game.frameEntity(player, 12);

    // World-ready: signal once the player has landed (collision cell loaded → grounded), so the shell
    // reveals the game only after the world has settled (a fallback timer guards a delayed grounding).
    if (onWorldReady) {
      let fired = false;
      const fire = (): void => {
        if (!fired) {
          fired = true;
          onWorldReady();
        }
      };
      game.addSystem({
        name: 'world-ready',
        update: (): void => {
          if (Velocity.grounded[character.playerEid] === 1) {
            fire();
          }
        },
      });
      setTimeout(fire, WORLD_READY_TIMEOUT_MS);
    }

    // Animations: ped.ifp loaded directly (like the original), driven by the movement state machine.
    const clips = await adapter.loadAnimations('anim/ped.ifp');
    // Pass the skeleton's real root bone so the IFP root track retargets even on models that renamed it.
    const animation = new AnimationController(player, clips, character.bonesByName, character.skeleton?.bones[0]?.name);
    animation.play('idle_stance', 0);
    const animationSystem = new CharacterAnimationSystem(animation, character.playerEid, player, game.getConfig());
    game.addSystem(animationSystem);
    const animationBanks = new Map<string, Promise<void>>();
    const demandAnimationBank = (bank: string): Promise<void> => {
      let load = animationBanks.get(bank);
      if (!load) {
        load = adapter
          .loadAnimations(bank)
          .then((bankClips) => {
            for (const [name, clip] of bankClips) clips.set(name, clip);
            animationSystem.addClips(bankClips);
          })
          .catch((error: unknown) => {
            animationBanks.delete(bank);
            throw error;
          });
        animationBanks.set(bank, load);
      }

      return load;
    };
    // Non-PED animation libraries (ANIMATION_LIBRARIES_ENABLED, default off): `lib:name` clips kept apart
    // from the shared PED `clips` map above, loaded lazily through the same manifest `loadAnimations`.
    // Flag off = no store: every rig/owner below receives `undefined` and plays PED only, as before.
    const createLibraryStore = (): ReturnType<typeof createAnimationLibraryStore> => {
      const manifestNames = new Set(fs.names); // only built with the flag on (Vfs.names allocates ~20k strings)

      return createAnimationLibraryStore({
        // The melee slice's knife combo (knife:knife_1/2/3) lives in the `knife` library of the
        // weapons tier (samp-web/docs/HISTORY.md#melee-first-slice-2026-10-24) — still lazy: the tier only widens the
        // allowlist, nothing loads until something requests it (an RPC 86 or the equip demand below).
        enabledTiers: ['weapons'],
        hasLibrary: (ifpName: string): boolean => manifestNames.has(ifpName),
        loadAnimations: (ifpName: string) => adapter.loadAnimations(ifpName),
      });
    };
    const animationLibraries = ANIMATION_LIBRARIES_ENABLED ? createLibraryStore() : undefined;
    // Lazy `lib:name` clips of the local controller: each joins it on first use after a retarget proved a track
    // matches the current skeleton; a skin change carries over only the clip last played (never every loaded one).
    const localLibraryClips = createLocalLibraryClips({
      controller: animationSystem,
      libraries: animationLibraries,
      skeleton: () => ({ bonesByName: character.bonesByName, rootBoneName: character.skeleton?.bones[0]?.name }),
    });
    animationSystem.setSwimming(() => character.controllerSystem.swimmingSnapshot());
    let swimBankRequested = false;
    const wakes = new BoatWakeMesh((x, y) => adapter.waterHeightAt(x, y));
    game.addPlugin({
      dispose(): void {
        wakes.object.removeFromParent();
        wakes.dispose();
      },
      install(): void {
        game.getStreamingRoot().add(wakes.object);
      },
      name: 'boat-wakes',
    });
    game.addSystem({
      name: 'water-player-effects',
      update(): void {
        wakes.update(character.physics.boatWakeTrails());
        if (character.controllerSystem.swimmingSnapshot()?.active && !swimBankRequested) {
          swimBankRequested = true;
          void demandAnimationBank('swim.ifp').catch((error: unknown) => {
            swimBankRequested = false;
            game.getLogger().warn('physics', 'Swimming animation load failed', { error: String(error) });
          });
        }
      },
    });

    // Sound banks use the same demand-loading source; failures remain in audio.errors.
    const audio = new SfxAudioSystem({
      fileSource: async (name) => {
        await ensureAvailableAssets(fs, [name]);
        const bytes = fs.get(name);

        return bytes ? new Uint8Array(bytes) : null;
      },
    });
    audio.setMasterGain(AUDIO_MASTER_GAIN);
    // Hook tallies for browser-side verification (see AudioDiagnostics) — nobody can hear in CI.
    const audioCounts = { engineLoops: 0, footsteps: 0, gunshots: 0, pain: 0, streams: 0, streamsRejected: 0 };
    const rejectedStreamUrls: string[] = [];
    const audioStreamDiag = new AudioStreamDiagnostics({
      pageProtocol: window.location.protocol,
      warn: (message): void => console.warn(message),
    });
    (window as unknown as { __opensaAudio?: AudioDiagnostics }).__opensaAudio = {
      audio,
      counts: audioCounts,
      rejectedStreamUrls,
      streamStatus: () => audioStreamDiag.snapshot(),
    };

    // Weapons (local first; netcode later): the real data/weapon.dat when the archive has it, the
    // hardcoded SA 1.0 table otherwise. Debug grant for the demo — pistol equipped, SMG + rifle in
    // the cycle (Q / 2). Shots raycast from the camera through the crosshair and land on the public
    // hit-event bus (weapons.weapons.hits) — the seam bullet-sync will consume later. The parsed
    // index is shared with the multiplayer damage model (weapon id -> weapon.dat damage).
    const weaponIndex = loadWeaponIndex(fs.getText('data/weapon.dat'));
    // The first melee slice (samp-web/docs/NATIVE_EVIDENCE.md#melee-evidence-2026-10-23): the authored
    // melee.dat combos drive a swing on the fire path. A missing file or an
    // empty index leaves the driver inert — no swing, no wire. The same parse
    // feeds the victim-side melee watcher below.
    const meleeCombosParsed = meleeCombos(fs.getText('data/melee.dat') ?? '');
    const meleeForward = new Vector3();
    const meleeSwings: MeleeSwings = new MeleeSwings({
      combos: meleeCombosParsed,
      durationOf: (clip): number => localLibraryClips.duration(clip),
      forwardOf: (): Vec3 => {
        game.getCamera().getWorldDirection(meleeForward);

        return [meleeForward.x, -meleeForward.z, meleeForward.y]; // scene → GTA Z-up, like the shot rays
      },
      originOf: character.viewOf,
      playerBody: character.bodyHandle,
      raycast: (origin, dir, maxToi, excludeBody) => character.physics.raycast(origin, dir, maxToi, excludeBody),
      targetsOf: (): readonly WeaponHitTarget[] => weaponSystem.hitTargetsSnapshot(),
      warn: (message: string): void => {
        game.getLogger().warn('physics', message);
      },
    });
    // Victim-side melee reactions (recovered alive-selector 0x4B3A60): a partial
    // ped-block anim (hita_N flinch / KO stagger) that natively blends over
    // locomotion and auto-removes — presented on the same upper-body pose slot
    // as the attacker's swing scrub (one slot, most recent start wins: a
    // documented deviation from the native layered associations). The KO
    // branch's ApplyMoveForce shove and the flinch's CAN_EXTRACT_VELOCITY root
    // motion have no local seam and are recorded, not applied.
    let victimReactionPose: null | { clip: string; durationMs: number; startedAtMs: number } = null;
    const presentVictimReaction = (reaction: VictimMeleeReaction): null | string => {
      const nowMs = performance.now();
      const durationSeconds = localLibraryClips.duration(reaction.clip);
      if (durationSeconds <= 0) {
        return null; // clip missing from the served ped.ifp: nothing to present
      }
      victimReactionPose = { clip: reaction.clip, durationMs: Math.round(durationSeconds * 1000), startedAtMs: nowMs };

      return reaction.clip;
    };
    const victimReactionPresentation = (nowMs: number): null | { clip: string; startedAtMs: number } => {
      const pose = victimReactionPose;
      if (pose === null || nowMs - pose.startedAtMs >= pose.durationMs) {
        return null; // self-expiring like the swing scrub
      }

      return { clip: pose.clip, startedAtMs: pose.startedAtMs };
    };
    // Equipping the knife demands its animation library (flag-gated, weapons tier): the swing
    // refuses as not-loadable until `knife:knife_1` answers a duration lookup, so without this
    // the first presses after an equip race the lazy Range fetch. Re-equips re-request, which
    // the store deduplicates; a failed load retries on the next equip ('weapon-state' fires on
    // change only). Fists need nothing — fighta_* lives in ped.ifp.
    game.events.on('weapon-state', (state) => {
      if (animationLibraries === undefined) return;
      // The 2026-10-31 club/katana extension: the BBALLBAT family shares the baseball library
      // (gta-reversed gclub_1/bbbat_1 both read aBbbat_1Animations), the katana carries sword.
      if (state.name === 'KNIFE') {
        animationLibraries.request('knife').catch(() => undefined);
      } else if (state.name === 'KATANA') {
        animationLibraries.request('sword').catch(() => undefined);
      } else if (state.name === 'GOLFCLUB' || state.name === 'NIGHTSTICK' || state.name === 'BASEBALLBAT'
        || state.name === 'SHOVEL' || state.name === 'POOLCUE') {
        animationLibraries.request('baseball').catch(() => undefined);
      }
    });
    let playerControlEnabled = (): boolean => true;
    let weaponControlEnabled = (): boolean => true;
    let refreshPassengerWeaponVisual = (): void => undefined;
    let passengerVisualRefreshed = false;
    const weaponSystem = new WeaponSystem({
      camera: game.getCamera(),
      config: game.getConfig(),
      events: game.events,
      input: character.input,
      melee: meleeSwings,
      physics: character.physics,
      playerBody: character.bodyHandle,
      playerViewOf: character.viewOf,
      weapons: weaponIndex,
    });
    character.controllerSystem.setParachuteConsumption({
      capture: () => weaponSystem.parachuteToken(),
      consume: (token) => { weaponSystem.consumeParachute(token); },
    });
    weaponSystem.grant('PISTOL', 100);
    weaponSystem.grant('MP5', 120);
    weaponSystem.grant('M4', 200);
    const heldWeaponLoader = createGtaSaWeaponModelLoader(fs);
    let localWeaponVisual: null | PedWeaponVisual = null;
    const remoteWeaponVisuals = new Map<number, PedWeaponVisual>();
    const remoteWeaponBanks = new WeakMap<PedWeaponVisual, string>();
    animationSystem.setBeforePose(() => localWeaponVisual?.restore());
    animationSystem.setCrouching(() => character.controllerSystem.crouchingSnapshot());
    const weaponFacing = new Vector3();
    animationSystem.setWeapon(() => {
      const presentation = weaponSystem.presentation();
      game.getCamera().getWorldDirection(weaponFacing);
      const nowMs = performance.now();
      const swing = meleeSwings.presentation(nowMs);
      const reaction = victimReactionPresentation(nowMs);
      // One pose slot for both partial combat anims: the most recent start wins.
      const melee = composeMeleePose(swing, reaction);

      return {
        ...presentation,
        facing: Math.atan2(-weaponFacing.x, -weaponFacing.z),
        // An in-flight melee swing or victim reaction scrubs its clip on the pose channel (null between).
        melee: melee ?? undefined,
      };
    });
    let requestedWeaponBank: null | string = null;
    let parachuteBankRequested = false;
    let multiplayerSkillDefaults = false;
    let skillDefaultPlayerId: null | number = null;
    game.addSystem({
      name: weaponSystem.name,
      update: (): void => {
        if (mp.status().connection !== 'closed' && !multiplayerSkillDefaults) {
          multiplayerSkillDefaults = true;
          const supplied = new Set(weaponSystem.skillLevelsSnapshot().map((row) => row.skillType));
          for (let type = 0; type < 11; type++) {
            if (!supplied.has(type)) weaponSystem.setSkillLevel(type, 999);
          }
        }
        const localId = mp.localPlayerId();
        if (multiplayerSkillDefaults && localId !== null && localId !== skillDefaultPlayerId) {
          weaponSkills.ensureDefaults(localId, 999);
          // Worker RPC events can precede the snapshot publishing our local player id.
          for (const row of weaponSkills.snapshot()) {
            if (row.playerId === localId) weaponSystem.setSkillLevel(row.skillType, row.level);
          }
          skillDefaultPlayerId = localId;
        }
        if (mp.status().connection === 'closed' && multiplayerSkillDefaults) {
          multiplayerSkillDefaults = false;
          skillDefaultPlayerId = null;
          weaponSystem.resetSkillLevels();
          weaponSkills.clear();
        }
        passengerVisualRefreshed = false;
        refreshPassengerWeaponVisual();
        driveLocalScriptedAnimation();
        wanTick(performance.now());
        weaponSystem.setEnabled(weaponControlEnabled());
        weaponSystem.update();
        const heldInfo = weaponSystem.presentation().info;
        // The local parachute planner uses PARA_* body clips. Request the native bank when
        // armed so it is ready before deployment; the pose system falls back while loading.
        if (heldInfo?.name === 'PARACHUTE' && !parachuteBankRequested) {
          parachuteBankRequested = true;
          void demandAnimationBank('parachute.ifp').catch((error: unknown) => {
            parachuteBankRequested = false;
            game.getLogger().warn('physics', 'Parachute animation load failed', { error: String(error) });
          });
        }
        // Only instant-hit guns have a weapon animation to present; rocket/flame/rifle groups of RLAUNCHER,
        // FTHROWER, EXTINGUISHER and CAMERA must not demand a bank while merely held (no pose is sampled).
        const group = heldInfo?.fireType === 'INSTANT_HIT' ? heldInfo.animGroup : undefined;
        const mapping = group ? resolveWeaponAnimationGroup(group) : null;
        if (!mapping) requestedWeaponBank = null;
        if (mapping && mapping.bank !== requestedWeaponBank) {
          requestedWeaponBank = mapping.bank;
          void demandAnimationBank(mapping.bank).catch((error: unknown) => {
            game.getLogger().warn('physics', 'Weapon animation load failed', { error: String(error) });
          });
        }
      },
    });
    // Mouse buttons as an input source (LEFT = fire, RIGHT = aim); keyboard fallbacks (Z / L-Ctrl); C toggles crouch
    // live in the KeyboardSource, already registered by setupCharacter.
    const mouseButtons = new MouseButtonsSource(canvas);
    mouseButtons.start();
    game.addInputSource(mouseButtons);
    // While the player aims, the aim owns the follow camera: no auto-swing behind the heading and a
    // level over-the-shoulder sight line — the shot follows the camera ray, so the ordinary follow
    // tilt would aim into the ground just past the player (weapon-state fires on change only).
    game.events.on('weapon-state', (state) => game.setWeaponAiming(state.aiming));

    // Target dummies (debug → Player): 3 static peds near the player that take damage from weapon
    // hit events. Uses the same shared ped-loading seam as the local player + mp remotes
    // (adapter.loadCharacterByModel + orientCharacter) — no plugin imports.
    let dummies: null | TargetDummies = null;
    const setWeaponTargets = (enabled: boolean): void => {
      if (enabled === (dummies !== null)) {
        return;
      }
      if (enabled) {
        dummies = new TargetDummies({
          entityRoot: game.getEntityRoot(),
          hits: weaponSystem.hits,
          loadPed: async (): Promise<Object3D> => {
            const model = await adapter.loadCharacterByModel(config.mainCharacter);

            return orientCharacter(model.object, PLAYER_PLACEMENT);
          },
          origin: character.viewOf(),
          weapons: weaponSystem,
        });
        game.addSystem(dummies);
      } else if (dummies !== null) {
        game.removeSystem(dummies);
        dummies.dispose();
        dummies = null;
      }
    };

    // Multiplayer (SA-MP): the connection is owned here — the UI panel drives connect/disconnect —
    // while the plugin ticks the remote-player world once per frame. Plugin updates run after the
    // systems, so the local pose read in `localState` is the frame's final one (native GTA Z-up,
    // the protocol's own space). Everything degrades to idle while not connected.
    const mp = new MpConnection();
    // Weapon ticks may run during the async setup before destination dependencies are wired.
    // eslint-disable-next-line prefer-const
    let destinationPlacement!: DestinationPlacement;
    // Victim-side health (M3.2): the local player owns their hp (SA-MP lag compensation —
    // the victim decides). Incoming bullet relays that target us apply weapon.dat-derived
    // damage; the falling health rides the foot sync and reaching 0 self-reports RPC 53.
    const mpDamageByWeaponId = sampDamageByWeaponId(weaponIndex);
    const weaponSkills = new WeaponSkillProfiles(weaponIndex);
    /** Native rand()/32767 includes both endpoints; each receiver owns its pellet randomness. */
    const pelletRandom = (): number => Math.floor(Math.random() * 32768) / 32767;
    const mpHealth = new MpHealth(mpDamageByWeaponId);
    // Victim-side melee inference (the wire carries no strike event — see the
    // watcher's module note): per-remote fire-edge/marker tracking beside the
    // bullet take path. A detection applies through the same MpHealth ledger
    // and RPC 115 Take report below; the knockdown roll stays with the caller.
    const victimMeleeWatcher = new VictimMeleeWatcher({
      combos: meleeCombosParsed,
      modelRadius: character.halfExtents[0],
    });
    const fallingDamageEvents: {
      applied: number;
      armourAfter: number;
      armourBefore: number;
      damage: number;
      healthAfter: number;
      healthBefore: number;
      playerId: number;
      sequence: number;
      weaponId: number;
    }[] = [];
    character.controllerSystem.configureFalling((landing) => {
      if (
        landing.damage <= 0 ||
        mp.status().connection !== 'online' ||
        mp.status().session !== 'spawned' ||
        mp.spectatingOf().enabled ||
        mpScriptFrozen
      )
        return;
      const healthBefore = mpHealth.health();
      const armourBefore = mpHealth.armour();
      const applied = mpHealth.applyHit(54, 3, landing.damage);
      if (applied <= 0) return;
      // Establish cause54 before lethal health reaches the worker's death loop.
      mp.reportDamage({ bodypart: 3, damage: applied, playerId: 65535, taking: true, weaponId: 54 });
      mp.setLocalState(readLocalState());
      fallingDamageEvents.push({
        applied,
        armourAfter: mpHealth.armour(),
        armourBefore,
        damage: landing.damage,
        healthAfter: mpHealth.health(),
        healthBefore,
        playerId: 65535,
        sequence: landing.sequence,
        weaponId: 54,
      });
      if (fallingDamageEvents.length > 32) fallingDamageEvents.shift();
    });
    character.controllerSystem.configureParachuteFatal(() => {
      // PLAYER_PARACHUTE stage 2 executes a die task / 05BE, not a measured
      // damage amount. Zero health enters the existing wasted/death-sync path.
      if (mpHealth.isDead()) return; // preserve attribution of an already-lethal hit
      // [JUDGEMENT] Clear old hit attribution; unknown reason is 0xff/no killer.
      mp.clearDeathAttribution();
      mpHealth.setHealth(0);
      mp.setLocalState(readLocalState());
    });
    const swimming = new SwimmingController({ waterHeightAt: (x, y) => adapter.waterHeightAt(x, y) });
    character.controllerSystem.configureSwimming(
      swimming,
      () => mp.interior(),
      (damage) => {
        const applied = mpHealth.applyHit(53, 3, damage);
        if (applied > 0) {
          mp.reportDamage({ bodypart: 3, damage: applied, playerId: 65535, taking: true, weaponId: 53 });
        }
      },
    );
    const victimHistory = new VictimHitHistory();
    mp.onSpectate(() => {
      character.controllerSystem.resetFalling();
      victimHistory.clear(Date.now());
      weaponSystem.setEnabled(weaponControlEnabled());
    });
    const combatShots: {
      at: number;
      bodypart: null | number;
      hitId: null | number;
      pellets: null | { count: number; total: number };
      point: null | Vec3;
      weapon: number;
    }[] = [];
    const combatReceived: (ReturnType<VictimHitHistory['resolve']> & {
      armourAfter: number;
      armourBefore: number;
      at: number;
      healthAfter: number;
      healthBefore: number;
      pellets: null | { count: number; total: number };
      queueAgeMs: number;
      receivedAtMs: number;
      shooterId: number;
      weapon: number;
    })[] = [];
    /** Our special action id (0 = none; F6 toggles hands-up, RPC 88 sets it script-side). */
    let mpSpecialAction = 0;
    /**
     * A scripted facing angle (RPC 19, DEGREES) held as a RENDERER override
     * until the player moves on their own: the ECS Transform write alone is
     * overwritten by the next controller frame, so the ped never turned and
     * the game never pushed the matching heading (2026-10-17 finding 5). The
     * SESSION-side override (serverFacingAngle) clears on the first matching
     * push — readLocalState forcing this quaternion provides it — while THIS
     * one keeps the visible ped turned exactly like vanilla until input.
     */
    let mpFacingAngle: null | number = null;
    const mpEffectiveHealth = (): number => mpHealth.health();
    const mpVitals: HudVitals = {
      armour: () => mpHealth.armour(),
      breath: () => (swimming.snapshot().active ? swimming.snapshot().breathFraction : null),
      health: mpEffectiveHealth,
      isDead: (): boolean => mpEffectiveHealth() <= 0,
    };
    const pedSkins = buildPedSkinIndex(buildPedModelCatalog(fs).values());
    const localAppearance = new LocalPedAppearance({
      initial: model,
      initialSkin: nativeCj ? 0 : null,
      load: async (skin): Promise<CharacterModel> => {
        if (skin === 0) return loadDefaultCjModel(fs);
        const name = pedSkins.get(skin);
        if (!name) throw new Error(`No proven ped mapping for skin ${skin}`);

        return adapter.loadCharacterByModel(name);
      },
      onChange: (next): void => {
        localWeaponVisual?.dispose();
        localWeaponVisual = null;
        victimHistory.clear(Date.now());
        const controller = new AnimationController(next.object, clips, next.bonesByName, next.skeleton?.bones[0]?.name);
        animationSystem.setModel(controller, next.object);
        character.bonesByName = next.bonesByName;
        character.skeleton = next.skeleton;
        localLibraryClips.rebuilt();
      },
      placement: PLAYER_PLACEMENT,
      release: disposeLocalCharacterModel,
      root: player,
    });
    game.addSystem({
      name: 'mp-local-appearance',
      update(): void {
        if (mp.status().connection !== 'online') return;
        const self = mp.playersOf().find((row) => row.id === mp.localPlayerId());
        const skin = self?.skin ?? mp.classSpawnOf()?.model;
        if (skin !== undefined) localAppearance.setSkin(skin);
      },
    });
    const mpVehicleDefs = [...parseVehicleDefs(fs.getText('data/vehicles.ide') ?? '').values()];
    const mpVehicleModels = buildVehicleModelIndex(mpVehicleDefs);
    /** vehicles.ide model name -> SA-MP ModelID (the plane twin needs the numeric model). */
    const mpVehicleModelIds = new Map(mpVehicleDefs.map((def) => [def.model.toLowerCase(), def.id]));
    // Declared here (not beside info.zon further down) so the vehicle-name closure below can never read it before it exists.
    const gxt = loadGxt(fs, 'text/american.gxt');
    const mpVehicleHud = buildVehicleHudIndex(mpVehicleDefs);
    // Local driving (M3.1): entering a SERVER vehicle spawns a local physics twin bound to its
    // server vehicleId (spawned + claimed by the mp-driving system below, once the vehicle
    // machinery exists) — while the player drives it, the twin's body IS the vehicle state the
    // session broadcasts (packet 200 at InCarRate). `passenger` marks a server-forced seat ≠ 0
    // (RPC 70): received vehicle poses own the ride and packet 211 replaces foot sync.
    // `mpTwin` is written after setup; these closures only read it per frame.
    /** The driven server vehicle's health as the server knows it (pool seed → RPC 147; 0 = wrecked). */
    let mpTwinHealth = 1000;
    interface MpVehicleTwin {
      despawn: () => void;
      enterable: EnterableVehicle;
      modelId: number;
      /** The car model under the streaming root (repainted in place on RPC 96 SetColour). */
      object: Object3D;
      passenger: boolean;
      seat: number;
      streamGeneration: number | undefined;
      /** Post-exit handoff: we no longer drive, but keep simulating the car (packet 209). */
      unowned: boolean;
      vehicleId: number;
    }
    let mpTwin: MpVehicleTwin | null = null;
    // Only a locally claimed locomotive gets this state; remote/passenger vehicles never do.
    const localRail = new Map<number, { track: TrainTrack; body: TrainRailBody; length: number; height: number; clockwise: boolean }>();
    // [JUDGEMENT] Derailment is local knowledge: the wire has no bNotOnARailRoad flag.
    const derailedRail = new Set<number>(); // physics body ids of local train twins that left the rails
    const derailedTrainVehicles = new Set<number>(); // server vehicle ids this client derailed (boarding refused)
    const trainSeedTrace: Array<Record<string, unknown>> = [];
    const trainDerailTrace: Array<Record<string, unknown>> = [];
    let localDamageRevision = 0;
    const pendingDamage = new Map<string, { revision: number; state: VehicleDamageState }>();
    let localDriveByEpoch = 0;
    let localDriveByIdentity: null | string = null;
    let localDriveBySinceMs = 0;
    let localPassengerContext: WeaponCombatContext = { kind: 'blocked' };
    // Occupant drive-by (driver seat 0 or passenger). Free aim is OFF unless `?drivebyfreeaim=1` is in the page URL
    // (docs/steering-driveby-2026-11-05); off keeps the authored fixed-side barrel and camera mode 53 exactly.
    const driveByFreeAim = new URLSearchParams(window.location.search).get('drivebyfreeaim') === '1';
    let localDriveByRole: 'driver' | 'passenger' | null = null;
    let localDriveByFixed: [number, number, number] | null = null;
    let localDriveByAim: DriveByAim = { direction: null, source: 'none' };
    let mpVehicleRemovalEpoch = 0;
    const mpTwinMatchesStream = (twin: MpVehicleTwin): boolean => {
      const remote = mp.vehiclesOf().get(twin.vehicleId);

      return (
        remote !== undefined && remote.ModelID === twin.modelId && remote.StreamGeneration === twin.streamGeneration
      );
    };
    const mpEjectRetainedTwin = (twin: MpVehicleTwin): void => {
      if (
        enterVehicle.getActive() === twin.enterable &&
        mpTwinMatchesStream(twin) &&
        mpWorld.vehicleEntityOf(twin.vehicleId)?.interiorOf() === adapter.interiorOf() &&
        !destinationPlacement.isPending() &&
        mpPendingTeleport === null
      ) {
        enterVehicle.ejectToSupportedExit();
      }
    };
    const vehicleHitHistory = new VehicleHitHistory();
    const automobileBurn = new AutomobileBurn();
    const passengerAutomobileBurn = new AutomobileBurn();
    let vehicleCombatOwner: MpVehicleTwin | null = null;
    let passengerCombatOwner: MpVehicleTwin | null = null;
    let vehicleBurningMs = 0;
    let passengerBurningMs = 0;
    const vehicleCombatShots: { at: number; point: Vec3; vehicleId: number; weapon: number }[] = [];
    const vehicleCombatReceived: {
      accepted: boolean;
      at: number;
      healthAfter: number;
      healthBefore: number;
      loss: number;
      matchedAgeMs: null | number;
      reason: string;
      shooterId: number;
      vehicleId: number;
      weapon: number;
    }[] = [];
    const vehicleCombatBurns: { at: number; burningMs: number; vehicleId: number }[] = [];
    const vehicleCrashDamage: {
      at: number;
      fixedStep: number;
      healthAfter: number;
      healthBefore: number;
      intensity: number;
      motionPhase: string;
      obstacleKind: 'building' | 'object' | 'vehicle';
      vehicleId: number;
    }[] = [];
    const vehicleOccupantDeaths: {
      armourAfter: number;
      armourBefore: number;
      at: number;
      cause: 51;
      healthAfter: number;
      healthBefore: number;
      passenger: boolean;
      source: 'local-burn' | 'passenger-burn';
      vehicleId: number;
    }[] = [];
    const ownedDriverVehicle = (): MpVehicleTwin | null => {
      const twin = mpTwin;
      const status = mp.status();
      if (
        twin === null ||
        twin.passenger ||
        twin.unowned ||
        !driverVehicleCombatKind(twin.enterable.kind) ||
        !driverVehicleCombatModel(twin.modelId) ||
        status.connection !== 'online' ||
        status.session !== 'spawned' ||
        mpHealth.isDead() ||
        mp.spectatingOf().enabled ||
        !enterVehicle.isBusy() ||
        enterVehicle.getActive() !== twin.enterable ||
        !mpWorld.isVehicleClaimed(twin.vehicleId) ||
        !mpTwinMatchesStream(twin) ||
        mpWorld.vehicleEntityOf(twin.vehicleId)?.interiorOf() !== adapter.interiorOf()
      )
        return null;

      return twin;
    };
    const refreshVehicleCombatOwner = (): MpVehicleTwin | null => {
      const current = ownedDriverVehicle();
      if (current !== vehicleCombatOwner) {
        vehicleCombatOwner = current;
        vehicleHitHistory.clear(Date.now());
        automobileBurn.reset();
        vehicleBurningMs = 0;
      }

      return current;
    };
    const occupiedPassengerVehicle = (): MpVehicleTwin | null => {
      const twin = mpTwin;
      const status = mp.status();
      if (
        twin === null ||
        !twin.passenger ||
        twin.unowned ||
        !driverVehicleCombatKind(twin.enterable.kind) ||
        !driverVehicleCombatModel(twin.modelId) ||
        status.connection !== 'online' ||
        status.session !== 'spawned' ||
        mpHealth.isDead() ||
        mp.spectatingOf().enabled ||
        !enterVehicle.isBusy() ||
        enterVehicle.getActive() !== twin.enterable ||
        !mpWorld.isVehicleClaimed(twin.vehicleId) ||
        !mpTwinMatchesStream(twin) ||
        mpWorld.vehicleEntityOf(twin.vehicleId)?.interiorOf() !== adapter.interiorOf()
      )
        return null;

      return twin;
    };
    const killVehicleOccupant = (twin: MpVehicleTwin, source: 'local-burn' | 'passenger-burn'): void => {
      if (
        twin !== mpTwin ||
        mp.status().connection !== 'online' ||
        mp.status().session !== 'spawned' ||
        mp.spectatingOf().enabled
      )
        return;
      const armourBefore = mpHealth.armour();
      const healthBefore = mpHealth.health();
      const death = vehicleOccupantDeath({
        armour: armourBefore,
        health: healthBefore,
        inVehicle: enterVehicle.isSeated(),
        leavingVehicle: !enterVehicle.isSeated() && enterVehicle.isBusy(),
        sameVehicle: enterVehicle.getActive() === twin.enterable,
      });
      if (death === null) return;
      // Native VehicleDied directly kills the occupant; this is not blast damage.
      mpHealth.setHealth(death.health);
      mp.reportDamage({
        bodypart: 3,
        damage: death.healthLoss,
        playerId: 65535,
        taking: true,
        weaponId: death.weaponId,
      });
      mp.setLocalState(readLocalState());
      vehicleOccupantDeaths.push({
        armourAfter: mpHealth.armour(),
        armourBefore,
        at: Date.now(),
        cause: death.weaponId,
        healthAfter: mpHealth.health(),
        healthBefore,
        passenger: twin.passenger,
        source,
        vehicleId: twin.vehicleId,
      });
      if (vehicleOccupantDeaths.length > 32) vehicleOccupantDeaths.shift();
    };
    /**
     * Trailer link (RPC 148/149 via the world-event bus, M5-9): while WE drive
     * the cab, we stream the trailer (packet 210) from the rigid offset
     * captured at link time, and the 200's TrailerID field confirms the link
     * server-side (vehicle.cpp updateFromSync).
     */
    let mpTrailerLink: null | {
      cabId: number;
      /** Captured lazily on the first driving frame (the link can arrive while parked). */
      offsetPosition: [number, number, number] | null;
      offsetRotation: null | Quaternion;
      trailerId: number;
    } = null;
    const mpTrailerOfCab = (cabId: number): null | number =>
      mpTrailerLink !== null && mpTrailerLink.cabId === cabId ? mpTrailerLink.trailerId : null;
    // Driver-initiated hitching (docs/trailers-planes-2026-10-30 §4): the scan knows which trailers
    // are already towed (RPC 148/149) and which one a manual unhitch keeps ignored until the pair
    // separates again; KeyU releases the towed trailer while we drive the cab.
    const hitchTracker = new HitchTracker();
    const UNHITCH_KEY = 'KeyU'; // [JUDGEMENT]
    /** Plane landing-gear toggle (docs/trailers-planes-2026-10-30 §6.3). [JUDGEMENT: native = right-stick click] */
    const PLANE_GEAR_KEY = 'KeyG';
    /** The plane body the aircraft 200 fields were last built for + the nozzle word sent before it. */
    let mpPlaneSyncBody: null | number = null;
    let mpPlanePreviousNozzle = 0;
    // The victim-decided health rides every foot sync; 0 is what self-reports death (RPC 53).
    // Shared by the per-frame tick AND the incoming-bullet/effect handlers: a backgrounded victim
    // tab has no frames (rAF stopped), so damage must push state itself or the worker's sync loop
    // would never see the falling hp and death would never be reported.
    /**
     * OPEN 4 (samp-web/docs/HISTORY.md#melee-animid-2026-10-29): the wire id of the composed melee pose
     * the own ped scrubs — an attack swing clip (plain ped.ifp keys `fighta_*`
     * or the flag-gated `"<lib>:<name>"` key `knife:knife_*`, see
     * `attackClipsOf`) or a victim reaction clip (`hita_*` / `ko_skid_*` /
     * `ko_spin_*`); only ids the animation-index table itself names go out,
     * anything else stays omitted.
     */
    const swingAnimationId = (clip: string): null | number => {
      const colon = clip.indexOf(':');

      return colon === -1 ? idOfClip('ped', clip) : idOfClip(clip.slice(0, colon), clip.slice(colon + 1));
    };
    const readLocalState = (): LocalPlayerState => {
      // The active parachute phase has precedence; otherwise relay the composed
      // melee pose. With neither, omit the fields (the historical wire zeros).
      const nowMs = performance.now();
      const melee = composeMeleePose(meleeSwings.presentation(nowMs), victimReactionPresentation(nowMs));
      const parachute = character.controllerSystem.parachuteSnapshot();
      const animationId = parachute !== null
        ? parachuteAnimationId(parachute)
        : melee === null ? null : swingAnimationId(melee.clip);

      return {
        ...footControls(
          character.input,
          playerControlEnabled() && !enterVehicle.isBusy() && game.getConfig().gameState === 'play',
          weaponControlEnabled(),
        ),
        // [JUDGEMENT] No native parachute flags captured yet; retain the existing melee wire default.
        ...(animationId === null ? {} : { animationFlags: 0, animationId }),
        armour: mpHealth.armour(),
        health: mpEffectiveHealth(),
        // Spectating (M5-10): packet 212 carries the CAMERA position (scene → GTA Z-up: x, −z, y).
        position: mp.spectatingOf().enabled
          ? { x: game.getCamera().position.x, y: -game.getCamera().position.z, z: game.getCamera().position.y }
          : { x: player.position.x, y: player.position.y, z: player.position.z },
        // A scripted facing override beats the object's quaternion until the player moves.
        rotation:
          mpFacingAngle === null
            ? { w: player.quaternion.w, x: player.quaternion.x, y: player.quaternion.y, z: player.quaternion.z }
            : quatFromZAngle(mpFacingAngle),
        /** Our special action (F6 hands-up locally / RPC 88 script-set) rides the foot sync to others. */
        specialAction:
          mpSpecialAction === 0 || mpSpecialAction === 1
            ? character.controllerSystem.crouchingSnapshot().active
              ? 1
              : 0
            : mpSpecialAction,
        velocity: nativeVelocity(character.physics.getLinvel(character.bodyHandle)),
        weapon: sampWeaponId(weaponSystem.hudState().name ?? '') ?? 0,
      };
    };
    const vehicleControlsEnabled = (): boolean => playerControlEnabled() && game.getConfig().gameState === 'play';
    const readLocalVehicleState = (): LocalVehicleState | null => {
      if (
        mpTwin === null ||
        mpTwin.passenger ||
        mpTwin.unowned ||
        !mpTwinMatchesStream(mpTwin) ||
        mpWorld.vehicleEntityOf(mpTwin.vehicleId)?.interiorOf() !== adapter.interiorOf() ||
        !mpWorld.isVehicleClaimed(mpTwin.vehicleId) ||
        !enterVehicle.isBusy() ||
        enterVehicle.getActive() !== mpTwin.enterable
      ) {
        return null;
      }
      const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
      const [vx, vy, vz] = character.physics.getLinvel(mpTwin.enterable.body);

      const controls = driverControls(enterVehicle.driverInput());
      // The plane's gear/nozzle state rides the 200 as the SA-MP aircraft fields
      // (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30): the gear byte and the Hydra dword (current
      // nozzle word | previous word << 16).
      const planeWire = ((): { hydraThrustAngle?: number; landingGear?: number } => {
        if (mpTwin.enterable.kind !== 'plane') return {};
        const dynamics = character.physics.vehicleDynamicsOf(mpTwin.enterable.body);
        if (dynamics?.kind !== 'plane') return {};
        if (mpPlaneSyncBody !== mpTwin.enterable.body) {
          mpPlaneSyncBody = mpTwin.enterable.body;
          mpPlanePreviousNozzle = dynamics.nozzleWord;
        }
        const wire = {
          hydraThrustAngle: hydraThrustWire(dynamics.nozzleWord, mpPlanePreviousNozzle),
          landingGear: landingGearWire(dynamics.gearAngle),
        };
        mpPlanePreviousNozzle = dynamics.nozzleWord;

        return wire;
      })();

      return {
        ...planeWire,
        ...(mpTwin.enterable.kind === 'train' && localRail.has(mpTwin.enterable.body)
          ? { hydraThrustAngle: trainSpeedWire(derailedRail.has(mpTwin.enterable.body) ? 0 : localRail.get(mpTwin.enterable.body)!.body.state.speed) } : {}),
        ...controls,
        health: mpTwinHealth, // seeded from the pool on claim, RPC 147 SetVehicleHealth updates it
        keys:
          mpTwin.enterable.kind === 'heli'
            ? controls.keys | heliYawKeys(enterVehicle.heliInput().yaw)
            : mpTwin.enterable.kind === 'plane'
              ? controls.keys | heliYawKeys(enterVehicle.planeInput().rudder)
              : controls.keys |
                driverDriveByKeys(weaponSystem.controlIntent(), localPassengerContext.kind === 'passenger'),
        playerArmour: mpHealth.armour(),
        playerHealth: mpEffectiveHealth(),
        position: { x: position[0], y: position[1], z: position[2] },
        rotation: { w: quaternion[3], x: quaternion[0], y: quaternion[1], z: quaternion[2] },
        streamGeneration: mpTwin.streamGeneration,
        trailerId: mpTrailerOfCab(mpTwin.vehicleId) ?? 0, // the server links cab<->trailer from the driver's 200
        vehicleId: mpTwin.vehicleId,
        velocity: nativeVelocity([vx, vy, vz]),
        weapon: sampWeaponId(weaponSystem.hudState().name ?? '') ?? 0,
      };
    };
    /**
     * True once the SERVER owns the weather (SA-MP RPC 152 — the worldState
     * wiring below flips it on the first server weather). Gates the
     * city-zone-driven weather switches off while online (the server decides).
     */
    let mpServerWeather = false;
    // Online the game clock is FROZEN until the server sends RPC 30 TogglePlayerClock(1), then runs at 1 s per
    // game minute; weather changes are instant while it is frozen (server-clock-policy.ts, night-brightness report).
    let mpClock: ServerClockState = { clockOn: false, online: false };
    const setMpClock = (patch: Partial<ServerClockState>): void => {
      mpClock = { ...mpClock, ...patch };
      game.setClockRate(serverClockRate(mpClock, OFFLINE_SECONDS_PER_GAME_MINUTE));
    };
    // Worker-aware pool lookup (2026-10-16 review fix): `mp.session` exists on the DIRECT
    // (Node/test) path only — the browser runs the stack in a worker, where the `players`
    // snapshot pushes ARE the pool. Reading `mp.session` here returned null in the browser, and
    // MpWorld reaps any entity whose info is null on its first tick (no remote ped survived).
    const mpPlayerInfo = new Map<number, BoardEntry>();
    // One ped per remote/actor: streamed skin (SA-MP ModelID) → peds.ide model name, like the local player.
    // The rig retargets the SAME ped.ifp clip map the local character plays (loaded once above, shared —
    // the factory caches the retarget per skeleton shape); a model without a skeleton keeps `rig: null`
    // and every consumer falls back to its procedural stand-ins.
    const loadRemotePed = async (skin: null | number): Promise<LoadedPed> => {
      // Unpacked skins reject at the ASSET load (only the main character + the
      // explicitly packed peds exist — scripts/build-game.ts dynamicRefs): fall
      // back to the main character's model so the remote/actor still renders
      // (the nametag carries the identity); 2026-10-17 finding 2.
      let model: Awaited<ReturnType<typeof adapter.loadCharacterByModel>>;
      try {
        model =
          skin === 0 && nativeCj
            ? await loadDefaultCjModel(fs)
            : await adapter.loadCharacterByModel(resolvePedSkin(pedSkins, skin, config.mainCharacter));
      } catch {
        model = await adapter.loadCharacterByModel(config.mainCharacter);
      }
      const object = orientCharacter(model.object, PLAYER_PLACEMENT);

      return {
        object,
        release: () => disposeLocalCharacterModel(model),
        rig: createRemotePedRig(object, { clips, libraries: animationLibraries }),
      };
    };
    mp.onPlayers((rows) => {
      const live = new Set(rows.map((row) => row.id));
      for (const { playerId } of weaponSkills.snapshot()) {
        if (playerId !== mp.localPlayerId() && !live.has(playerId)) weaponSkills.remove(playerId);
      }
      mpPlayerInfo.clear();
      for (const row of rows) {
        mpPlayerInfo.set(row.id, row);
      }
    });
    const remoteVehicleCollisions = new Map<
      number,
      {
        collision: RemoteVehicleCollision;
        modelId: number;
        shapeCounts: { boxes: number; spheres: number; triangles: number };
      }
    >();
    // Vehicle tuning (RPC 96 components / paintjobs, stream-in mods): models and palette come from the packed
    // VFS with the car builder's own materials; a template is cloned per car (never shared) and painted from
    // the car's colours. Only the unmapped types (wheels, hydraulics, stereo) stay stock.
    const tuningAssets = createVehicleTuningAssets(fs, {
      buildTextureMap,
      buildVehicle,
      frameMatrix,
      parseCarcols,
      parseDff,
      parseTxd,
    });
    const vehicleTuning = new VehicleTuningController({
      loadAttachPoints: tuningAssets.loadAttachPoints,
      loadPaintjobTexture: tuningAssets.loadPaintjobTexture,
      modelNameOf: (modelId) => mpVehicleModels.get(modelId) ?? null,
      onWarn: (message) => logger.warn('vehicle', `[mp] tuning: ${message}`),
      paintRgb: tuningAssets.paintRgb,
      templates: new TuningTemplateCache(tuningAssets.loadComponentModel),
    });
    let trainTracksPromise: null | Promise<readonly TrainTrack[]> = null;
    const trainPlacementTrace: Array<Record<string, unknown>> = [];
    const trainPartSizes = new Map<number, { height: number; length: number }>(); // rail model id -> COL length / rail height
    let trainTracksLoaded: null | readonly TrainTrack[] = null;
    const mpWorld: MpWorld = new MpWorld({
      // Nametag LOS origin + screen size (R2/R8): the live camera, scene → GTA Z-up (x, −z, y).
      cameraPosition: () => {
        const p = game.getCamera().position;

        return { x: p.x, y: -p.z, z: p.y };
      },
      connection: mp,
      createBubble: createChatBubble, // chat bubbles (RPC 59) ride the nametag sprite technique
      createNametag,
      entityRoot: game.getEntityRoot(),
      // RPC 106 for a vehicle WE drive (slice 2b): the hidden remote entity never shows it,
      // so the physics twin renders the same visuals — burst-tyre wheel squash on the twin rig
      // plus panel/door deform/detach through the collision-damage system.
      claimedVehicleDamageStatus: (vehicleId, decoded, ack) => {
        const twin = mpTwin;
        if (twin === null || twin.vehicleId !== vehicleId) return;
        if (ack && ack.streamGeneration !== twin.streamGeneration) return;
        if (ack) for (const [part, transition] of pendingDamage) {
          if (transition.revision <= ack.revision) pendingDamage.delete(part);
        }
        const merged = overlayLocalDamageTransitions(decoded, pendingDamage);
        applyVehicleDamageStatusVisual(twin.object, withoutPlaneTyreDamage(merged, mpVehicleModels.get(twin.modelId) ?? ''));
        for (const action of localDamageActionsOf(merged)) {
          vehicleDamage.applyWireAction(twin.enterable.body, action.partName, action.kind, action.state);
        }
      },
      loadPed: loadRemotePed,
      // One body per server vehicle (RPC 164) — vehicles.ide ModelID → model name, parked like config cars.
      loadVehicle: async (vehicle) => {
        const entity = mpWorld.vehicleEntityOf(vehicle.VehicleID);
        const modelName = resolveVehicleModel(mpVehicleModels, vehicle.ModelID, config.vehicles[0] ?? 'admiral');
        const { colliders, collisionBounds, halfExtents, handling, object, seats } = await adapter.loadVehicle(
          modelName,
          `${vehicle.Colour1},${vehicle.Colour2}`,
        );
        if (isRailVehicleModel(vehicle.ModelID)) {
          if (collisionBounds && handling.suspensionLowerLimit !== undefined) {
            trainPartSizes.set(vehicle.ModelID, {
              height: handling.suspensionLowerLimit - collisionBounds.min[2],
              length: collisionBounds.max[1] - collisionBounds.min[1],
            });
          }
          trainTracksPromise ??= loadTrainTracks(fs).catch((error: unknown) => { trainTracksPromise = null; throw error; });
          void trainTracksPromise.then((tracks) => { trainTracksLoaded = tracks; }, () => undefined);
        }
        if ((vehicle.ModelID === 537 || vehicle.ModelID === 538 || vehicle.ModelID === 449) && entity !== null) {
          try {
            trainTracksPromise ??= loadTrainTracks(fs).catch((error: unknown) => { trainTracksPromise = null; throw error; });
            const tracks = await trainTracksPromise;
            const current = mp.vehiclesOf().get(vehicle.VehicleID);
            const stillCurrent = mpWorld.vehicleEntityOf(vehicle.VehicleID) === entity &&
              current?.ModelID === vehicle.ModelID && current.StreamGeneration === vehicle.StreamGeneration;
            const nativePose = collisionBounds && handling.suspensionLowerLimit !== undefined
              ? initialTrainTrackPose(tracks, [vehicle.Position.x, vehicle.Position.y, vehicle.Position.z], vehicle.Angle > 180, collisionBounds, handling.suspensionLowerLimit)
              : null;
            let applied = false;
            if (stillCurrent && nativePose !== null) {
              const forward = new Vector3(...nativePose.forward);
              const right = new Vector3().crossVectors(forward, new Vector3(0, 0, 1)).normalize();
              const up = new Vector3().crossVectors(right, forward);
              const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, forward, up));
              applied = entity.applyInitialRailPose({ x: nativePose.position[0], y: nativePose.position[1], z: nativePose.position[2] }, q, performance.now());
            }
            trainPlacementTrace.push({ vehicleId: vehicle.VehicleID, generation: vehicle.StreamGeneration, modelId: vehicle.ModelID, nativePose, stillCurrent, applied });
            if (trainPlacementTrace.length > 32) trainPlacementTrace.shift();
          } catch (error) {
            // [JUDGEMENT] Keep the original server pose when the rail assets or projection are unavailable.
            trainPlacementTrace.push({ vehicleId: vehicle.VehicleID, modelId: vehicle.ModelID, applied: false, error: String(error) });
            if (trainPlacementTrace.length > 32) trainPlacementTrace.shift();
          }
        }
        const shape = mpVehicleModels.has(vehicle.ModelID) ? (colliders?.shape ?? null) : null;
        const collision = new RemoteVehicleCollision(
          character.physics,
          shape,
          vehicle.Position,
          headingQuaternion(vehicle.Angle),
        );
        remoteVehicleCollisions.set(vehicle.VehicleID, {
          collision,
          modelId: vehicle.ModelID,
          shapeCounts: {
            boxes: shape?.boxes.length ?? 0,
            spheres: shape?.spheres.length ?? 0,
            triangles: (shape?.indices.length ?? 0) / 3,
          },
        });
        // The entity WRAPPER owns the transform (2026-10-16 review fix): `attach` parents the
        // model under the wrapper that is posed every frame, so the model stays at its local
        // origin — seeding the pool pose here too rendered the mesh at twice the position.
        const seat = seats.frontseat;
        const seatLocal: [number, number, number] = seat
          ? [-Math.abs(seat.elements[12]), seat.elements[13], seat.elements[14]]
          : [-0.4, 0, 0];
        const back = seats.backseat;
        // Rear row anchor for remote passengers (seats 2+); resolveSeatLocal falls back to a
        // shifted front row when the model exposes no `ped_backseat` dummy.
        const rearSeatLocal: [number, number, number] | null = back
          ? [-Math.abs(back.elements[12]), back.elements[13], back.elements[14]]
          : null;

        // Native CBike::PreRender passes VEHICLE_LIGHTS_IGNORE_DAMAGE, so bikes never read LightStatus.
        const lightDamageApplies = remoteLightDamageApplies(
          mpVehicleDefs.find((def) => def.id === vehicle.ModelID)?.type,
        );
        const lamps =
          entity === null
            ? null
            : new RemoteVehicleLampSystem(
                entity,
                { halfExtents, object },
                {
                  camera: game.getCamera(),
                  config: (): HeadlightConfig => game.getConfig().graphics.headlights,
                  glowLayer: GLOW_LAYER,
                  lightDamageApplies: () => lightDamageApplies,
                  isCurrent: (): boolean => {
                    const current = mp.vehiclesOf().get(vehicle.VehicleID);

                    return (
                      mpWorld.vehicleEntityOf(vehicle.VehicleID) === entity &&
                      current?.ModelID === vehicle.ModelID &&
                      current.StreamGeneration === vehicle.StreamGeneration
                    );
                  },
                  localInterior: (): number => adapter.interiorOf(),
                  root: game.getStreamingRoot(),
                },
              );
        if (lamps !== null) game.addSystem(lamps);

        return {
          despawn: () => {
            if (lamps !== null) {
              game.removeSystem(lamps);
              lamps.dispose();
            }
            collision.dispose();
            if (remoteVehicleCollisions.get(vehicle.VehicleID)?.collision === collision)
              remoteVehicleCollisions.delete(vehicle.VehicleID);
            object.removeFromParent(); // parented under the entity wrapper by `attach`
            disposeVehicle(object); // GPU buffers freed like the local path (stream-outs leaked them)
          },
          hold: (position, rotation) => collision.hold(position, rotation),
          model: modelName,
          object,
          rearSeatLocal,
          seatLocal,
          setCollisionEnabled: (enabled): void => collision.setCollisionEnabled(enabled),
        };
      },
      localInterior: (): number => adapter.interiorOf(),
      localState: readLocalState,
      // The driven server vehicle (physics twin), pushed every tick: while the local player
      // drives, packet 200 replaces foot sync (RPC 26/154 announce the seat changes). Input
      // becomes the SA-MP analog axes (up 0xff80 / down 0x0080 — see samp-session). Passengers
      // (RPC 70 seat ≠ 0) keep foot sync — no driving authority, so no packet 200.
      localVehicle: readLocalVehicleState,
      playerInfoOf: (playerId): null | RemotePlayerInfo => {
        const remote = mpPlayerInfo.get(playerId);

        return remote
          ? {
              color: remote.color ?? null,
              name: remote.name,
              nametagHidden: remote.nametagHidden ?? false,
              skin: remote.skin ?? null,
            }
          : null;
      },
      // RPC 70 forced seating (derby seats on spawn AND respawn): spawn the physics twin for
      // that server vehicle, claim it and force-seat the player. `mpSpawnTwin` is defined with
      // the vehicle machinery below (this fires at tick time, long after bootstrap).
      // Nametag LOS (R2): the world ray skips our own body; only vehicle chassis hits carry `body`, so MpWorld
      // skips them while server-object (kinematic) and map colliders block.
      raycastWorld: (origin, dir, maxToi) => {
        const hit = character.physics.raycast([...origin], [...dir], maxToi, character.bodyHandle);
        if (hit === null) return null;

        return hit.body !== undefined && character.physics.isVehicleBody(hit.body)
          ? { body: hit.body, toi: hit.toi }
          : { toi: hit.toi };
      },
      seatLocalPlayer: (seating) => void mpSpawnTwin(seating.vehicleId, seating.seat !== 0, true),
      tuning: vehicleTuning,
    });
    game.addPlugin(new MpPlugin(mpWorld));
    // Nametag verdict hook (the __opensaVehicleCollisions precedent): per streamed remote, the last
    // distance/LOS/anchor/vitals decision for the browser gate.
    (window as unknown as { __opensaNametags?: unknown }).__opensaNametags = {
      // The tag's backing canvas, so a gate can sample the drawn bar pixels (R6/R7 colours).
      canvasOf: (id: number): unknown =>
        (mpWorld.playerEntityOf(id)?.nametagObject() as null | { material?: { map?: { image?: unknown } } })?.material
          ?.map?.image ?? null,
      radius: (): number => mp.nameTagDrawDistance(),
      snapshot: () => mpWorld.nametagDiagnostics(),
    };
    // Read-only time/weather verdict for the browser gate (the __opensaNametags precedent).
    (window as unknown as { __opensaLighting?: unknown }).__opensaLighting = {
      snapshot: () => ({
        clockOn: mpClock.clockOn,
        // Value uploaded to the world material (written by the 'coronas' system each frame) + the sun-height factor.
        dnBalance: dnBalanceUniform.value,
        hours: game.getHours(),
        nightFactor: (sky.godraysSource.userData.night as number | undefined) ?? 0,
        online: mpClock.online,
        secondsPerGameMinute: game.getConfig().time.secondsPerGameMinute,
        toneMapping: game.getConfig().graphics.toneMapping,
        weather: game.getWeatherBlend(),
        worldDayTint: worldDayTintUniform.value.toArray(),
        worldTint: worldTintUniform.value.toArray(),
      }),
    };
    (window as unknown as { __opensaVehicleCollisions?: unknown }).__opensaVehicleCollisions = {
      root: game.getEntityRoot(),
      snapshot: (): VehicleCollisionDiagnosticsRow[] =>
        [...remoteVehicleCollisions].map(([vehicleId, row]) => {
          const collision = row.collision.snapshot();

          return {
            ...collision,
            authored: collision.status === 'ready',
            claimed: mpWorld.isVehicleClaimed(vehicleId),
            interior: mpWorld.vehicleEntityOf(vehicleId)?.interiorOf() ?? null,
            modelId: row.modelId,
            position: collision.body === null ? null : [...character.physics.readBody(collision.body).position],
            shapeCounts: { ...row.shapeCounts },
            twinBody: mpTwin?.vehicleId === vehicleId ? mpTwin.enterable.body : null,
            vehicleId,
          };
        }),
    };
    (window as unknown as { __opensaVehicleCombat?: unknown }).__opensaVehicleCombat = {
      snapshot: (): {
        burns: typeof vehicleCombatBurns;
        crashes: typeof vehicleCrashDamage;
        local: null | {
          burningMs: number;
          claimed: boolean;
          driver: boolean;
          health: number;
          modelId: number;
          passengerBurningMs: number;
          vehicleId: number;
        };
        occupants: typeof vehicleOccupantDeaths;
        received: typeof vehicleCombatReceived;
        shots: typeof vehicleCombatShots;
      } => {
        const twin = ownedDriverVehicle() ?? occupiedPassengerVehicle();

        return {
          burns: vehicleCombatBurns.map((row) => ({ ...row })),
          crashes: vehicleCrashDamage.map((row) => ({ ...row })),
          local:
            twin === null
              ? null
              : {
                  burningMs: vehicleBurningMs,
                  claimed: mpWorld.isVehicleClaimed(twin.vehicleId),
                  driver: !twin.passenger && !twin.unowned,
                  health: mpTwinHealth,
                  modelId: twin.modelId,
                  passengerBurningMs,
                  vehicleId: twin.vehicleId,
                },
          occupants: vehicleOccupantDeaths.map((row) => ({ ...row })),
          received: vehicleCombatReceived.map((row) => ({ ...row })),
          shots: vehicleCombatShots.map((row): typeof row => ({ ...row, point: [...row.point] })),
        };
      },
    };
    interface RemoteWeaponState {
      aimAt: number;
      dead: boolean;
      direction: Vector3;
      lastShotMs: null | number;
      passenger: null | {
        generation: number;
        identity: string;
        modelId: number;
        seat: number;
        side: 'left' | 'right';
        sinceMs: number;
      };
      shotSequence: number;
      task: RemoteWeaponTaskState;
      vehicleId: null | number;
      weaponId: number;
    }
    const remoteWeaponStates = new Map<number, RemoteWeaponState>();
    const receivePassengerWeapon = (state: RemoteWeaponState, data: RemotePassengerSync): void => {
      state.vehicleId = data.VehicleID;
      state.weaponId = (data.DriveBySeatAdditionalKeyWeapon >> 8) & 0x3f;
      state.dead = data.HealthArmour.x <= 0;
      const seat = data.DriveBySeatAdditionalKeyWeapon & 0x3f;
      const driveBy = (data.DriveBySeatAdditionalKeyWeapon & 0x40) !== 0;
      const car = mp.vehiclesOf().get(data.VehicleID);
      const generation = car?.StreamGeneration;
      const identity = `${data.VehicleID}:${generation}:${seat}:${state.weaponId}`;
      if (driveBy && !state.dead && seat > 0 && generation !== undefined && car !== undefined) {
        if (state.passenger?.identity !== identity) {
          state.passenger = {
            generation,
            identity,
            modelId: car.ModelID,
            seat,
            side: seat % 2 === 0 ? 'left' : 'right',
            sinceMs: performance.now(),
          };
        }
      } else state.passenger = null;
      state.task.receivePassenger(state.weaponId, driveBy && state.passenger !== null, state.dead, identity);
    };
    const renderedPassengerWeapon = (
      state: RemoteWeaponState,
      source: string | undefined,
    ): RemoteWeaponState['passenger'] => {
      if (source !== 'seated' || state.passenger === null || state.vehicleId === null) return null;
      const car = mp.vehiclesOf().get(state.vehicleId);

      return car?.StreamGeneration === state.passenger.generation &&
        car.ModelID === state.passenger.modelId &&
        mpWorld.vehicleEntityOf(state.vehicleId)?.interiorOf() === adapter.interiorOf()
        ? state.passenger
        : null;
    };
    mp.onRemoteUpdate((event) => {
      if (event.type === 'streamOut') {
        remoteWeaponStates.delete(event.playerId);
        remoteWeaponVisuals.get(event.playerId)?.dispose();
        remoteWeaponVisuals.delete(event.playerId);

        return;
      }
      if (!['aim', 'death', 'foot', 'passenger', 'remoteBullet', 'streamIn', 'vehicle'].includes(event.type)) return;
      let state = remoteWeaponStates.get(event.playerId);
      if (!state || event.type === 'streamIn') {
        state = {
          aimAt: -Infinity,
          dead: false,
          direction: new Vector3(),
          lastShotMs: null,
          passenger: null,
          shotSequence: 0,
          task: new RemoteWeaponTaskState(),
          vehicleId: null,
          weaponId: 0,
        };
        remoteWeaponStates.set(event.playerId, state);
      }
      if (event.type === 'death') {
        state.dead = true;
        state.vehicleId = null;
        state.passenger = null;
        state.task.suspend();
      } else if (event.type === 'foot') {
        state.vehicleId = null;
        state.passenger = null;
        state.weaponId = event.data.WeaponAdditionalKey & 0x3f;
        state.dead = event.data.HealthArmour.x <= 0;
        state.task.receiveFoot(state.weaponId, event.data.SpecialAction, state.dead);
      } else if (event.type === 'vehicle') {
        state.vehicleId = event.data.VehicleID;
        state.passenger = null;
        state.weaponId = event.data.AdditionalKeyWeapon & 0x3f;
        state.dead = event.data.PlayerHealthArmour.x <= 0;
        state.task.suspend();
      } else if (event.type === 'passenger') {
        receivePassengerWeapon(state, event.data);
      } else if (event.type === 'aim') {
        state.aimAt = isWeaponAimCameraMode(event.data.CamMode) ? performance.now() : -Infinity;
        state.task.receiveAim(event.data.ZoomWepState, performance.now());
        state.direction.set(event.data.CamFrontVector.x, event.data.CamFrontVector.z, -event.data.CamFrontVector.y);
      } else if (event.type === 'remoteBullet') {
        state.weaponId = event.data.WeaponID;
        state.lastShotMs = performance.now();
        state.shotSequence++;
      }
    });
    const updateRemoteWeaponVisual = (playerId: number, state: RemoteWeaponState): boolean => {
      const rig = mpWorld.playerEntityOf(playerId)?.rigOf();
      const root = rig?.rootOf();
      if (!rig || !root) return false;
      let visual = remoteWeaponVisuals.get(playerId);
      if (!visual || visual.ped !== root) {
        visual?.dispose();
        visual = new PedWeaponVisual(root, game.getEntityRoot(), heldWeaponLoader, clips);
        remoteWeaponVisuals.set(playerId, visual);
        rig.setBeforePose(() => visual?.restore());
      }
      const profile = weaponSkills.info(playerId, state.weaponId);
      const source = rig.decisionOf()?.source;
      const passenger = renderedPassengerWeapon(state, source);
      // A held melee/throwable weapon stays drawn through its own swing animation (native render never hides it for animations).
      const visible =
        !state.dead &&
        (passenger !== null ||
          source === 'aim' ||
          source === 'crouch' ||
          source === 'locomotion' ||
          (source === 'animation' && isHeldNonFirearm(state.weaponId)));
      if (passenger !== null && !driveByBankRequested) requestDriveByBank();
      const mapping = profile ? resolveWeaponAnimationGroup(profile.animGroup) : null;
      // A missing remote bank must not restart its request every render frame.
      if (mapping && remoteWeaponBanks.get(visual) !== mapping.bank) {
        remoteWeaponBanks.set(visual, mapping.bank);
        if (!animationBanks.has(mapping.bank)) void demandAnimationBank(mapping.bank).catch(() => undefined);
      }
      visual.update(
        {
          ...state.task.snapshot(performance.now(), profile),
          aiming: performance.now() - state.aimAt < 500,
          direction: state.direction,
          driveByIdentity: passenger?.identity,
          driveBySide: passenger?.side,
          driveBySinceMs: passenger?.sinceMs,
          lastShotMs: state.lastShotMs,
          nowMs: performance.now(),
          profile,
          seatRole: source === 'seated' ? (passenger !== null ? 'passenger' : 'driver') : null,
          shotSequence: state.shotSequence,
          visible,
          weaponId: state.weaponId,
        },
        true,
      );

      return true;
    };
    game.addPlugin({
      dispose: () => {
        localWeaponVisual?.dispose();
        for (const visual of remoteWeaponVisuals.values()) visual.dispose();
        remoteWeaponVisuals.clear();
      },
      install: () => undefined,
      name: 'held-weapons-and-aim',
      update: () => {
        localWeaponVisual ??= new PedWeaponVisual(player, game.getEntityRoot(), heldWeaponLoader, clips);
        const presentation = weaponSystem.presentation();
        const session = mp.status();
        game.getCamera().getWorldDirection(weaponFacing);
        const localVisible =
          (session.connection === 'closed' || session.session === 'spawned') &&
          !mpHealth.isDead() &&
          !mp.spectatingOf().enabled &&
          !swimming.snapshot().active &&
          !enterVehicle.isSeated();
        if (!passengerVisualRefreshed)
          localWeaponVisual.update({
            aiming: presentation.aiming,
            crouching: character.controllerSystem.crouchingSnapshot().active,
            direction: weaponFacing,
            lastShotMs: presentation.lastAcceptedShotMs,
            mode: animationSystem.weaponSnapshot().mode,
            nowMs: performance.now(),
            profile: presentation.info,
            shotSequence: presentation.acceptedShotSequence,
            visible: localVisible,
            weaponId: sampWeaponId(presentation.weaponName ?? '') ?? 0,
          });
        const active = new Set<number>();
        for (const [playerId, state] of remoteWeaponStates) {
          if (updateRemoteWeaponVisual(playerId, state)) active.add(playerId);
        }
        for (const [playerId, visual] of remoteWeaponVisuals) {
          if (!active.has(playerId)) {
            visual.dispose();
            remoteWeaponVisuals.delete(playerId);
          }
        }
      },
    });
    (window as unknown as { __opensaHeldWeapons?: unknown }).__opensaHeldWeapons = {
      root: game.getEntityRoot(),
      snapshot: () => ({
        local: localWeaponVisual?.snapshot() ?? null,
        remote: [...remoteWeaponVisuals].map(([playerId, visual]) => ({
          playerId,
          ...visual.snapshot(),
          dead: remoteWeaponStates.get(playerId)?.dead ?? null,
          receivedWeaponId: remoteWeaponStates.get(playerId)?.weaponId ?? null,
          rigSource: mpWorld.playerEntityOf(playerId)?.rigOf()?.decisionOf()?.source ?? null,
          task:
            remoteWeaponStates
              .get(playerId)
              ?.task.snapshot(
                performance.now(),
                weaponSkills.info(playerId, remoteWeaponStates.get(playerId)?.weaponId ?? 0),
              ) ?? null,
        })),
      }),
    };
    const radarHeadingQuat: [number, number, number, number] = [0, 0, 0, 1];
    // The live GTA heading ([ped+0x558] convention, same source as readLocalState's rotation) —
    // shared by the 60 Hz radar view and the melee reaction's direction quarter; allocation-free.
    const liveLocalGtaHeading = (): number => {
      const q = mpFacingAngle === null ? player.quaternion : quatFromZAngle(mpFacingAngle);
      radarHeadingQuat[0] = q.x;
      radarHeadingQuat[1] = q.y;
      radarHeadingQuat[2] = q.z;
      radarHeadingQuat[3] = q.w;

      return headingFromQuat(radarHeadingQuat);
    };
    const radar = createRadarSource({
      connection: mp,
      localHeading: liveLocalGtaHeading,
      localState: readLocalState,
      // Native speed zoom: the driven vehicle's speed (null on foot, as a passenger, and after the post-exit handoff).
      localVehicle: () => {
        const state = readLocalVehicleState();

        return state === null || mpTwin === null ? null : radarVehicleOf(state, mpVehicleHud.get(mpTwin.modelId));
      },
      playerEntityOf: (id) => mpWorld.playerEntityOf(id),
      players: () => mpPlayerInfo.values(),
    });

    // Script-created server world state (M5a): objects (RPC 44/47/99/122/45/46) and pickups
    // (95/63) relayed verbatim by the session — field names match the frozen codecs, so this is
    // a direct relay into the renderer systems. Objects AND pickups resolve their numeric ModelID
    // through one shared adapter packed-IDE loader (unpacked models keep the primitive box /
    // the tinted diamond marker).
    const pedRootOf = (playerId: number): null | Object3D => {
      if (playerId === mp.localPlayerId()) return player;

      return mpWorld.playerEntityOf(playerId)?.wrapper ?? null;
    };
    const nativeTargetOf = (object: Object3D, identity: object): RootAttachmentTarget => {
      const root = game.getEntityRoot();
      root.updateWorldMatrix(true, false);
      object.updateWorldMatrix(true, false);

      return { identity, matrix: new Matrix4().copy(root.matrixWorld).invert().multiply(object.matrixWorld) };
    };
    const playerAttachments = new PlayerAttachmentsSystem({
      loadModel: adapter.objectModelLoader(),
      resolveBoneWorldMatrix: (playerId, boneId) => resolvePedBoneWorldMatrix(pedRootOf(playerId), boneId),
      root: game.getEntityRoot(),
    });
    mp.onPlayers((rows) => {
      const live = new Set(rows.map((row) => row.id));
      for (const playerId of new Set(playerAttachments.snapshot().map((entry) => entry.playerId))) {
        if (playerId !== mp.localPlayerId() && !live.has(playerId)) playerAttachments.removePlayer(playerId);
      }
    });
    const serverModelLoader = adapter.objectModelLoader();
    const serverObjects = new ServerObjectsSystem({
      entityRoot: game.getEntityRoot(),
      loadMaterialTexture: createObjectMaterialTextureLoader(fs),
      loadObjectCollision: adapter.objectCollisionLoader(),
      loadObjectModel: serverModelLoader,
      now: () => performance.now(),
      objectPhysics: character.physics,
      resolvePlayerTransform: (playerId): null | RootAttachmentTarget => {
        const root = pedRootOf(playerId);

        return root === null ? null : nativeTargetOf(root, root);
      },
      resolveVehicleTransform: (vehicleId): null | RootAttachmentTarget => {
        if (!mp.vehiclesOf().has(vehicleId)) return null;
        if (mpTwin?.vehicleId === vehicleId) {
          const pose = character.physics.readBody(mpTwin.enterable.body);

          return {
            identity: mpTwin,
            matrix: new Matrix4().compose(
              new Vector3(...pose.position),
              new Quaternion(...pose.quaternion),
              new Vector3(1, 1, 1),
            ),
          };
        }
        const entity = mpWorld.vehicleEntityOf(vehicleId);

        return entity === null ? null : nativeTargetOf(entity.wrapper, entity);
      },
    });
    const serverPickups = new PickupsSystem({
      entityRoot: game.getEntityRoot(),
      loadModel: serverModelLoader,
      now: () => performance.now(),
    });
    game.addSystem(serverObjects);
    // MpPlugin advances remote animation after systems; attachments need that exact pose before draw.
    game.addPlugin({
      dispose: () => playerAttachments.dispose(),
      install: () => undefined,
      name: 'player-object-attachments',
      update: () => {
        serverObjects.refreshAttachments();
        playerAttachments.update();
        if (
          mp.status().connection === 'online' &&
          mp.status().session === 'spawned' &&
          !mp.spectatingOf().enabled &&
          !mpHealth.isDead()
        ) {
          victimHistory.record(Date.now(), character.viewOf(), samplePedHitZones(player));
        }
      },
    });
    game.addSystem(serverPickups);
    // Pickup-interaction state (see the mp-pickups system below): the streamed-in
    // pickups keyed by their CLIENT-mapped RPC 95 id + which ids still owe a 131.
    const serverPickupData = new Map<number, PlayerCreatePickup>();
    const pickupArmed = new Set<number>();
    /** Planar metres at which walking onto a pickup reports RPC 131 (SA's own ~1.5 m bubble). */
    const PICKUP_TRIGGER_RADIUS = 1.5;
    /** Leaving this far re-arms a pickup (~2x trigger — hysteresis, no spam). */
    const PICKUP_REARM_RADIUS = 3;
    const oneShotFx =
      oneShotLibrary === null ? null : new OneShotFx({ library: oneShotLibrary, parent: game.getEntityRoot() });
    // The RPC 79 camera shake + light flash (roadmap 6.4; rules in samp-web/docs/NATIVE_EVIDENCE.md#explosions-sound-2026-10-30 §1). The
    // shake offsets are applied by this plugin AFTER `cameraController.update` recomputes the follow position —
    // anything applied earlier is recomputed away. The previous frame's offset is removed first, so the
    // application stays idempotent under the controllers that ease instead of reset (script camera, fly).
    const cameraShake = new CameraShake();
    const explosionFlash = new ExplosionFlashFx({ parent: game.getEntityRoot() });
    const shakeCamera = game.getCamera();
    let appliedShake: ShakeOffset = [0, 0, 0];
    game.addPlugin({
      dispose: (): void => {
        shakeCamera.position.x -= appliedShake[0];
        shakeCamera.position.y -= appliedShake[1];
        shakeCamera.position.z -= appliedShake[2];
        appliedShake = [0, 0, 0];
        explosionFlash.dispose();
      },
      install: (): void => undefined,
      name: 'explosion-shake-flash',
      update: (context): void => {
        explosionFlash.setEnabled(game.getConfig().graphics.effects.enabled);
        explosionFlash.update(context.clock.delta);
        shakeCamera.position.x -= appliedShake[0];
        shakeCamera.position.y -= appliedShake[1];
        shakeCamera.position.z -= appliedShake[2];
        appliedShake = cameraShake.update(context.clock.delta);
        shakeCamera.position.x += appliedShake[0];
        shakeCamera.position.y += appliedShake[1];
        shakeCamera.position.z += appliedShake[2];
      },
    });
    let lastExplosionAt: [number, number, number] | null = null;
    // RPC83 PROBE (temporary, 2026-10-31): ledger of DOM clicks (real hit-test winner) and the
    // worker's RPC 83 send decisions, answering whether the Valrise "SPAWN CHARACTER" click
    // produced an outgoing RPC 83 (samp-web/docs/HISTORY.md#rp-registration-runs-2026-10-30
    // §RPC 83 delivery probe). Read via window.__opensaMp.rpc83(); capped, oldest dropped.
    const rpc83Probe: Record<string, unknown>[] = [];
    const rpc83Push = (entry: Record<string, unknown>): void => {
      rpc83Probe.push(entry);
      if (rpc83Probe.length > 64) rpc83Probe.shift();
      // Mirror into the driver's 1 Hz drained meter (samples.jsonl) so the ledger
      // survives the run's teardown; absent outside verify-public runs.
      const meter = (window as unknown as { __publicRunMeter?: { events: unknown[] } }).__publicRunMeter;
      if (meter && Array.isArray(meter.events) && meter.events.length < 3000) meter.events.push({ t: Date.now(), ...entry });
    };
    (window as unknown as { __opensaRpc83Probe?: Record<string, unknown>[] }).__opensaRpc83Probe = rpc83Probe;
    window.addEventListener(
      'pointerdown',
      (event) => {
        const el = document.elementFromPoint(event.clientX, event.clientY);
        const hit = el?.closest('[data-textdraw-hit]');
        const chain: string[] = [];
        let node: Element | null | undefined = el;
        for (let i = 0; node !== null && node !== undefined && i < 4; i += 1, node = node.parentElement) {
          chain.push(`${node.tagName.toLowerCase()}${node.className ? `.${String(node.className).slice(0, 48)}` : ''}`);
        }
        rpc83Push({
          at: Date.now(),
          chain,
          hitKey: hit?.getAttribute('data-textdraw-hit') ?? null,
          kind: 'click',
          x: event.clientX,
          y: event.clientY,
        });
      },
      true,
    );
    (window as unknown as { __opensaExplosionFx?: unknown }).__opensaExplosionFx = {
      cameraPosition: (): [number, number, number] => {
        const { x, y, z } = shakeCamera.position;

        return [x, y, z];
      },
      flash: (): ExplosionFlashStats => explosionFlash.stats(),
      lastSpawn: () => lastExplosionAt,
      shake: () => ({ force: cameraShake.currentForce }),
      stats: () => oneShotFx?.stats() ?? null,
    };
    if (oneShotFx !== null) {
      game.addSystem({
        name: 'oneshot-fx',
        update(delta: number): void {
          oneShotFx.setEnabled(game.getConfig().graphics.effects.enabled);
          oneShotFx.update(delta);
        },
      });
    }
    // Firearm muzzle smoke (docs/weapon-area-ammo-2026-11-05 section 3): `Fx_c::TriggerGunshot` 0x4A0DE0 plays `gunsmoke`
    // for every shot that reaches it; the `gunflash` system is skipped for a shooter whose weapon model owns the
    // `gunflash` frame (doGunflash = 0), which is every held firearm drawn here. Local shots use the weapon bus, remote
    // shots the relayed packet 206 (no new wire). Own pool so gunfire cannot evict explosion instances.
    // [JUDGEMENT] origin = the authored gunflash frame of the held model (never a guess: no model, no smoke), world-fixed
    // emission (the native matrix orientation is not applied by OneShotFx).
    const gunFx =
      oneShotLibrary === null
        ? null
        : new OneShotFx({
            library: oneShotLibrary,
            maxActive: 12,
            maxParticlesPerLayer: 24,
            parent: game.getEntityRoot(),
          });
    const gunSmoke = { last: null as [number, number, number] | null, local: 0, remote: 0 };
    // Wave 3: flash + light stand-in + brass; the planner owns the gates (types, 625 sq m, repeat window, 10 m brass).
    const gunfire = new GunfireFx({
      parent: game.getEntityRoot(),
      textures: { casing: oneShotLibrary?.textures.get('gunshell') },
    });
    const fireGunfire = (shot: GunfireShot, source: 'local' | 'remote'): void => {
      const plan = gunfire.fire(shot, performance.now());
      if (!plan.smoke || plan.position === null || gunFx === null) return;
      if (gunFx.spawn(GUNSHOT_SMOKE_SYSTEM, plan.position, { length: GUNSHOT_SMOKE_EMISSION_S })) {
        gunSmoke[source] += 1;
        gunSmoke.last = [plan.position[0], plan.position[1], plan.position[2]];
      }
    };
    const cameraGta = (): Vec3 => {
      const eye = game.getCamera().position;

      return [eye.x, -eye.z, eye.y];
    };
    weaponSystem.hits.on('weaponShot', (shot) => {
      const weaponId = sampWeaponId(shot.weapon);
      if (weaponId === undefined) return;
      fireGunfire(
        {
          cameraPosition: cameraGta(),
          direction: shot.dir,
          fireDelayMs: weaponSkills.info(mp.localPlayerId() ?? -1, weaponId)?.fireDelayMs,
          muzzle: localWeaponVisual?.muzzlePosition() ?? null,
          origin: null, // local: never the ray origin (may be the eye); no model muzzle = no effect (previous contract)
          shooterKey: 'local',
          weaponId,
        },
        'local',
      );
    });
    game.addSystem({
      name: 'gunfire-fx',
      update(delta: number): void {
        gunfire.setEnabled(game.getConfig().graphics.effects.enabled);
        gunfire.update(delta);
      },
    });
    if (gunFx !== null) {
      game.addSystem({
        name: 'gunshot-fx',
        update(delta: number): void {
          gunFx.setEnabled(game.getConfig().graphics.effects.enabled);
          gunFx.update(delta);
        },
      });
    }
    (window as unknown as { __opensaGunshotFx?: unknown }).__opensaGunshotFx = {
      counts: () => ({ last: gunSmoke.last, local: gunSmoke.local, remote: gunSmoke.remote }),
      gunfire: () => gunfire.stats(),
      stats: () => gunFx?.stats() ?? null,
    };
    // Weapon-fire FX (samp-web/docs/NATIVE_EVIDENCE.md#weapon-effects-evidence-2026-10-30 §5/§6 items 2-4): the attached looping
    // systems — flamethrower/spraycan/extinguisher streams (fire-loop) and the molotov hand flame
    // (held-loop) — plus the one-shot camera flash, which rides the `oneShotFx` instance above on a
    // fire-bit EDGE with weapon 43 (CWeapon::TakePhotograph creates it at the firing point and
    // PlayAndKills it). Rules + placements in effects/weapon-fire-rules.ts; the camera flash for the
    // LOCAL player is presentation-only: fire intent drives these visuals, not damage or ammo use.
    // See evidence README §9 for the explicit approximation and remaining native gaps.
    const weaponAttachedFx =
      oneShotLibrary === null
        ? null
        : new WeaponAttachedFx({
            glowLayer: GLOW_LAYER,
            library: oneShotLibrary,
            parent: game.getEntityRoot(),
            viewportUniform: particleViewportUniform,
          });
    interface RemoteFireFxState {
      aimFront: [number, number, number] | null;
      fire: boolean;
      heading: number;
      lastAimMs: number;
      weaponId: number;
    }
    const remoteFireFxStates = new Map<number, RemoteFireFxState>();
    let localFxPreviousFire = false;
    let localCamFlashCount = 0;
    let camFlashCount = 0;
    let lastCamFlash: [number, number, number] | null = null;
    // Scratch placements for stops and scratch matrices for the molotov hand matrix (never re-entrant).
    const fireFxIdlePlacement = { kind: 'matrix' as const, matrix: new Matrix4() };
    const fireFxInverseRoot = new Matrix4();
    const fireFxHandMatrix = new Matrix4();
    const fireFxFrame = (
      position: readonly [number, number, number],
      direction: readonly [number, number, number],
    ): {
      direction: readonly [number, number, number];
      kind: 'frame';
      position: readonly [number, number, number];
    } => ({ direction, kind: 'frame', position });
    mp.onRemoteUpdate((event) => {
      if (event.type === 'streamOut') {
        remoteFireFxStates.delete(event.playerId);
        weaponAttachedFx?.serve(`r${event.playerId}`, null, fireFxIdlePlacement);
        weaponAttachedFx?.serve(`r${event.playerId}:hand`, null, fireFxIdlePlacement);

        return;
      }
      if (event.type !== 'aim' && event.type !== 'foot') {
        return;
      }
      const state = remoteFireFxStates.get(event.playerId);
      if (event.type === 'aim') {
        if (state !== undefined) {
          state.aimFront = [event.data.CamFrontVector.x, event.data.CamFrontVector.y, event.data.CamFrontVector.z];
          state.lastAimMs = performance.now();
        }

        return;
      }
      const fire = isWeaponFireHeld(event.data.Keys);
      const heading = headingFromQuat([
        event.data.Rotation.x,
        event.data.Rotation.y,
        event.data.Rotation.z,
        event.data.Rotation.w,
      ]);
      const weaponId = event.data.WeaponAdditionalKey & 0x3f;
      if (state === undefined) {
        // Seed the baseline like the melee watcher: a remote streamed in already holding fire is
        // not an edge, so the first observation never fires the camera flash.
        remoteFireFxStates.set(event.playerId, { aimFront: null, fire, heading, lastAimMs: 0, weaponId });

        return;
      }
      const edge = fire && !state.fire;
      state.fire = fire;
      state.heading = heading;
      state.weaponId = weaponId;
      if (edge && weaponId === 43 && event.data.HealthArmour.x > 0) {
        // TakePhotograph 0x73C1F0: one-shot camflash at the firing point = ped matrix × (0, 0, 0.6).
        const wrapper = mpWorld.playerEntityOf(event.playerId)?.wrapper;
        if (wrapper !== undefined) {
          const at: [number, number, number] = [wrapper.position.x, wrapper.position.y, wrapper.position.z + 0.6];
          if (oneShotFx?.spawn('camflash', at) === true) {
            camFlashCount += 1;
            lastCamFlash = at;
          }
        }
      }
    });
    game.addPlugin({
      dispose: (): void => {
        remoteFireFxStates.clear();
        weaponAttachedFx?.dispose();
      },
      install: (): void => undefined,
      name: 'weapon-fire-fx',
      update: (context): void => {
        if (weaponAttachedFx === null) {
          return;
        }
        weaponAttachedFx.setEnabled(game.getConfig().graphics.effects.enabled);
        const entityRoot = game.getEntityRoot();
        entityRoot.updateWorldMatrix(true, false);
        fireFxInverseRoot.copy(entityRoot.matrixWorld).invert();
        const now = performance.now();
        // Molotov hand flame: the gate IS the held model (created at arming, removed by
        // RemoveWeaponModel — evidence README §2); the placement is the R_HAND bone matrix the held
        // snapshot already resolves, mapped into the entity-root-local (GTA) space.
        const handFlame = (
          holderId: string,
          held: null | ReturnType<PedWeaponVisual['snapshot']>['heldWeapon'],
        ): void => {
          const hand =
            held !== null && held.status === 'ready'
              ? held.instances.find((instance) => instance.hand === 'right')
              : undefined;
          if (hand !== undefined && hand.visible && hand.handMatrixWorld !== null) {
            weaponAttachedFx.serve(holderId, 'molotov_flame', {
              kind: 'matrix',
              matrix: fireFxHandMatrix.fromArray(hand.handMatrixWorld).premultiply(fireFxInverseRoot),
            });
          } else {
            weaponAttachedFx.serve(holderId, null, fireFxIdlePlacement);
          }
        };
        for (const [playerId, state] of remoteWeaponStates) {
          const effect = weaponFireEffectOf(state.weaponId);
          const rec = remoteFireFxStates.get(playerId);
          if (effect === null || rec === undefined) {
            weaponAttachedFx.serve(`r${playerId}`, null, fireFxIdlePlacement);
            weaponAttachedFx.serve(`r${playerId}:hand`, null, fireFxIdlePlacement);

            continue;
          }
          if (effect.mode === 'fire-loop') {
            // AREA_EFFECT stream: Keys & 4 held, on foot (a foot sync clears the vehicle id), alive;
            // origin = ped + the weapon.dat fire offset at the synced heading, direction = the fresh
            // aim front vector (pitch included) or the heading forward (evidence README §3).
            const aimFront = now - rec.lastAimMs < AIM_DIRECTION_FRESH_MS ? rec.aimFront : null;
            const wrapper = mpWorld.playerEntityOf(playerId)?.wrapper;
            const active = wrapper !== undefined && state.vehicleId === null && !state.dead && rec.fire;
            if (active && wrapper !== undefined) {
              const position = gtaFirePoint(
                [wrapper.position.x, wrapper.position.y, wrapper.position.z],
                rec.heading,
                effect.fireOffset,
              );
              weaponAttachedFx.serve(
                `r${playerId}`,
                effect.system,
                fireFxFrame(position, gtaFireDirection(rec.heading, aimFront, aimFront !== null)),
              );
            } else {
              weaponAttachedFx.serve(`r${playerId}`, null, fireFxIdlePlacement);
            }
          } else if (effect.mode === 'held-loop') {
            handFlame(`r${playerId}:hand`, remoteWeaponVisuals.get(playerId)?.snapshot().heldWeapon ?? null);
          }
        }
        // AREA_EFFECT (37/41/42): the stream follows the rounds WeaponSystem accepted (local clip/total spend,
        // 0x7428FB reload, cadence; docs/weapon-area-ammo-2026-11-05) - still no shot event, 206, damage or paint.
        // [JUDGEMENT] The camera flash stays on the permitted fire intent: no MODE_CAMERA/photo task exists here and
        // native TakePhotograph spends no ammunition outside it.
        const localIntent = weaponSystem.controlIntent();
        const localHud = weaponSystem.hudState();
        const localPresentation = weaponSystem.presentation();
        const localId = sampWeaponId(localPresentation.weaponName ?? '') ?? 0;
        const localEffect = weaponFireEffectOf(localId);
        const localFire = localIntent.fire && playerControlEnabled() && weaponControlEnabled() &&
          !enterVehicle.isBusy() && !mpHealth.isDead() && !mp.spectatingOf().enabled &&
          !swimming.snapshot().active &&
          (localEffect?.mode === 'fire-loop' ? localPresentation.areaFiring : localHud.clip + localHud.reserve > 0);
        const localEdge = localFire && !localFxPreviousFire;
        localFxPreviousFire = localFire;
        const localPosition: [number, number, number] = [player.position.x, player.position.y, player.position.z];
        const localHeading = liveLocalGtaHeading();
        if (localFire && localEffect?.mode === 'fire-loop') {
          game.getCamera().getWorldDirection(weaponFacing);
          const aimDirection: [number, number, number] = [weaponFacing.x, -weaponFacing.z, weaponFacing.y];
          weaponAttachedFx.serve('local:fire', localEffect.system, fireFxFrame(
            gtaFirePoint(localPosition, localHeading, localEffect.fireOffset),
            gtaFireDirection(localHeading, aimDirection, localIntent.aim),
          ));
        } else {
          weaponAttachedFx.serve('local:fire', null, fireFxIdlePlacement);
        }
        if (localEdge && localEffect?.mode === 'fire-once') {
          const at = gtaFirePoint(localPosition, localHeading, localEffect.fireOffset);
          if (oneShotFx?.spawn(localEffect.system, at) === true) {
            camFlashCount += 1;
            localCamFlashCount += 1;
            lastCamFlash = at;
          }
        }
        const localHeld = localWeaponVisual?.snapshot().heldWeapon ?? null;
        if (localHeld !== null && (sampWeaponId(weaponSystem.presentation().weaponName ?? '') ?? 0) === 18) {
          handFlame('local:hand', localHeld);
        } else {
          weaponAttachedFx.serve('local:hand', null, fireFxIdlePlacement);
        }
        weaponAttachedFx.update(context.clock.delta);
      },
    });
    (window as unknown as { __opensaWeaponFireFx?: unknown }).__opensaWeaponFireFx = {
      attached: () => weaponAttachedFx?.stats() ?? null,
      cameraFlash: () => ({ count: camFlashCount, last: lastCamFlash, localCount: localCamFlashCount }),
      instances: () => weaponAttachedFx?.keysOf() ?? [],
      keys: () =>
        Object.fromEntries(
          [...remoteFireFxStates].map(([id, rec]) => [
            id,
            { fire: rec.fire, heading: rec.heading, weaponId: rec.weaponId },
          ]),
        ),
    };
    mp.onWorldEvent((event) => {
      switch (event.type) {
        case 'attachedObject':
          playerAttachments.set(event.data);

          return;
        case 'textdrawClickResult':
          // RPC83 PROBE (temporary): the worker session's RPC 83 send decision. `type`
          // carries the verdict because the verify-public driver logs drained meter rows
          // as `event <kind> <type>` — the payload lands in run.log unchanged.
          rpc83Push({
            kind: 'rpc83',
            ...event.data,
            type: `sent=${event.data.sent} rawId=${event.data.rawId}${event.data.reason === null ? '' : ` reason=${event.data.reason}`}`,
          });

          return;
        case 'attachObjectToPlayer':
          serverObjects.attachToPlayer(event.data);

          return;
        case 'explosion': {
          // RPC 79: the TYPE picks the FX system; the wire "radius" is the native camera-shake argument
          // (samp-web/docs/NATIVE_EVIDENCE.md#explosions-sound-2026-10-30 §1). Sound stays the provisional GENRL explosions sample 0.
          const { x, y, z } = event.data.vec;
          const plan = planExplosion(event.data, character.viewOf());
          if (plan.system !== null && !plan.culled && oneShotFx?.spawn(plan.system, [x, y, z]) === true) {
            lastExplosionAt = [x, y, z];
          }
          // Shake for every finite payload (the native AddExplosion shakes for unknown types too), distance
          // from the live camera like CCamera::CamShake; the flash only for the two native light groups.
          const scenePos = gtaToScene([x, y, z]);
          cameraShake.trigger(
            event.data.radius,
            Math.hypot(
              shakeCamera.position.x - scenePos.x,
              shakeCamera.position.y - scenePos.y,
              shakeCamera.position.z - scenePos.z,
            ),
          );
          const flash = explosionFlashForType(event.data.type);
          if (flash !== null) {
            explosionFlash.spawn(flash, [x, y, z]);
          }
          if (plan.sound) {
            audio.play({ bank: SFX_BANK.GENRL_EXPLOSIONS, sound: 0 }, { gain: plan.soundGain, position: scenePos });
          }

          return;
        }
        case 'objectCreate':
          serverObjects.create(event.data);

          return;
        case 'objectDestroy':
          serverObjects.destroy(event.data.ObjectID);

          return;
        case 'objectMaterial':
          serverObjects.setMaterial(event.data.ObjectID, event.data.MaterialID, event.data.MaterialData);

          return;
        case 'objectMove':
          serverObjects.setPosition(event.data.ObjectID, event.data.CurrentPosition);
          serverObjects.move(event.data.ObjectID, event.data.TargetPos, event.data.Speed, event.data.TargetRot);

          return;
        case 'objectSetPosition':
          serverObjects.setPosition(event.data.ObjectID, event.data.Position);

          return;
        case 'objectSetRotation':
          serverObjects.setRotation(event.data.ObjectID, event.data.Rotation);

          return;
        case 'objectStop':
          serverObjects.stop(event.data.ObjectID);

          return;
        case 'pickupCreate':
          serverPickupData.set(event.data.PickupID, event.data);
          serverPickups.spawn(event.data);

          return;
        case 'pickupDestroy':
          serverPickupData.delete(event.data.PickupID);
          pickupArmed.delete(event.data.PickupID);
          serverPickups.despawn(event.data.PickupID);

          return;
        case 'removeBuilding':
          adapter.removeBuilding(
            event.data.ModelID,
            [event.data.Position.x, event.data.Position.y, event.data.Position.z],
            event.data.Radius,
          );

          return;
        case 'trailerAttach':
          // RPC 148: a trailer linked to a cab. While WE drive that cab, the
          // mp-driving system streams it (packet 210, rigid follow) and the
          // 200's TrailerID confirms the link server-side.
          hitchTracker.attach(event.data.cabId, event.data.trailerId);
          if (mpTrailerLink === null || mpTrailerLink.trailerId !== event.data.trailerId) {
            mpTrailerLink = {
              cabId: event.data.cabId,
              offsetPosition: null,
              offsetRotation: null,
              trailerId: event.data.trailerId,
            };
          }

          return;
        case 'trailerDetach':
          hitchTracker.detach(event.data.cabId);
          if (mpTrailerLink?.cabId === event.data.cabId) {
            mpTrailerLink = null;
            mp.setTrailerState(null);
          }

          return;
      }
    });

    // Pickup interaction (M5 item 4): walking within PICKUP_TRIGGER_RADIUS of a spawned
    // pickup sends RPC 131 OnPlayerPickUpPickup ONCE per entry (re-armed only after
    // leaving ~2x — no spam while standing on it); the server owns destroy/respawn per
    // the pickup's Type, which arrives here as pickupDestroy world events.
    game.addSystem({
      name: 'mp-pickups',
      update(): void {
        if (serverPickupData.size === 0) {
          return;
        }
        if (mp.status().connection !== 'online') {
          pickupArmed.clear();

          return;
        }
        const [px, py, pz] = character.viewOf();
        for (const [pickupId, pickup] of serverPickupData) {
          const planar = Math.hypot(pickup.Position.x - px, pickup.Position.y - py);
          // Vertical gate keeps pickups on other floors from triggering.
          const withinZ = Math.abs(pickup.Position.z - pz) <= PICKUP_REARM_RADIUS;
          if (planar <= PICKUP_TRIGGER_RADIUS && withinZ) {
            if (!pickupArmed.has(pickupId)) {
              pickupArmed.add(pickupId);
              mp.sendPickUp(pickupId);
            }
          } else if (planar > PICKUP_REARM_RADIUS || !withinZ) {
            pickupArmed.delete(pickupId); // left the bubble: the next entry fires again
          }
        }
      },
    });

    // M5-10 script UI / camera / audio / actors (the R1/R2 modules). The HUD consumes
    // structural surfaces fed by small relays here (decoupled from the connection class);
    // the session buses are subscribed further below. Everything resets on disconnect
    // (mp-session-reset).
    const gameTextStore = new GameTextStore();
    const killFeedStore = new KillFeedStore();
    const cameraScript = new CameraScript();
    const audioStream = new AudioStreamPlayer({ createElement: audioStreamDiag.wrap(() => new Audio()) });
    const actors = new ActorSystem({ entityRoot: game.getEntityRoot(), loadPed: loadRemotePed });
    game.addSystem(actors);
    const gameTextCbs = new Set<(event: SendGameText) => void>();
    const deathMessageCbs = new Set<(line: KillFeedPush) => void>();
    const wantedCbs = new Set<(level: number) => void>();
    const clockCbs = new Set<(shown: boolean) => void>();
    let mpWantedLevel = 0;
    let mpClockShown = true;
    // Script effects on the local view: RPC 111 widescreen (bars + native HUD gating) and RPC 35 drunk level
    // (state only — no evidenced renderer yet). Both clear with the connection (mp-session-reset).
    const scriptEffects = new ScriptEffects();
    function relay<T>(set: Set<(value: T) => void>, cb: (value: T) => void): () => void {
      set.add(cb);

      return (): void => {
        set.delete(cb);
      };
    }
    const mpHud: MpHudSurfaces = {
      clockShown: { clockShownOf: () => mpClockShown, onClock: (cb) => relay(clockCbs, cb) },
      gameText: { onGameText: (cb) => relay(gameTextCbs, cb), store: gameTextStore },
      killFeed: { onDeathMessage: (cb) => relay(deathMessageCbs, cb), store: killFeedStore },
      // CCurrentVehicle::Display (CurrentVehicle.cpp:25-27): the vehicle model's GXT name while the player is in it
      // (driver or passenger; not after the post-exit handoff). The GXT is loaded later in this scope; read lazily.
      vehicleName: {
        current: () =>
          mpTwin === null || mpTwin.unowned
            ? null
            : hudVehicleOf(
                mpVehicleHud.get(mpTwin.modelId),
                gxt?.get(gxtKeyHash(mpVehicleHud.get(mpTwin.modelId)?.gameName ?? '')),
              ),
      },
      wanted: { onWantedLevel: (cb) => relay(wantedCbs, cb), wantedLevelOf: () => mpWantedLevel },
      widescreen: scriptEffects.widescreen,
    };
    /** A kill-feed participant from the board (our own id included); unknown ids show as `player <id>`. */
    const killFeedParticipantOf = (playerId: number): KillFeedParticipant => {
      const row = mpPlayerInfo.get(playerId);

      return { color: cssColor(row?.color), name: row?.name ?? `player ${playerId}` };
    };
    // Script camera (RPC 157/158/162/82/81): the pure model's pose is applied to the camera
    // controller each frame in SCENE space (GTA (x, y, z) → scene (x, z, −y)); null = behind
    // the player. An attached object substitutes the object's rendered position.
    const scriptCamPosition = new Vector3();
    const scriptCamLookAt = new Vector3();
    const scriptCamPose: ScriptCameraPose = { cut: false, lookAt: null, position: null };
    // GTA-space position of the active script camera (null = behind the player): the visual
    // streaming focus, like the native renderer that requests models around the camera.
    let mpScriptCameraFocus: null | Vec3 = null;
    game.addSystem({
      name: 'mp-camera-script',
      update(): void {
        const now = performance.now();
        const controller = game.getCameraController();
        const pose = cameraScript.poseAt(now);
        if (pose === null) {
          controller.setScriptPose(null);
          mpScriptCameraFocus = null;
        } else {
          const attached = cameraScript.attachedObjectOf();
          const objectPose = attached === null ? null : serverObjects.poseOf(attached);
          scriptCamPose.position = null;
          if (objectPose !== null) {
            const p = objectPose.position;
            scriptCamPose.position = scriptCamPosition.set(p.x, p.z, -p.y);
          } else if (pose.position !== null) {
            scriptCamPose.position = scriptCamPosition.set(pose.position.x, pose.position.z, -pose.position.y);
          }
          scriptCamPose.lookAt =
            pose.lookAt === null ? null : scriptCamLookAt.set(pose.lookAt.x, pose.lookAt.z, -pose.lookAt.y);
          scriptCamPose.cut = pose.cut;
          const focus = objectPose?.position ?? pose.position;
          mpScriptCameraFocus = focus === null ? null : [focus.x, focus.y, focus.z];
          controller.setScriptPose(scriptCamPose);
        }
        // Audio stream (RPC 41/42): positional volume follows the local player (GTA coords).
        if (audioStream.isPlaying()) {
          const [px, py, pz] = character.viewOf();
          audioStream.updateListener({ x: px, y: py, z: pz });
        }
      },
    });
    /** RPC 16 PlayerPlaySound → the SFX bank catalogue (unknown ids stay silent, counted nowhere). */
    const playServerSound = (soundId: number, position: { x: number; y: number; z: number }): void => {
      const layers = serverSoundLayers(soundId);
      if (layers.length === 0) {
        return;
      }
      const positional = position.x !== 0 || position.y !== 0 || position.z !== 0;
      for (const layer of layers) {
        audio.play(
          { bank: layer.bank, sound: layer.sound },
          {
            gain: layer.gain,
            playbackRate: layer.playbackRate,
            position: positional ? gtaToScene([position.x, position.y, position.z]) : undefined,
          },
        );
      }
    };
    mp.onGameText((event) => {
      for (const cb of gameTextCbs) cb(event);
    });
    mp.onSound((event) => playServerSound(event.SoundID, event.Position));
    mp.onCamera((event) => {
      const now = performance.now();
      switch (event.type) {
        case 'attachToObject':
          cameraScript.attachToObject(event.data.ObjectID);

          return;
        case 'behindPlayer':
          cameraScript.release();
          game.setFollowAzimuth(mpFacingAngle === null ? animationSystem.getFacing() : (mpFacingAngle * Math.PI) / 180);

          return;
        case 'interpolate':
          if (event.data.PosSet) {
            cameraScript.interpolatePosition(event.data.From, event.data.To, event.data.Time, event.data.Cut, now);
          } else {
            cameraScript.interpolateLookAt(event.data.From, event.data.To, event.data.Time, event.data.Cut, now);
          }

          return;
        case 'lookAt':
          cameraScript.setLookAt(event.data.Pos, event.data.CutType);

          return;
        case 'position':
          cameraScript.setPosition(event.data.Pos);

          return;
      }
    });
    mp.onDeathMessage((event) => {
      const line: KillFeedPush = {
        killer: event.HasKiller ? killFeedParticipantOf(event.KillerID) : null,
        reason: event.reason,
        victim: killFeedParticipantOf(event.PlayerID),
      };
      for (const cb of deathMessageCbs) cb(line);
    });
    mp.onChatBubble((event) => mpWorld.applyChatBubble(event, performance.now()));
    // 5.3 phase 1 WAN measurement (read-only diagnostics, samp-web/docs/HISTORY.md#wan-gunplay-2026-10-28): per
    // remote, the sync cadence and how long the rendered pose takes to catch up to each new
    // sync. The fire ray samples the rendered root, so catch-up IS the fire-sampling
    // staleness. No behaviour change; `window.__opensaMp.wan()` reads it.
    const wanRemotes = new Map<
      number,
      {
        catchUpCount: number;
        catchUpLastMs: null | number;
        catchUpSumMs: number;
        firstSyncAtMs: number;
        gapSumMs: number;
        lastGapMs: number;
        lastSyncAtMs: number;
        lastSyncPos: Vec3;
        renderedLastMovedAtMs: number;
        renderedPos: null | Vec3;
        syncCount: number;
      }
    >();
    const wanOnSync = (playerId: number, atMs: number, pos: Vec3): void => {
      const row = wanRemotes.get(playerId) ?? {
        catchUpCount: 0,
        catchUpLastMs: null,
        catchUpSumMs: 0,
        firstSyncAtMs: atMs,
        gapSumMs: 0,
        lastGapMs: 0,
        lastSyncAtMs: atMs,
        lastSyncPos: pos,
        renderedLastMovedAtMs: atMs,
        renderedPos: null,
        syncCount: 0,
      };
      wanRemotes.set(playerId, row);
      row.syncCount += 1;
      row.lastGapMs = atMs - row.lastSyncAtMs;
      row.gapSumMs += row.lastGapMs;
      row.lastSyncAtMs = atMs;
      row.lastSyncPos = pos;
      row.catchUpLastMs = null; // a fresh sync opens a fresh catch-up window
    };
    const wanTick = (nowMs: number): void => {
      for (const [playerId, row] of wanRemotes) {
        const root = mpWorld.playerEntityOf(playerId)?.wrapper.position;
        if (root === undefined) continue;
        if (
          row.renderedPos === null ||
          Math.hypot(root.x - row.renderedPos[0], root.y - row.renderedPos[1], root.z - row.renderedPos[2]) > 0.01
        ) {
          if (row.renderedPos !== null) row.renderedLastMovedAtMs = nowMs;
          row.renderedPos = [root.x, root.y, root.z];
        }
        if (
          row.catchUpLastMs === null &&
          Math.hypot(root.x - row.lastSyncPos[0], root.y - row.lastSyncPos[1], root.z - row.lastSyncPos[2]) < 0.05
        ) {
          row.catchUpLastMs = nowMs - row.lastSyncAtMs;
          row.catchUpSumMs += row.catchUpLastMs;
          row.catchUpCount += 1;
        }
      }
    };
    const wanSnapshot = (): {
      at: number;
      remotes: readonly {
        catchUpMeanMs: null | number;
        id: number;
        lastCatchUpMs: null | number;
        lastGapMs: number;
        renderedLagMs: null | number;
        sinceFirstSyncMs: number;
        syncCount: number;
        syncMeanGapMs: number;
      }[];
    } => {
      const nowMs = performance.now();

      return {
        at: nowMs,
        remotes: [...wanRemotes.entries()].map(([id, row]) => ({
          catchUpMeanMs: row.catchUpCount > 0 ? row.catchUpSumMs / row.catchUpCount : null,
          id,
          lastCatchUpMs: row.catchUpLastMs,
          lastGapMs: row.lastGapMs,
          renderedLagMs: row.renderedPos === null ? null : nowMs - row.renderedLastMovedAtMs,
          sinceFirstSyncMs: nowMs - row.firstSyncAtMs,
          syncCount: row.syncCount,
          syncMeanGapMs: row.syncCount > 1 ? row.gapSumMs / (row.syncCount - 1) : 0,
        })),
      };
    };

    // Owner-directed RPC 86/87 (NoSync routes animations to the owner; SYNC_ALL includes
    // us too — open.mp player_impl.hpp): the server scripted OUR ped. Remote ids keep the
    // entity route; our own id feeds the local task owner, which reuses the remote rigs'
    // accepted clip/loop/time/freeze interpretation and presents through the animation
    // system's scripted channel only while the vehicle-seat owner is idle.
    const localScript = new LocalScriptedAnimation({
      libraries: animationLibraries,
      library: { duration: localLibraryClips.duration },
      warn: (message: string): void => {
        game.getLogger().warn('physics', message);
      },
    });
    /** Whether the scripted channel currently carries the animation task (not the seat owner). */
    let localScriptPresenting = false;
    /** Whether the script suspended locomotion last frame (the hold-start transition zeroes velocity). */
    let localScriptHeldLast = false;
    const releaseLocalScriptPresentation = (): void => {
      if (localScriptPresenting) {
        animationSystem.setScripted(null);
        localScriptPresenting = false;
      }
    };
    const driveLocalScriptedAnimation = (): void => {
      const status = mp.status();
      if (enterVehicle.isBusy()) {
        // The seat owner has/keeps the channel; just drop ours without touching it.
        localScript.clear();
        localScriptPresenting = false;
        localScriptHeldLast = false;

        return;
      }
      if (status.connection !== 'online' || status.session !== 'spawned' || mpHealth.isDead()) {
        // Death ends the script like the accepted remote rule; disconnect/class select resets.
        localScript.clear();
        releaseLocalScriptPresentation();
        localScriptHeldLast = false;

        return;
      }
      const presentation = localScript.presentation(performance.now());
      if (presentation === null) {
        releaseLocalScriptPresentation();
        localScriptHeldLast = false;

        return;
      }
      // Taking the hold from locomotion: stop the body like the RPC 15 freeze does — the
      // native anim task replaces the walk task, so a scripted ped does not walk. Airborne
      // scripts freeze mid-air for the same reason (gravity integrates in the controller).
      if (!localScriptHeldLast) {
        const eid = character.playerEid;
        Velocity.x[eid] = 0;
        Velocity.y[eid] = 0;
        Velocity.z[eid] = 0;
        character.controllerSystem.resetFalling();
        character.controllerSystem.resetCrouching();
        localScriptHeldLast = true;
      }
      animationSystem.setScripted(presentation.clip, {
        fade: presentation.fade,
        loop: presentation.loop,
        speed: presentation.held ? 0 : 1,
      });
      localScriptPresenting = true;
    };
    mp.onAnimation((event) => {
      const localId = mp.localPlayerId();
      const target = event.type === 'apply' ? event.data.PlayerID : event.playerId;
      if (localId !== null && target === localId) {
        if (event.type === 'apply') {
          localScript.apply(event.data.Anim, performance.now());
        } else {
          localScript.clear();
        }

        return;
      }
      mpWorld.applyAnimation(event, performance.now());
    });
    mp.onAudioStream((event) => {
      if (event.type === 'play') {
        // Only absolute http(s) URLs reach the <audio> element: a relative/templated string (Stunt Earth
        // sent a literal `%s`) would be fetched from the APP origin (`GET /%s` 404). BASS just fails
        // such a URL; RPC 41 still replaces the stream in flight, so an unusable URL means "stop".
        const url = playableAudioStreamUrl(event.data.URL);
        if (url === null) {
          audioStreamDiag.noteRejected(event.data.URL);
          audioStream.stop();
          audioCounts.streamsRejected++;
          rejectedStreamUrls.push(event.data.URL.slice(0, 120));
          if (rejectedStreamUrls.length > 8) rejectedStreamUrls.shift();

          return;
        }
        audioStreamDiag.noteRequest(url);
        audioStream.play({ ...event.data, URL: url });
        audioCounts.streams++;
      } else {
        audioStreamDiag.noteStopped();
        audioStream.stop();
      }
    });
    mp.onWorldState((state) => {
      if (state.kind === 'clock') {
        mpClockShown = state.shown;
        for (const cb of clockCbs) cb(state.shown);
      } else if (state.kind === 'widescreen') {
        scriptEffects.applyWorldState(state);
      }
    });
    let mpSpawnWeapons: null | Pick<ClassInfo, 'Ammos' | 'Weapons'> = null;
    // The server's spawn handshake ends with RPC67 armedWeapon 0 before OnPlayerSpawn
    // scripts run — that one 0 must not holster the class weapon armed at spawn.
    const mpSpawnArmedGate = new SpawnArmedWeaponGate();
    // Where each local spawn placed the character and when the server's first real position
    // arrived (window.__opensaMp.spawnPlacement()).
    const spawnTrace = new SpawnPlacementTrace();
    mp.onClassInfo((info) => {
      mpSpawnWeapons = info;
      spawnTrace.noteClass(info.Spawn);
    });
    // Script effects on the local player (M5-10 PlayerEffect kinds).
    /** RPC 15 froze us (script) — the vitals respawn re-enable must not undo it. */
    let mpScriptFrozen = false;
    let mpCharacterGravity: null | number = null;
    const readCharacterGravity = (): number =>
      serverCharacterGravity(mp.status().connection === 'online' ? mpCharacterGravity : null);
    character.controllerSystem.configureGravity(readCharacterGravity);
    // SetPlayerWorldBounds (RPC 17): on-foot horizontal clamp only; vehicles, swimming and
    // packet position are not clamped (client behaviour not evidenced locally). The SA-MP
    // docs say bounds do not apply in interiors; the bounds clear with the connection.
    const worldBounds = new WorldBoundsState();
    character.controllerSystem.configureWorldBounds(() => (adapter.interiorOf() === 0 ? worldBounds.current() : null));
    game.addSystem({
      name: 'mp-world-bounds',
      update(): void {
        if (mp.status().connection !== 'online') worldBounds.reset();
      },
    });
    // A playing/held owner-directed script suspends locomotion on the same gate as the
    // RPC 15 freeze (the native anim task replaces the walk task).
    character.controllerSystem.configureControlPermission(
      () => !mpScriptFrozen && !localScript.holdsLocomotion(performance.now()),
    );
    playerControlEnabled = (): boolean => {
      const status = mp.status();

      return (
        game.isInputAvailable() &&
        !destinationPlacement?.isPending() &&
        !mpHealth.isDead() &&
        (status.connection === 'closed' ||
          (status.connection === 'online' &&
            status.session === 'spawned' &&
            !mpScriptFrozen &&
            !mp.spectatingOf().enabled &&
            !mpHealth.isDead()))
      );
    };

    weaponControlEnabled = (): boolean =>
      playerControlEnabled() && !swimming.snapshot().active && (!enterVehicle.isBusy() || readLocalDriveBy() !== null);

    mp.onPlayerEffect((effect) => {
      switch (effect.kind) {
        case 'ammo': {
          const name = sampWeaponName(effect.weapon);
          if (name !== undefined) {
            weaponSystem.setAmmo(name, effect.ammo);
          }

          return;
        }
        case 'armedWeapon': {
          if (!mpSpawnArmedGate.allowsEffect(effect.weapon)) {
            return; // the spawn handshake's trailing 0, not a script holster
          }
          if (effect.weapon === 0) {
            weaponSystem.unequip();

            return;
          }
          const name = sampWeaponName(effect.weapon);
          if (name !== undefined) {
            weaponSystem.equip(name);
          }

          return;
        }
        case 'controllable': {
          mpScriptFrozen = !effect.enabled;
          if (!effect.enabled) {
            const eid = character.playerEid;
            Velocity.x[eid] = 0;
            Velocity.y[eid] = 0;
            Velocity.z[eid] = 0;
            character.controllerSystem.resetFalling();
            character.controllerSystem.resetCrouching();
          }
          weaponSystem.setEnabled(weaponControlEnabled());

          return;
        }
        case 'drunkLevel':
          scriptEffects.applyPlayerEffect(effect);

          return;
        case 'facingAngle': {
          // Degrees (SA heading). HELD as a renderer override (2026-10-17 finding 5): the
          // one-shot ECS write was overwritten by the next controller frame, so the ped never
          // turned and the game never pushed the heading that clears the session override.
          // mp-driving sustains the transform + pushed rotation until the player moves.
          mpFacingAngle = effect.angle;

          return;
        }
        case 'removeFromVehicle': {
          mpVehicleRemovalEpoch++;
          const twin = mpTwin;
          if (
            twin !== null &&
            (effect.vehicleId === null || effect.vehicleId === twin.vehicleId) &&
            (effect.streamGeneration === undefined || effect.streamGeneration === twin.streamGeneration)
          ) {
            const { position, quaternion } = character.physics.readBody(twin.enterable.body);
            mpEjectRetainedTwin(twin);
            mpFinishRelease(twin, position, quaternion, false);
          }

          return;
        }
        case 'resetWeapons':
          weaponSystem.clearWeapons();

          return;
        case 'skillLevel': {
          weaponSkills.set(effect.playerId, effect.skillType, effect.level);
          if (effect.playerId === mp.localPlayerId()) weaponSystem.setSkillLevel(effect.skillType, effect.level);

          return;
        }
        case 'velocity': {
          // SA velocities are game units per 1/50 s frame (CPhysical::m_vecMoveSpeed); the body
          // integrates in units per second.
          const eid = character.playerEid;
          Velocity.x[eid] = effect.velocity.x * 50;
          Velocity.y[eid] = effect.velocity.y * 50;
          Velocity.z[eid] = effect.velocity.z * 50;

          return;
        }
        case 'wantedLevel':
          mpWantedLevel = effect.level;
          for (const cb of wantedCbs) cb(effect.level);

          return;
        default:
          return;
      }
    });
    // Spectating (RPC 124/126/127): the follow camera trails the target's entity, our controls
    // freeze, and readLocalState pushes the camera position for packet 212. The session owns
    // the respawn when the server toggles spectating off.
    let mpSpectateTarget: null | Object3D = null;
    let mpSpectating = false;
    // Mode 1/2/3 (normal/fixed/side): only normal is evidenced; the others follow like normal (spectate-mode.ts).
    let mpSpectatePlan: null | SpectateCameraPlan = null;
    game.addSystem({
      name: 'mp-spectate',
      update(): void {
        const spec = mp.spectatingOf();
        let target: null | Object3D = null;
        if (spec.enabled && spec.target !== null) {
          target =
            spec.target.kind === 'player'
              ? (mpWorld.playerEntityOf(spec.target.playerId)?.wrapper ?? null)
              : (mpWorld.vehicleEntityOf(spec.target.vehicleId)?.wrapper ?? null);
        }
        mpSpectatePlan = spectateCameraPlan(spec, target !== null);
        if (target !== mpSpectateTarget) {
          mpSpectateTarget = target;
          game.setFollowTarget(target ?? player);
        }
        if (spec.enabled !== mpSpectating) {
          mpSpectating = spec.enabled;
          if (spec.enabled) {
            mpPendingTeleport = null;
            destinationPlacement.cancel();
          }
          character.controllerSystem.setEnabled(!spec.enabled);
        }
      },
    });
    (window as unknown as { __opensaScriptEffects?: unknown }).__opensaScriptEffects = {
      snapshot: () => ({ ...scriptEffects.snapshot(), spectate: mpSpectatePlan }),
    };
    // Packet 204 weapon slots: the inventory snapshot once a second (the session sends only on
    // change). SA-MP slot ids for the weapons this build grants (class/pickup set).
    const SAMP_WEAPON_SLOT: Record<number, number> = {
      22: 2,
      23: 2,
      24: 2,
      25: 3,
      26: 3,
      27: 3,
      28: 4,
      29: 4,
      30: 5,
      31: 5,
      32: 4,
      33: 6,
      34: 6,
      38: 7,
    };
    let mpWeaponSlotsAtMs = 0;
    game.addSystem({
      name: 'mp-weapon-slots',
      update(): void {
        const now = performance.now();
        if (mp.status().connection === 'closed') mpSpawnWeapons = null;
        if (now - mpWeaponSlotsAtMs < 1000 || mp.status().connection !== 'online') {
          return;
        }
        mpWeaponSlotsAtMs = now;
        const slots = weaponSystem.slotsSnapshot().flatMap((entry) => {
          const id = sampWeaponId(entry.name);
          const slot = id === undefined ? undefined : (SAMP_WEAPON_SLOT[id] ?? sampNonFirearmSlot(id));

          return id === undefined || slot === undefined ? [] : [{ ammo: entry.clip + entry.reserve, id, slot }];
        });
        mp.setWeaponSlots({
          slots: completeWeaponSlots(slots, sampWeaponId(weaponSystem.hudState().name ?? '') ?? 0),
          targetActor: 0xffff,
          targetPlayer: 0xffff,
        });
      },
    });

    // World markers (M5-8): 3D text labels (RPC 36/58 — sprites, attach
    // following, DrawDistance culling), gang zones (108/120/121/85 — ground
    // quads riding the player's altitude, client-side flash cadence) and
    // checkpoints (107/37/38/39 — the classic cylinder; ENTRY DETECTION IS
    // SERVER-SIDE, open.mp polls our synced position, so rendering is our
    // whole job here). Map icons (56/144) stay tracked-only until a radar
    // exists (O3). Camera positions convert scene→GTA (the inverse of
    // gtaToScene: [x, −z, y]).
    const textLabels = new TextLabelSystem({
      attachPositionOf: (playerId, vehicleId): null | Vec3 => {
        const remote = remotePositions.get(playerId);
        if (remote !== undefined) {
          return [remote.pos.x, remote.pos.y, remote.pos.z];
        }
        if (playerId === mp.localPlayerId()) return character.viewOf();
        const pose = mpWorld.vehiclePoseOf(vehicleId);
        if (pose !== null) {
          return [pose.position.x, pose.position.y, pose.position.z];
        }

        return null;
      },
      cameraPosition: (): Vec3 => {
        const p = game.getCamera().position; // scene space

        return [p.x, -p.z, p.y];
      },
      entityRoot: game.getEntityRoot(),
      // Wire LOS flag (script testLOS): a label is hidden while a collider lies between the camera and it
      // (physics ray; the local character's own body is excluded). Skipped while seated in a vehicle: the
      // chase camera looks through the player's own car, whose chassis would hide every labelled sign.
      lineOfSight: (from: Vec3, to: Vec3): boolean => {
        if (mp.localSeatingOf() !== null) return true;
        const dx = to[0] - from[0];
        const dy = to[1] - from[1];
        const dz = to[2] - from[2];
        const distance = Math.hypot(dx, dy, dz);
        if (!(distance > 0.01)) return true;

        return (
          character.physics.raycast(
            from,
            [dx / distance, dy / distance, dz / distance],
            distance,
            character.bodyHandle,
          ) === null
        );
      },
      // The label overlap resolve (closer label wins): project each visible label onto the window. The
      // label sprite sits in the entity root (GTA Z-up), so the anchor maps to scene space through the
      // root's own transform; the canvas fills the window, as the HUD's own px/unit math assumes.
      projectRect: (anchor: Vec3, size: { height: number; width: number }): LabelScreenRect | null => {
        const camera = game.getCamera();
        const point = game.getEntityRoot().localToWorld(new Vector3(anchor[0], anchor[1], anchor[2]));
        const toPoint = point.clone().sub(camera.position);
        if (camera.getWorldDirection(new Vector3()).dot(toPoint) <= 0) return null; // behind the camera
        const ndc = point.project(camera);
        const pxPerMetre = window.innerHeight / (2 * toPoint.length() * Math.tan((camera.fov * Math.PI) / 360));
        const width = size.width * pxPerMetre;
        const height = size.height * pxPerMetre;

        return {
          height,
          width,
          x: ((ndc.x + 1) / 2) * window.innerWidth - width / 2,
          y: ((1 - ndc.y) / 2) * window.innerHeight - height / 2,
        };
      },
    });
    game.addSystem(textLabels);
    const gangZones = new GangZoneSystem({
      entityRoot: game.getEntityRoot(),
      playerPosition: () => character.viewOf(),
    });
    // Vanilla shows gang zones on the RADAR only, and ui/radar already draws them from the tracked zones. The
    // in-world quad was the pre-radar stand-in; on RevolutionX ten stacked red zones tinted the spawn ground and
    // the ped's body red. Off by default; `?gangzonequads=1` brings the quads back for debugging.
    const gangZoneQuads = worldGangZoneQuadsEnabled(window.location.search);
    // Debug/testing hook (the __opensaMarkers precedent): the mp facade + a
    // remoteUpdate presence ledger (2026-10-17 findings 3/6/7 verification —
    // counts RPC 32/163 events the RENDERER saw, with timestamps, so a missing
    // re-stream is distinguishable from a renderer spawn failure).
    const mpDiag = {
      events: [] as { at: number; playerId: number; type: string }[],
      streamIn: 0,
      streamOut: 0,
    };
    /** Local ped bone world position (scene space) by SA-MP bone id — null without a skeleton. */
    const localBonePositionOf = (boneId: number): [number, number, number] | null => {
      const matrix = resolvePedBoneWorldMatrix(player, boneId);
      if (matrix === null) return null;

      return [matrix.elements[12], matrix.elements[13], matrix.elements[14]];
    };
    (window as unknown as { __opensaMp?: unknown }).__opensaMp = {
      animation: () => animationSystem.snapshot(),
      animationLibraries: (): ReturnType<typeof animationLibrariesSnapshot> => {
        const rigs = liveRemoteRigsOf();

        return animationLibrariesSnapshot(
          animationLibraries,
          [localScript.pendingOf(), ...rigs.map((rig) => rig.pendingOf())],
          rigs.map((rig) => rig.poseAnimationState()),
        );
      },
      appearance: () => localAppearance.snapshot(),
      character: (): {
        bodyPosition: Vec3;
        bodyVelocity: Vec3;
        grounded: boolean;
        halfExtents: Vec3;
        position: Vec3;
        velocity: Vec3;
      } => ({
        bodyPosition: [...character.physics.readBody(character.bodyHandle).position],
        bodyVelocity: character.physics.getLinvel(character.bodyHandle),
        grounded: Velocity.grounded[character.playerEid] !== 0,
        halfExtents: [...character.halfExtents],
        position: character.viewOf(),
        velocity: [Velocity.x[character.playerEid], Velocity.y[character.playerEid], Velocity.z[character.playerEid]],
      }),
      classCount: () => mp.classCount(),
      classInfo: () => mp.classInfoOf(),
      // Streaming-fall probe (2026-11-01): a downward ray that shares the KCC's
      // query path — distinguishes "geometry missing" from "body ignores it".
      rayDown: (from: Vec3, reach: number): null | { point: Vec3; toi: number } => {
        const hit = character.physics.raycast(from, [0, 0, -1], reach, character.bodyHandle);
        return hit ? { point: [...hit.point], toi: hit.toi } : null;
      },
      counters: mpDiag,
      // RPC83 PROBE (temporary): click ledger + the worker's RPC 83 send decisions (cloned).
      rpc83: () => rpc83Probe.map((entry) => ({ ...entry })),
      crouching: (): ReturnType<typeof character.controllerSystem.crouchingSnapshot> =>
        character.controllerSystem.crouchingSnapshot(),
      destination: () => destinationPlacement.snapshot(),
      enterState: () => ({
        busy: enterVehicle.isBusy(),
        rider: enterVehicle.riderSnapshot(),
        seated: enterVehicle.isSeated(),
        seatedRole: enterVehicle.seatedRole(),
      }),
      falling: (): ReturnType<typeof character.controllerSystem.fallingSnapshot> & {
        damageEvents: typeof fallingDamageEvents;
      } => ({
        ...character.controllerSystem.fallingSnapshot(),
        damageEvents: fallingDamageEvents.map((event) => ({ ...event })),
      }),
      gravity: (): { accelerationZ: number; wire: null | number } => ({
        accelerationZ: readCharacterGravity(),
        wire: mpCharacterGravity,
      }),
      inputAvailable: (): boolean => game.isInputAvailable(),
      isSelectingClass: () => mp.isSelectingClass(),
      /** Local ped bone world positions (SA-MP attachment ids: 3/4 upper arms, 13/14 forearms) — read-only pose witness. */
      localBones: (): {
        lForearm: [number, number, number] | null;
        lUpperArm: [number, number, number] | null;
        rForearm: [number, number, number] | null;
        rUpperArm: [number, number, number] | null;
      } => ({
        lForearm: localBonePositionOf(13),
        lUpperArm: localBonePositionOf(3),
        rForearm: localBonePositionOf(14),
        rUpperArm: localBonePositionOf(4),
      }),
      localHeading: (): number => liveLocalGtaHeading(),
      localScriptedAnimation: () => localScript.snapshot(performance.now()),
      localSeating: () => mp.localSeatingOf(),
      localWire: readLocalState,
      melee: () => meleeSwings.snapshot(performance.now()),
      mp,
      pendingStats: () => mpWorld.pendingStats(),
      trainPlacement: () => trainPlacementTrace.map((entry) => ({ ...entry })),
      trainRail: () => Array.from(localRail.entries()).map(([body, rail]) => ({
        body, speed: rail.body.state.speed, distance: rail.body.state.distance, clockwise: rail.clockwise, derailed: derailedRail.has(body) })),
      trainSeed: () => trainSeedTrace.map((entry) => ({ ...entry })),
      trainDerail: () => trainDerailTrace.map((entry) => ({ ...entry })),
      players: () => mp.playersOf(),
      probeGround: (x: number, y: number, z: number): null | number => {
        const hit = character.physics.raycast(
          [x, y, z + TELEPORT_RAY_MARGIN],
          [0, 0, -1],
          TELEPORT_RAY_REACH,
          character.bodyHandle,
        );

        return hit === null ? null : hit.point[2];
      },
      raycast: (origin: Vec3, direction: Vec3, reach: number): ReturnType<typeof character.physics.raycast> =>
        character.physics.raycast(origin, direction, reach, character.bodyHandle),
      rigPose: () => {
        player.updateWorldMatrix(true, true);
        const inverse = player.matrixWorld.clone().invert();

        return {
          bones: (character.skeleton?.bones ?? []).map((bone) => ({
            name: bone.name,
            position: new Vector3().setFromMatrixPosition(bone.matrixWorld).applyMatrix4(inverse).toArray(),
          })),
          model: player.children[0]?.quaternion.toArray(),
          wrapper: player.quaternion.toArray(),
        };
      },
      session: () => mp.status(),
      spawnHold: () => {
        const status = destinationPlacement.snapshot();
        const target = status.target;

        return status.source === 'spawn' && destinationPlacement.isPending() && target !== null
          ? { x: target[0], y: target[1], z: target[2] }
          : null;
      },
      spawnPlacement: () => ({
        ...spawnTrace.snapshot(),
        history: spawnTrace.history(),
        scriptCamera: mpScriptCameraFocus === null ? null : [...mpScriptCameraFocus],
        streamingFocus: mpScriptCameraFocus === null ? 'player' : 'scriptCamera',
      }),
      swimming: () => swimming.snapshot(),
      swimmingAssets: () => ({ duration: clips.get('swim_breast')?.duration ?? 0, loaded: clips.has('swim_breast') }),
      twin: () =>
        mpTwin === null ? null : { passenger: mpTwin.passenger, seat: mpTwin.seat, vehicleId: mpTwin.vehicleId },
      // The local twin's wire-driven damage state (slice 2b): the twin rig's wheel
      // spinner scales plus every still-attached _dam part's mesh visibility (a part
      // missing from the list = its pivot was detached off the twin).
      localVehicleDamage: (): null | {
        parts: { damVisible: boolean; name: string; okVisible: boolean }[];
        wheels: { name: string; scaleZ: number }[];
      } => {
        if (mpTwin === null) return null;
        const wheels: { name: string; scaleZ: number }[] = [];
        const parts: { damVisible: boolean; name: string; okVisible: boolean }[] = [];
        mpTwin.object.traverse((node) => {
          if (node.name.endsWith('_spin')) wheels.push({ name: node.name, scaleZ: node.scale.z });
          if (node.name.endsWith('_dam')) {
            const ok = node.parent?.children.find((c) => c.name === `${node.name.slice(0, -4)}_ok`);
            parts.push({ damVisible: node.visible, name: node.name.slice(0, -4), okVisible: ok?.visible ?? false });
          }
        });

        return { parts, wheels };
      },
      // Bounded read-only impact/state trace for collision diagnosis (no damage or RNG writes).
      localVehicleDamageTrace: () => mpTwin === null ? null : vehicleDamage.snapshot(mpTwin.enterable.body),
      // On-demand damage diagnostics (the __opensaRigs precedent): the decoded
      // RPC 106 state plus every built wheel spinner's up-axis scale, so a
      // browser gate can assert burst-tyre presentation without screenshots.
      vehicleDamage: (
        vehicleId: number,
      ): null | {
        decoded: ReturnType<RemoteVehicleEntity['decodedDamageStatusOf']>;
        parts: { damVisible: boolean; name: string; okVisible: boolean }[];
        spinners: { name: string; scaleZ: number }[];
      } => {
        const entity = mpWorld.vehicleEntityOf(vehicleId);
        if (entity === null) return null;
        const object = entity.bodyOf()?.object ?? null;
        const spinners: { name: string; scaleZ: number }[] = [];
        const parts: { damVisible: boolean; name: string; okVisible: boolean }[] = [];
        if (object !== null) {
          object.traverse((node) => {
            if (node.name.endsWith('_spin')) spinners.push({ name: node.name, scaleZ: node.scale.z });
            if (node.name.endsWith('_dam')) {
              const ok = node.parent?.children.find((c) => c.name === `${node.name.slice(0, -4)}_ok`);
              parts.push({ damVisible: node.visible, name: node.name.slice(0, -4), okVisible: ok?.visible ?? false });
            }
          });
        }

        return { decoded: entity.decodedDamageStatusOf(), parts, spinners };
      },
      victimMelee: (): ReturnType<VictimMeleeWatcher['snapshot']> => victimMeleeWatcher.snapshot(),
      vitals: () => ({ armour: mpHealth.armour(), health: mpEffectiveHealth() }),
      wakes: () => ({ trails: character.physics.boatWakeTrails(), vertices: wakes.object.geometry.drawRange.count }),
      wan: wanSnapshot,
      water: (x: number, y: number) => adapter.waterSurfaceAt(x, y),
      waterClock: () => adapter.waterClock(),
      waterRenderer: () => waterPlugin.snapshot(),
    };
    mp.onRemoteUpdate((update) => {
      if (update.type === 'streamIn') {
        mpDiag.streamIn++;
        mpDiag.events.push({ at: performance.now(), playerId: update.playerId, type: 'streamIn' });
      } else if (update.type === 'streamOut') {
        mpDiag.streamOut++;
        mpDiag.events.push({ at: performance.now(), playerId: update.playerId, type: 'streamOut' });
      }
      if (mpDiag.events.length > 100) {
        mpDiag.events.splice(0, mpDiag.events.length - 100);
      }
    });
    game.addSystem(gangZones);
    const checkpoints = new CheckpointSystem({ entityRoot: game.getEntityRoot() });
    game.addSystem(checkpoints);
    // Debug/testing hook (the __opensaAudio precedent): live marker state for browser verification.
    (window as unknown as { __opensaMarkers?: unknown }).__opensaMarkers = {
      camera: game.getCamera(),
      checkpoints,
      entityRoot: game.getEntityRoot(),
      gangZones,
      serverObjects,
      textLabels,
    };
    (window as unknown as { __opensaWorld?: unknown }).__opensaWorld = {
      cacheStats: () => adapter.cacheStats(),
      collisionReadyAt: (position: Vec3): boolean => collisionStreaming.isReadyAt(position),
      root: game.getStreamingRoot(),
      snapshot: (): {
        collision: ReturnType<CollisionStreamingSystem['snapshot']>;
        interior: number;
        removals: number;
        revision: number;
        streaming: ReturnType<StreamingSystem['snapshot']>;
        disabledQueryHandles: number[];
        worldCensus: () => {
          bodies: { disabled: number; enabled: number; fixed: number };
          colliders: { disabled: number; enabled: number; sensors: number; shapeTypes: Record<string, number> };
        };
        trimeshProbe: () => Array<{ handle: number; body: number; bodyPos: number[]; colPos: number[] }>,
      } => ({
        collision: collisionStreaming.snapshot(),
        interior: adapter.interiorOf(),
        removals: adapter.buildingRemovalCount(),
        revision: adapter.worldRevision(),
        streaming: streaming.snapshot(),
        disabledQueryHandles: character.physics.disabledQueryHandles(),
        worldCensus: () => character.physics.worldCensus(),
        trimeshProbe: () => character.physics.trimeshProbe(),
      }),
    };
    (window as unknown as { __opensaObjects?: unknown }).__opensaObjects = {
      root: game.getEntityRoot(),
      snapshot: (): ReturnType<ServerObjectsSystem['snapshot']> => serverObjects.snapshot(),
      vehicleRootOf: (id: number) => mpWorld.vehicleEntityOf(id)?.wrapper ?? null,
    };
    (window as unknown as { __opensaPlayerAttachments?: unknown }).__opensaPlayerAttachments = {
      localRoot: player,
      playerRootOf: pedRootOf,
      root: game.getEntityRoot(),
      snapshot: () => playerAttachments.snapshot(),
    };
    // Rig hook (same precedent): `window.__opensaRigs.snapshot()` polls every rendered remote's and
    // actor's clip decision + rig clock — verifying idle→walk→run transitions and that the clock
    // advances, without screenshots. On demand only; nothing here runs per frame.
    const rigRowOf = (id: number, name: null | string, rig: null | RemotePedRig): RigDiagnosticsRow => {
      const decision = rig?.decisionOf() ?? null;

      return {
        clip: decision?.clip ?? null,
        hasRig: rig !== null,
        id,
        name,
        rigClockMs: rig?.clockMs() ?? 0,
        source: decision?.source ?? null,
        speed: decision?.speed ?? 0,
      };
    };
    (window as unknown as { __opensaRigs?: RigDiagnostics }).__opensaRigs = {
      snapshot: () => ({
        actors: [...actors.actorsOf()].map(([id, actor]) => rigRowOf(id, `skin ${actor.skin}`, actor.rig)),
        players: [...mpPlayerInfo]
          .map(([id, info]): null | RigDiagnosticsRow => {
            const entity = mpWorld.playerEntityOf(id);
            if (entity === null) {
              return null; // known to the pool but not rendered (never streamed in / already out)
            }
            // The entity keeps its rig private; the live rig whose model root sits under the
            // entity's wrapper is that remote's rig (attach disposes the previous one on skin change).
            const rig = liveRemoteRigsOf().find((live) => live.rootOf()?.parent === entity.wrapper) ?? null;

            return rigRowOf(id, info.name, rig);
          })
          .filter((row): row is RigDiagnosticsRow => row !== null),
      }),
    };
    mp.onTextLabel((event) => {
      if (event.type === 'show') {
        textLabels.show(event.data);
      } else {
        textLabels.hide(textLabelKey(event.data));
      }
    });
    mp.onGangZone((event) => {
      if (event.type === 'show') {
        if (gangZoneQuads) gangZones.show({ ...event.data, FlashColor: null });
      } else if (event.type === 'hide') {
        gangZones.hide(event.data.ID);
      } else {
        // flash/stopFlash: the connection's tracked zone already carries the
        // fresh FlashColor — re-sync the renderer's copy.
        const zone = mp.gangZonesOf().get(event.data.ID);
        if (zone !== undefined) {
          gangZones.updateZone({ ...zone });
        }
      }
    });
    mp.onCheckpoint((event) => {
      if (event.type === 'set') {
        checkpoints.setCheckpoint(event.data);
      } else if (event.type === 'disable') {
        checkpoints.disableCheckpoint();
      } else if (event.type === 'setRace') {
        checkpoints.setRaceCheckpoint(event.data);
      } else {
        checkpoints.disableRaceCheckpoint();
      }
    });

    // Client-local corpse money drops (the vanilla death-drop mechanic — the
    // server only seeds the amount): rendered through the SAME pickup markers
    // (money tint) keyed off the drop ids; claiming is session-side (walking
    // onto it adds money + pushes packet 205), this only draws them.
    // Drop ids are a LOCAL counter from 1 and RPC 95 pickup ids are small client-mapped
    // integers too — the shared PickupsSystem keys by id, so drops live in their own range.
    const DEATH_DROP_ID_BASE = 1 << 20;
    const dropMarkers = new Set<number>();
    game.addSystem({
      name: 'mp-death-drops',
      update(): void {
        if (mp.status().connection !== 'online') {
          for (const id of dropMarkers) {
            serverPickups.despawn(DEATH_DROP_ID_BASE + id);
          }
          dropMarkers.clear();

          return;
        }
        const drops = mp.deathDropsOf();
        for (const id of [...dropMarkers]) {
          if (!drops.has(id)) {
            dropMarkers.delete(id);
            serverPickups.despawn(DEATH_DROP_ID_BASE + id);
          }
        }
        for (const drop of drops.values()) {
          if (!dropMarkers.has(drop.id)) {
            dropMarkers.add(drop.id);
            serverPickups.spawn({
              Model: 1212, // the money-bag tint
              PickupID: DEATH_DROP_ID_BASE + drop.id,
              Position: { ...drop.position },
              Type: 1,
            });
          }
        }
      },
    });

    // Pickup/script effects (RPC 14/66/22) replace absolute combat vitals; weapons grant through
    // the same equip path as the debug set (slot + ammo from weapon.dat; the Q cycle picks the
    // granted weapon up via WeaponInventory). Like the bullet path, effects push state right
    // here — a hidden tab has no frames to carry the new values.
    mp.onPlayerEffect((effect) => {
      if (effect.kind === 'spawn') {
        cameraScript.releaseOnSpawn();
        localDriveByEpoch++;
        localDriveByIdentity = null;
        vehicleHitHistory.clear(Date.now());
        automobileBurn.reset();
        passengerAutomobileBurn.reset();
        passengerCombatOwner = null;
        vehicleBurningMs = 0;
        passengerBurningMs = 0;
        // Ordered life events run before the new life's script vitals, including without rAF.
        mpPendingTeleport = null;
        destinationPlacement.cancel();
        mpHealth.respawn();
        swimming.reset();
        character.controllerSystem.resetCrouching();
        character.controllerSystem.resetFalling();
        victimHistory.clear(Date.now());
        mpWasted = false;
        mpPlacedSession = 'spawned';
        // Seed this life before ordered OnPlayerSpawn grants; a later frame must not overwrite them.
        mpSpawnArmedGate.beginLife(resetClassWeapons(weaponSystem, mpSpawnWeapons ?? mp.classInfoOf()));
        // The class/SetSpawnInfo position is what the server itself assigned at this spawn
        // (open.mp RPC 52: pos_ = cls.spawn); later server positions override it in order.
        const spawnTarget = spawnTrace.beginSpawn(performance.now(), mp.classSpawnOf()?.position);
        if (spawnTarget !== null) {
          mpPlaceAtSpawnSpot({ x: spawnTarget[0], y: spawnTarget[1], z: spawnTarget[2] });
        }
        if (!enterVehicle.isBusy()) {
          mpControlFrozen = false;
          character.controllerSystem.setEnabled(true);
        }
        mp.setLocalState(readLocalState());
      } else if (effect.kind === 'spawnInfo') {
        mpSpawnWeapons = effect.data;
        spawnTrace.noteSetSpawnInfo(effect.data.Spawn);
      } else if (effect.kind === 'health') {
        // RPC14 replaces current health without restoring armour spent by combat.
        if (mpHealth.isDead() && effect.health > 0) victimHistory.clear(Date.now());
        mpHealth.setHealth(effect.health);
        weaponSystem.setEnabled(weaponControlEnabled());
        mp.setLocalState(readLocalState());
      } else if (effect.kind === 'armour') {
        mpHealth.setArmour(effect.armour);
        mp.setLocalState(readLocalState());
      } else if (effect.kind === 'weapon') {
        const name = sampWeaponName(effect.weapon);
        if (name !== undefined) {
          weaponSystem.grant(name, effect.ammo);
        }
      } else if (effect.kind === 'specialAction') {
        // RPC 88: the script sets our action (13 = stop cellphone clears it too).
        mpSpecialAction = effect.action === 13 ? 0 : effect.action;
        mp.setLocalState(readLocalState()); // rides the foot sync's SpecialAction byte
      }
    });

    // Local special-action trigger (M5-9): F6 toggles hands-up (10) — the
    // action rides our foot sync so other players render the pose marker.
    window.addEventListener('keydown', (event) => {
      if (event.code === 'F6' && mp.status().connection === 'online') {
        event.preventDefault();
        mpSpecialAction = mpSpecialAction === 10 ? 0 : 10;
        mp.setLocalState(readLocalState());
      }
    });

    // Driver unhitch (docs/trailers-planes-2026-10-30 §4): KeyU releases the towed trailer while
    // we drive the cab; the tracker keeps it ignored until the pair separates (REARM_DISTANCE).
    // [JUDGEMENT] page-lifetime like every bootstrap window listener here (one bootstrap per page
    // load, module-scope) — there is no teardown hook that removes them.
    const onUnhitchKey = (event: KeyboardEvent): void => {
      if (
        event.code !== UNHITCH_KEY ||
        event.repeat ||
        mpTrailerLink === null ||
        mpTwin?.vehicleId !== mpTrailerLink.cabId
      ) {
        return;
      }
      if ((event.target as HTMLElement | null)?.tagName === 'INPUT') return; // chat box
      hitchTracker.unhitch(mpTrailerLink.trailerId);
      mpTrailerLink = null;
      mp.setTrailerState(null);
    };
    window.addEventListener('keydown', onUnhitchKey);

    // Plane landing gear (docs/trailers-planes-2026-10-30 §6.3): KeyG is the right-stick click
    // stand-in; accepted only airborne with a retractable gear (PlaneDynamics.pressGear).
    const onPlaneGearKey = (event: KeyboardEvent): void => {
      if (event.code !== PLANE_GEAR_KEY || event.repeat) return;
      if ((event.target as HTMLElement | null)?.tagName === 'INPUT') return; // chat box
      const car = enterVehicle.getActive();
      if (car?.kind !== 'plane' || enterVehicle.seatedRole() !== 'driver') return;
      character.physics.pressPlaneGear(car.body);
    };
    window.addEventListener('keydown', onPlaneGearKey);

    // Weapons × multiplayer — the bullet-sync seam from the hit-event bus docs: aim → packet 203 at
    // WeaponRate, each fired round → packet 206. Remote players register as weapon hit targets keyed by
    // their SA-MP playerId (dummies live at ids ≥ 1e6 and are LOCAL — their hits never leave the tab);
    // targets stream out by update staleness, which works on the worker path too (no session pool there).
    const REMOTE_PED_HALF: Vec3 = [0.35, 0.35, 0.9];
    /** Foot-sync staleness that drops a remote's hit target (~10 s without a packet = streamed out). */
    const REMOTE_STALE_MS = 10_000;
    // Gunshot SFX alternates L/R per vanilla PlayGunSounds — one parity bit for local + remote.
    let gunshotRight = false;
    /** Play one weapon's authored SA fire set (bank 143) at a GTA Z-up position. */
    const playGunshot = (weaponId: number, origin: Vec3): void => {
      const fire = WEAPON_FIRE_SOUNDS[weaponId];
      if (fire === undefined) {
        return; // weapon the SFX table doesn't know stays silent
      }
      gunshotRight = !gunshotRight;
      audio.play(weaponShotRef(weaponId, gunshotRight), {
        gain: dbToGain(fire.volumeOffsetDb),
        playbackRate: fire.frequencyScale * (0.98 + Math.random() * 0.04),
        position: gtaToScene(origin),
      });
      audioCounts.gunshots++;
    };
    const remotePositions = new Map<number, { at: number; pos: { x: number; y: number; z: number } }>();
    const remoteHitTargetIds = new Set<number>();
    // The melee strike seam (first melee slice): RPC 115 Give ONLY for remote
    // SA-MP players — dummy ids ≥ 1e6 never reach the wire, and the victim's
    // client owns Take authority and all health (nothing is applied locally).
    meleeSwings.onStrike((strike: MeleeStrike) => {
      if (!remoteHitTargetIds.has(strike.playerId)) {
        return;
      }
      mp.reportDamage({
        bodypart: strike.bodypart,
        damage: strike.damage,
        playerId: strike.playerId,
        taking: false,
        weaponId: strike.weaponId,
      });
    });
    mp.onRemoteUpdate((update) => {
      if (update.type === 'streamIn') weaponSkills.seed(update.playerId, update.data.SkillLevel);
      if (update.type === 'streamOut') weaponSkills.remove(update.playerId);
    });
    const receiveVehicleBullet = (update: Extract<RemoteUpdate, { type: 'incomingVehicleBullet' }>): void => {
      const now = Date.now();
      const twin = refreshVehicleCombatOwner();
      const info = weaponSkills.info(update.playerId, update.data.WeaponID);
      const damage = vehicleBulletDamage(info);
      const before = mpTwinHealth;
      const decision =
        twin !== null && twin.vehicleId === update.vehicleId && damage !== null && info !== null
          ? vehicleHitHistory.resolve(
              update.data,
              update.receivedAtMs,
              now,
              info.range,
              (pose, origin, direction, reach) =>
                character.physics.raycastBodyAtPose(
                  twin.enterable.body,
                  { position: pose.position, quaternion: pose.rotation },
                  origin,
                  direction,
                  reach,
                ),
            )
          : { accepted: false, matchedAgeMs: null, reason: twin === null ? 'no-authority' : 'unsupported-weapon' };
      const applied = decision.accepted && damage !== null ? applyDriverVehicleBullet(before, damage) : null;
      if (applied !== null) {
        mpTwinHealth = applied.health;
        mp.setVehicleState(readLocalVehicleState());
        if (applied.lethal) mp.reportVehicleDeath(update.vehicleId);
      }
      vehicleCombatReceived.push({
        accepted: applied !== null,
        at: now,
        healthAfter: mpTwinHealth,
        healthBefore: before,
        loss: applied?.loss ?? 0,
        matchedAgeMs: decision.matchedAgeMs,
        reason: decision.accepted && applied === null ? 'damage-disabled' : decision.reason,
        shooterId: update.playerId,
        vehicleId: update.vehicleId,
        weapon: update.data.WeaponID,
      });
      if (vehicleCombatReceived.length > 128) vehicleCombatReceived.shift();
    };
    // Victim-side melee inference (the wire carries no strike event — see the watcher's
    // module note): the recovered FightStrike reach gate at the inferred hit marker, then
    // the bullet-take reaction order — MpHealth, pain SFX, Take report, knockdown roll,
    // vitals push. Own type guard: only foot syncs reach the watcher, never a bullet.
    const receiveFootMeleeInference = (update: RemoteUpdate): void => {
      if (update.type !== 'foot') {
        return;
      }
      const detection = victimMeleeWatcher.observe(update.playerId, Date.now(), {
        keys: update.data.Keys,
        localHeading: liveLocalGtaHeading(),
        localHealth: mpHealth.health(),
        localPosition: character.viewOf(),
        position: [update.data.Position.x, update.data.Position.y, update.data.Position.z],
        weaponId: update.data.WeaponAdditionalKey & 0x3f,
      });
      if (detection === null) {
        return;
      }
      const applied = mpHealth.applyHit(detection.weaponId, 3, detection.damage);
      if (applied <= 0) {
        return; // the ledger rejected the hit (e.g. already dead): nothing to react to
      }
      const feet = character.viewOf();
      audio.play(painRef('male'), { gain: 0.7, position: gtaToScene([feet[0], feet[1], feet[2] + 1]) });
      audioCounts.pain++;
      // Accepted damage establishes kill attribution before the health push.
      mp.reportDamage({
        bodypart: 3,
        damage: applied,
        playerId: detection.attackerId,
        taking: true,
        weaponId: detection.weaponId,
      });
      victimMeleeWatcher.noteReaction(detection.reaction === null ? null : presentVictimReaction(detection.reaction));
      // A hidden tab has no render frames: publish accepted vitals immediately.
      weaponSystem.setEnabled(weaponControlEnabled());
      mp.setLocalState(readLocalState());
    };
    mp.onRemoteUpdate((update) => {
      receiveFootMeleeInference(update);
      if (update.type === 'streamOut' || update.type === 'death') {
        remotePositions.delete(update.playerId);
        remoteHitTargetIds.delete(update.playerId);
        weaponSystem.removeHitTarget(update.playerId);
        victimMeleeWatcher.forget(update.playerId);
      }
      if (update.type === 'incomingVehicleBullet') {
        receiveVehicleBullet(update);

        return;
      }
      if (update.type === 'incomingBullet') {
        const now = Date.now();
        const before = { armour: mpHealth.armour(), health: mpHealth.health() };
        const decision = victimHistory.resolve(update.data, update.receivedAtMs ?? now, now);
        if (mp.status().session !== 'spawned' || mp.spectatingOf().enabled || mpHealth.isDead()) {
          decision.accepted = false;
          decision.reason = 'no-pose';
        }
        // Shotgun victims regenerate their own pellets from the coarse relay against the
        // matched historical pose (native receivers re-run SetUpPelletCol independently).
        const shotgun = weaponSkills.shotgun(update.playerId, update.data.WeaponID);
        let pellets: null | { count: number; total: number } = null;
        if (shotgun !== undefined && decision.accepted && decision.zones !== undefined) {
          const shotOrigin: Vec3 = [update.data.Origin.x, update.data.Origin.y, update.data.Origin.z];
          const shotHit: Vec3 = [update.data.HitPos.x, update.data.HitPos.y, update.data.HitPos.z];
          const zones = decision.zones;
          const normal = shotgunCoarseNormal(shotOrigin, shotHit, zones);
          const aggregate =
            normal === null
              ? null
              : aggregateShotgunPellets({
                  accuracy: shotgun.accuracy,
                  normal,
                  origin: shotOrigin,
                  ownerForward: shotgunFallbackAxis(shotOrigin, shotHit),
                  point: shotHit,
                  random: pelletRandom,
                  segmentHit: (from, dir, length) => raycastPedHitZones(from, dir, length, zones),
                  weapon: shotgun.name,
                });
          if (aggregate === null || aggregate.count < 1) {
            decision.accepted = false;
            decision.reason = 'zone-miss';
          } else {
            pellets = { count: aggregate.count, total: aggregate.total };
            decision.bodypart = aggregate.bodypart ?? decision.bodypart;
          }
        }
        const damage =
          decision.accepted && decision.bodypart !== null
            ? mpHealth.applyHit(
                update.data.WeaponID,
                decision.bodypart,
                pellets !== null && shotgun !== undefined
                  ? Math.round(shotgun.perPellet * pellets.count * 100) / 100
                  : weaponSkills.damage(update.playerId, update.data.WeaponID),
              )
            : 0;
        if (damage > 0 && decision.bodypart !== null) {
          const feet = character.viewOf();
          audio.play(painRef('male'), { gain: 0.7, position: gtaToScene([feet[0], feet[1], feet[2] + 1]) });
          audioCounts.pain++;
          // Accepted damage establishes kill attribution before the health push, including in the worker.
          mp.reportDamage({
            bodypart: decision.bodypart,
            damage,
            playerId: update.playerId,
            taking: true,
            weaponId: update.data.WeaponID,
          });
        }
        combatReceived.push({
          ...decision,
          armourAfter: mpHealth.armour(),
          armourBefore: before.armour,
          at: now,
          healthAfter: mpHealth.health(),
          healthBefore: before.health,
          pellets,
          queueAgeMs: now - (update.receivedAtMs ?? now),
          receivedAtMs: update.receivedAtMs ?? now,
          shooterId: update.playerId,
          weapon: update.data.WeaponID,
          zones: undefined, // keep diagnostics light — the aggregate already carries the outcome
        });
        if (combatReceived.length > 256) combatReceived.shift();
        // A hidden tab has no render frames: publish accepted armour/health changes immediately.
        weaponSystem.setEnabled(weaponControlEnabled());
        mp.setLocalState(readLocalState());

        return;
      }
      // Remote gunfire SFX: the relay's origin is the shooter's muzzle. (mpWorld's own
      // subscription draws the tracer — one event, two consumers.)
      if (update.type === 'remoteBullet') {
        const { x, y, z } = update.data.Origin;
        playGunshot(update.data.WeaponID, [x, y, z]);
        const shooterRoot = mpWorld.playerEntityOf(update.playerId)?.wrapper.position;
        fireGunfire(
          remoteBulletShot(update.data, {
            cameraPosition: cameraGta(),
            fireDelayMs: weaponSkills.info(update.playerId, update.data.WeaponID)?.fireDelayMs,
            groundZ: shooterRoot === undefined ? undefined : shooterRoot.z - 1, // [JUDGEMENT] ped origin is ~1 m above the floor
            muzzle: remoteWeaponVisuals.get(update.playerId)?.muzzlePosition() ?? null,
            playerId: update.playerId,
          }),
          'remote',
        );

        return;
      }
      // Riders send no foot sync (packet 211 instead) — refresh their hit box from the
      // passenger position so a riding ped stays a shootable target; drivers (200) likewise,
      // or a long drive hit the 10 s stale reaper and lost its target + label anchor.
      if (update.type !== 'foot' && update.type !== 'passenger' && update.type !== 'vehicle') {
        return;
      }
      const pos = update.data.Position;
      remotePositions.set(update.playerId, { at: performance.now(), pos: { x: pos.x, y: pos.y, z: pos.z } });
      wanOnSync(update.playerId, performance.now(), [pos.x, pos.y, pos.z]);
      if (!remoteHitTargetIds.has(update.playerId)) {
        remoteHitTargetIds.add(update.playerId);
        weaponSystem.addHitTarget({
          // Packet206 offsets are relative to the rendered entity root, not an AABB center.
          center: (): Vec3 => {
            const root = mpWorld.playerEntityOf(update.playerId)?.wrapper.position;
            const live = remotePositions.get(update.playerId)?.pos ?? pos;

            return root ? [root.x, root.y, root.z] : [live.x, live.y, live.z];
          },
          halfExtents: REMOTE_PED_HALF,
          id: update.playerId,
          kind: 'ped',
          raycast: (origin, direction, reach) =>
            raycastPedHitZones(
              origin,
              direction,
              reach,
              samplePedHitZones(mpWorld.playerEntityOf(update.playerId)?.wrapper ?? null),
            ),
        });
      }
    });

    // Bullet sync 206 per fired round. `weaponShot` fires before the ray resolves, `weaponHit` after —
    // so a shot is held pending and resolved by its hit, or flushed as a world miss that frame.
    let pendingShot: null | { dir: Vec3; origin: Vec3; row: (typeof combatShots)[number]; weapon: number } = null;
    const toVec = (v: Vec3): { x: number; y: number; z: number } => ({ x: v[0], y: v[1], z: v[2] });
    const worldMiss = (shot: { dir: Vec3; origin: Vec3; weapon: number }): void => {
      // hitType 0 wants a point along the ray (the server derives the direction from origin→hitPos).
      const hitPos: Vec3 = [
        shot.origin[0] + shot.dir[0] * 100,
        shot.origin[1] + shot.dir[1] * 100,
        shot.origin[2] + shot.dir[2] * 100,
      ];
      mp.sendBulletSync({
        hitId: 0,
        hitPos: toVec(hitPos),
        hitType: 0,
        offset: toVec(shot.dir),
        origin: toVec(shot.origin),
        weapon: shot.weapon,
      });
    };
    weaponSystem.hits.on('weaponShot', (shot) => {
      const weapon = sampWeaponId(shot.weapon);
      if (weapon === undefined) {
        return; // granted set the table doesn't know — keep it local
      }
      if (pendingShot !== null) {
        worldMiss(pendingShot); // the previous round hit nothing registered
      }
      const row: (typeof combatShots)[number] = {
        at: Date.now(),
        bodypart: null,
        hitId: null,
        pellets: null,
        point: null,
        weapon,
      };
      combatShots.push(row);
      if (combatShots.length > 256) combatShots.shift();
      pendingShot = { dir: shot.dir, origin: shot.origin, row, weapon };
    });
    weaponSystem.hits.on('weaponHit', ({ dir, hit, origin }) => {
      const shot = pendingShot;
      pendingShot = null;
      if (shot === null) {
        return;
      }
      if (hit.type === 'world' && hit.body !== undefined) {
        const vehicle = [...remoteVehicleCollisions].find(([, row]) => row.collision.snapshot().body === hit.body);
        if (vehicle !== undefined) {
          const [vehicleId] = vehicle;
          const entity = mpWorld.vehicleEntityOf(vehicleId);
          const center = entity?.wrapper.position;
          if (center !== undefined && !mpWorld.isVehicleClaimed(vehicleId) && mp.vehiclesOf().has(vehicleId)) {
            shot.row.hitId = vehicleId;
            shot.row.point = hit.point;
            mp.sendBulletSync({
              hitId: vehicleId,
              hitPos: toVec(hit.point),
              hitType: 2,
              offset: toVec([hit.point[0] - center.x, hit.point[1] - center.y, hit.point[2] - center.z]),
              origin: toVec(origin),
              weapon: shot.weapon,
            });
            vehicleCombatShots.push({ at: Date.now(), point: [...hit.point], vehicleId, weapon: shot.weapon });
            if (vehicleCombatShots.length > 128) vehicleCombatShots.shift();

            return;
          }
        }
      }
      // Only remote SA-MP players sync as hitType 1 (dummy ids ≥ 1e6 never do); anything else is world.
      const remoteHit = hit.type === 'ped' && remoteHitTargetIds.has(hit.entity.id) ? hit.entity : null;
      if (remoteHit === null) {
        mp.sendBulletSync({
          hitId: 0,
          hitPos: toVec(hit.point),
          hitType: 0,
          offset: toVec(dir),
          origin: toVec(origin),
          weapon: shot.weapon,
        });

        return;
      }
      // Shotgun aggregation: the native report carries the LAST successful pellet's part and
      // perPellet × collidedCount damage; the wire still sends exactly one coarse 206.
      const pellets = hit.type === 'ped' ? (hit.pellets ?? null) : null;
      const bodypart = hit.type === 'ped' ? (pellets?.bodypart ?? hit.bodypart ?? null) : null;
      const center = remoteHit.center();
      shot.row.hitId = remoteHit.id;
      shot.row.bodypart = bodypart;
      shot.row.pellets = pellets;
      shot.row.point = hit.point;
      mp.sendBulletSync({
        hitId: remoteHit.id,
        hitPos: toVec(hit.point),
        hitType: 1,
        // Player hit offsets are relative to the actual rendered target root.
        offset: toVec([hit.point[0] - center[0], hit.point[1] - center[1], hit.point[2] - center[2]]),
        origin: toVec(origin),
        weapon: shot.weapon,
      });
      // RPC 115 OnPlayerGiveDamage (M5-10): the shooter reports the weapon.dat damage it expects
      // the victim to take (the victim's own report is authoritative for its health).
      const perShot =
        weaponSkills.damage(mp.localPlayerId() ?? -1, shot.weapon) ?? mpDamageByWeaponId[shot.weapon] ?? 0;
      const given = pellets !== null ? Math.round(perShot * pellets.count * 100) / 100 : perShot;
      if (given > 0) {
        mp.reportDamage({
          bodypart: bodypart ?? BODY_PART.Torso,
          damage: given,
          playerId: remoteHit.id,
          taking: false,
          weaponId: shot.weapon,
        });
      }
    });

    // Local gunshot SFX: every fired round plays at the muzzle (the shot origin — GTA Z-up,
    // converted to scene). Runs on the same public hit-event bus as bullet-sync above.
    weaponSystem.hits.on('weaponShot', (shot) => {
      playGunshot(sampWeaponId(shot.weapon) ?? -1, shot.origin);
    });

    // Aim sync 203 at WeaponRate (the session's own default cadence; both connection paths are per-call).
    const localWeaponTaskSync = new LocalWeaponTaskSync();
    let lastWeaponTaskSync: null | { at: number; camMode: number; zoomWeaponState: number } = null;
    const aimDir = new Vector3();
    game.addSystem({
      name: 'weapon-netcode',
      update: (): void => {
        const now = performance.now();
        if (pendingShot !== null) {
          worldMiss(pendingShot);
          pendingShot = null;
        }
        // Stale remotes lose their hit target (last position would ghost hits).
        for (const [playerId, entry] of remotePositions) {
          if (now - entry.at > REMOTE_STALE_MS) {
            remotePositions.delete(playerId);
            remoteHitTargetIds.delete(playerId);
            weaponSystem.removeHitTarget(playerId);
          }
        }
        const weapon = weaponSystem.hudState();
        const syncedTask = localWeaponTaskSync.update(
          {
            aiming: weapon.aiming,
            clip: weapon.clip,
            enabled: weaponControlEnabled(),
            inVehicle: driveByFreeAim && localPassengerContext.kind === 'passenger',
            reloading: weapon.reloading,
            weaponId: sampWeaponId(weapon.name ?? '') ?? 0,
          },
          now,
        );
        if (!syncedTask) return;
        lastWeaponTaskSync = { ...syncedTask, at: now };
        const camera = game.getCamera();
        const front = camera.getWorldDirection(aimDir);
        const camPos = camera.position;
        const feet = character.viewOf();
        const passenger = localPassengerContext.kind === 'passenger' ? localPassengerContext : null;
        const state: LocalAimState = {
          // Fixed-side passenger aim follows the actual authored barrel used by206.
          aimZ: passenger?.origin[2] ?? feet[2] + 1,
          aspectRatio: Math.round((window.innerWidth / Math.max(1, window.innerHeight)) * 100),
          camFront: passenger ? toVec([...passenger.direction]) : { x: front.x, y: -front.z, z: front.y },
          camMode: syncedTask.camMode,
          camPos: passenger ? toVec([...passenger.origin]) : { x: camPos.x, y: -camPos.z, z: camPos.y },
          zoomWeaponState: syncedTask.zoomWeaponState,
        };
        mp.sendAimSync(state);
      },
    });

    // Stream map cells around the player (full models near, LODs ringing out).
    const streaming = new StreamingSystem(
      adapter,
      game.getStreamingRoot(),
      () => streamingFocusOf(character.viewOf(), mpScriptCameraFocus),
      game.getConfig(),
    );
    game.addSystem(streaming);
    game.setStreamingSystem(streaming);

    // Track which city the player is in (map.zon boxes) → `game.setCity` emits `'city'` on change (HUD/debug;
    // later: cross-fade the weather for that city). Plan 035.
    // Zones: city/desert (weather) from map.zon + info.zon counties; district name (HUD) from all info.zon zones
    // resolved through the GXT (loaded earlier, with the vehicle defs). info.zon + the GXT are fetched once and shared.
    const cityBoxes = loadCityBoxes(fs, 'data/map.zon');
    const infoZones = loadInfoZones(fs, 'data/info.zon');

    // On a region crossing: update the city state, and follow the weather for that region while KEEPING the
    // current type (cross-fades over weatherTransitionSeconds). Desert boxes go FIRST so they win over the
    // coarse Las Venturas city box where it overruns Bone County.
    // While a SERVER owns the weather (SA-MP RPC 152 — see the mp worldState wiring below), the city-driven
    // switch is suppressed: the server decides, and fighting it would cross-fade away its choice.
    const desertBoxes: CityBox[] = infoZones.flatMap((zone) =>
      isDesertZone(zone.name) ? [{ city: 'DESERT' as const, max: zone.max, min: zone.min }] : [],
    );
    game.addSystem(
      new CityZoneSystem([...desertBoxes, ...cityBoxes], character.viewOf, (city) => {
        game.setCity(city);
        if (!mpServerWeather) {
          game.setWeather(weatherForCity(WEATHER_NAMES, game.getWeather(), city));
        }
      }),
    );

    // District name HUD: the smallest containing info.zon zone → its GXT text (the zone's text LABEL is the GXT
    // key; numbered districts like OCEAF1/2/3 share label OCEAF). Blank/whitespace names = no label → hidden.
    const namedZones: NamedZone[] = infoZones.map((zone) => ({ max: zone.max, min: zone.min, name: zone.label }));
    game.addSystem(
      new ZoneNameSystem(namedZones, character.viewOf, (key) => game.setZone((gxt?.get(gxtKeyHash(key)) ?? '').trim())),
    );

    // Show/hide time-of-day (tobj) objects (lit-window night variants, etc.) by the game hour.
    game.addSystem(new TimedObjectSystem(game.getStreamingRoot(), () => game.getHours()));

    // Night lights ride two signals: the **coronas** cross-fade by the smooth sun-height night factor
    // (`sky.godraysSource.userData.night`) so they fade with the ambient at dusk/dawn; the baked **night vertex
    // colours** instead ride a fixed wall-CLOCK schedule — `clockNightFactor(hour, night.litFade)`: dawn from
    // `litFade` (6–7), dusk the native 20–21 (the sun window still reads `litFade`). Neither uses the hard 20→6
    // lamp hour-window, which snapped lamps off out of sync.
    // SA prelit world (plan 038): the brightness scalars live in `graphics.worldLight` (debug →
    // Atmosphere); only the fixed hues stay here. Day arc follows the SUN HEIGHT (peak at noon →
    // warm dim near the horizon), like SA's per-hour timecyc table — otherwise dawn snaps to full
    // brightness on the clock fade and the sunrise/sun disc/god-rays all read wrong.
    const WORLD_DAWN_HUE = new Color(1, 0.89, 0.84); // warm horizon dim (× duskBrightness)
    const WORLD_NIGHT_PRELIT_HUE = new Color(1, 1, 1.03); // faint cool cast on the night prelit
    const worldTintNight = new Color();
    const worldTintDayPeak = new Color();
    const worldTintDawn = new Color();
    const worldTintNightPrelit = new Color();
    const worldTintDayArc = new Color();
    // Timed window overlays: authored additive glow base, scaled live by the `night.windowGlow` knob.
    const WINDOW_GLOW_BASE = 1.2;
    // `?nocull=1` (debug): disable frustum culling on every streamed mesh each frame — if a
    // "missing" model appears, its bounding sphere (not the geometry) is the bug.
    const noCull = new URLSearchParams(window.location.search).get('nocull') === '1';
    // `?shadowdebug=1`: paint the world-shadow term red + draw the sun shadow camera frustum, to
    // separate it from SSAO / baked prelit darkening while calibrating plan 038.
    const shadowDebug = new URLSearchParams(window.location.search).get('shadowdebug') === '1';
    worldShadowUniforms.uWorldShadowDebug.value = shadowDebug ? 1 : 0;
    const shadowHelper = shadowDebug ? new CameraHelper(sky.getSunShadow().camera) : null;
    if (shadowHelper) {
      game.getScene().add(shadowHelper);
    }

    // Animated map objects (plan 041): UV-animated textures (signs/waterfalls scroll their map
    // UVs via shared dict uniforms — every instance in sync, like vanilla) + IFP-animated clumps
    // (oil pumps, windmills — per-object mixers; streamed-out objects pause automatically).
    game.addSystem({
      name: 'map-animations',
      update(delta: number): void {
        updateUvAnimations(performance.now() / 1000);
        updateAnimatedObjects(delta);
        // 2dfx particle emitters (plan 044): lifecycle lives in the vertex shader off this clock.
        particleTimeUniform.value = performance.now() / 1000;
        // 2dfx escalators (plan 044): step rows loop along their baked paths off the same clock.
        updateEscalators(performance.now() / 1000);
      },
    });

    // Procedural clutter gating (plan 042): apply the live per-category config — enabled /
    // drawDistance (view distance in Z-up world space) / density (lottery count cutoff).
    game.addSystem({
      name: 'procobj',
      update(): void {
        updateProcObjMeshes(character.viewOf(), game.getConfig().graphics.procobj);
      },
    });

    // World 2dfx particle effects gating (plan 044): enabled toggle + draw distance (replaces
    // the systems' authored CULLDIST; the shader fade uses the same distance — no popping).
    game.addSystem({
      name: 'effects',
      update(): void {
        updateParticleEffects(character.viewOf(), game.getConfig().graphics.effects);
      },
    });

    game.addSystem({
      name: 'coronas',
      update(): void {
        const { lights, night, worldLight } = game.getConfig().graphics;
        const nightFactor = (sky.godraysSource.userData.night as number | undefined) ?? 0;
        coronaMaterial.uniforms.uOn.value = lights.enabled ? nightFactor : 0;
        coronaMaterial.uniforms.uViewportHeight.value = canvas.height || canvas.clientHeight;
        particleViewportUniform.value = canvas.height || canvas.clientHeight;
        coronaMaterial.uniforms.uDrawDistance.value = night.coronaDrawDistance;
        // Timed window overlays glow additively over the world material's night blend; the existing
        // `night.windowGlow` debug knob keeps scaling them (1.0 = the authored 1.2 base inside the uniform).
        windowGlowUniform.value = WINDOW_GLOW_BASE * night.windowGlow;
        // Dynamic objects (player/vehicles) self-illuminate at night via a shader fill (plan 034), faded by the
        // sun-height factor (how dark it actually is) × the configurable strength.
        nightFillUniform.value = nightFactor * night.dynamicObjectsFill.strength;
        nightFillRim.value = night.dynamicObjectsFill.rim;
        // SA prelit world (plan 038): the day↔night prelit blend rides the same wall-clock fade as the lit
        // windows; the global tint dims models without night prelit toward the weather's timecyc ambient.
        // Driven unconditionally — the uniforms are inert in 'dynamic' mode (no world materials exist).
        dnBalanceUniform.value = clockNightFactor(game.getHours(), night.litFade);
        const amb = skySample(game.getHours()).amb;
        worldTintNight
          .setRGB(amb[0] / 255, amb[1] / 255, amb[2] / 255, SRGBColorSpace)
          .multiplyScalar(worldLight.lodNightAmbScale);
        worldTintDayPeak.setScalar(worldLight.dayBrightness);
        worldTintDawn.copy(WORLD_DAWN_HUE).multiplyScalar(worldLight.duskBrightness);
        worldTintNightPrelit.copy(WORLD_NIGHT_PRELIT_HUE).multiplyScalar(worldLight.nightPrelitBrightness);
        // Day arc by sun height (nightFactor ramps as the sun nears the horizon) — smooth sunrise/sunset.
        worldTintDayArc.copy(worldTintDayPeak).lerp(worldTintDawn, nightFactor);
        // No-night models (LODs): day arc → dark night ambient; night-prelit models: day arc → the
        // night-prelit level (their own night set carries the picture; this only scales its brightness).
        worldTintUniform.value.copy(worldTintDayArc).lerp(worldTintNight, dnBalanceUniform.value);
        worldDayTintUniform.value.copy(worldTintDayArc).lerp(worldTintNightPrelit, dnBalanceUniform.value);
        // Manual shadow-receive on the unlit world (plan 038 iter 3): mirror the sun's shadow map +
        // matrix into the world material, with strength = config × day factor × overcast fade.
        // `autoUpdate` gate: while the sun isn't actually casting (night / below horizon / heavy
        // overcast) the SkyPlugin freezes the shadow render — sampling that STALE map pointed dawn
        // shadows the wrong way (yesterday's sunset direction), so the term must be fully off.
        const sunShadow = sky.getSunShadow();
        const { shadows } = game.getConfig().graphics;
        worldShadowUniforms.uWorldShadowMap.value = sunShadow.map?.texture ?? null;
        worldShadowUniforms.uWorldShadowMatrix.value = sunShadow.matrix;
        worldShadowUniforms.uWorldShadowMapSize.value.copy(sunShadow.mapSize);
        // (1 − nightFactor)² — squared so low-sun (dawn/dusk) shadows dissolve fast: at horizon sun the
        // geometric shadow length explodes (1/tan elevation), and a 30 m faint streak reads as a glitch.
        const sunUp = (1 - nightFactor) * (1 - nightFactor);
        worldShadowUniforms.uWorldShadowStrength.value =
          shadows.enabled && sunShadow.autoUpdate && worldShadowUniforms.uWorldShadowMap.value
            ? worldLight.shadowStrength * sunUp * sunShadow.intensity
            : 0;
        shadowHelper?.update(); // debug frustum follows the view-snapped shadow camera
        if (noCull) {
          // Diagnostic only: brute-force per frame so freshly streamed cells are covered too.
          game.getStreamingRoot().traverse((object) => {
            object.frustumCulled = false;
          });
        }
      },
    });

    // Stream static collision (HD cells) around the player so it has ground everywhere.
    // Clutter knob changes re-stream physics so collision matches the rendered set; debounced —
    // a slider drag fires many config patches, and a full collider rebuild per tick would stutter.
    let colliderReloadTimer: number | undefined;
    const reloadClutterColliders = (): void => {
      window.clearTimeout(colliderReloadTimer);
      colliderReloadTimer = window.setTimeout(() => {
        adapter.invalidateColliderCache();
        collisionStreaming.reload();
      }, 300);
    };

    // Painted cars parked near the spawn (native Z-up under the −90°X root). Each is a
    // dynamic physics body whose chassis collider is the convex hull of its embedded COL
    // (gravity rests it on its raycast wheels; the full COL is kept for later damage).
    const passengerPose = { position: new Vector3(), rotation: new Quaternion() };
    game.addSystem({
      fixedUpdate(): void {
        const twin = mpTwin;
        if (
          twin === null ||
          !twin.passenger ||
          mp.status().connection !== 'online' ||
          !mpWorld.isVehicleClaimed(twin.vehicleId) ||
          !mpTwinMatchesStream(twin) ||
          mpWorld.vehicleEntityOf(twin.vehicleId)?.interiorOf() !== adapter.interiorOf()
        )
          return;
        const pose = mpWorld.vehiclePoseOf(twin.vehicleId, passengerPose);
        if (pose === null) return;
        // After physics, before seat placement and render sync: the received chassis owns
        // the whole ride. Neither gravity nor a passenger input may simulate this body.
        character.physics.holdBody(
          twin.enterable.body,
          [pose.position.x, pose.position.y, pose.position.z],
          [pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w],
        );
      },
      name: 'mp-passenger-pose',
    });
    const vehiclePhysics = new VehiclePhysicsSystem(character.physics);
    game.addSystem(vehiclePhysics);
    const vehicleDamage = new VehicleDamageSystem(character.physics, game.getLogger());
    game.addSystem(vehicleDamage);
    vehicleDamage.onLocalTransition = (body, part, state) => {
      const twin = mpTwin;
      if (!twin || twin.passenger || twin.unowned || twin.enterable.body !== body || twin.streamGeneration === undefined) return;
      if (!['bonnet', 'boot', 'door_lf', 'door_rf', 'windscreen', 'bump_front', 'bump_rear'].includes(part)) return;
      const wireState = { ok: 0, opened: 1, damaged: 2, openedDamaged: 3, missing: 4 }[state];
      const revision = ++localDamageRevision;
      pendingDamage.set(part, { revision, state });
      mp.reportVehiclePartDamage(twin.vehicleId, twin.streamGeneration, part, wireState, revision);
    };
    const localAircraft = new LocalAircraftVisualSystem(character.physics);
    game.addSystem(localAircraft);
    // Wave 3: the driven server vehicle's health (pool seed / RPC 147 / local damage) drives the aircraft's
    // engine smoke -> fire (aircraft-damage-rules.ts).
    game.addSystem({
      name: 'local-aircraft-health',
      update(): void {
        const twin = mpTwin;
        if (twin !== null) localAircraft.setHealth(twin.enterable.body, mpTwinHealth);
      },
    });
    const enterVehicle = new EnterVehicleSystem(
      character.input,
      character.viewOf,
      character.controllerSystem,
      character.placePlayer,
      animationSystem,
      (azimuth) => game.setFollowAzimuth(azimuth),
      (object) => game.setFollowTarget(object ?? player), // follow the car while seated, else the player
      game.getConfig(),
      character.physics,
      character.playerCollider,
      game.getLogger(),
    );
    game.addSystem(enterVehicle);
    let driveByBankRequested = false;
    const requestDriveByBank = (): void => {
      driveByBankRequested = true;
      void demandAnimationBank('drivebys.ifp').catch((error: unknown) => {
        logger.warn('physics', 'Passenger drive-by animation load failed', { error: String(error) });
      });
    };
    const readLocalDriveBy = (): null | PassengerDriveByCandidate => {
      const twin = mpTwin;
      const role = enterVehicle.seatedRole();
      const valid =
        twin !== null &&
        !twin.unowned &&
        (twin.passenger ? role === 'passenger' : role === 'driver' && twin.enterable.kind === 'car') &&
        enterVehicle.getActive() === twin.enterable &&
        mpTwinMatchesStream(twin) &&
        mpWorld.isVehicleClaimed(twin.vehicleId) &&
        mpWorld.vehicleEntityOf(twin.vehicleId)?.interiorOf() === adapter.interiorOf();
      const candidate: null | PassengerDriveByCandidate = valid
        ? {
            enabled: playerControlEnabled() && game.getConfig().gameState === 'play' && !swimming.snapshot().active,
            generation: twin.streamGeneration ?? -1,
            phase: 'seated',
            role: twin.passenger ? 'passenger' : 'driver',
            seat: twin.passenger ? twin.seat : 0,
            // [JUDGEMENT] driver: left-hand-drive default, the authored LHS drive-by clip.
            side: twin.passenger && twin.seat % 2 !== 0 ? 'right' : 'left',
            vehicleId: twin.vehicleId,
            weaponName: weaponSystem.hudState().name,
          }
        : null;
      if (candidate === null || !passengerDriveByEligible(candidate)) {
        localDriveByIdentity = null;
        localDriveByRole = null;

        return null;
      }
      localDriveByRole = candidate.role;
      const identity = `${localDriveByEpoch}:${candidate.vehicleId}:${candidate.generation}:${candidate.seat}:${candidate.weaponName}`;
      if (identity !== localDriveByIdentity) {
        localDriveByIdentity = identity;
        localDriveBySinceMs = performance.now();
      }

      return candidate;
    };
    refreshPassengerWeaponVisual = (): void => {
      const passenger = readLocalDriveBy();
      if (passenger === null) return;
      if (!driveByBankRequested) requestDriveByBank();
      localWeaponVisual ??= new PedWeaponVisual(player, game.getEntityRoot(), heldWeaponLoader, clips);
      const presentation = weaponSystem.presentation();
      game.getCamera().getWorldDirection(weaponFacing);
      localWeaponVisual.update({
        aiming: presentation.aiming,
        direction: weaponFacing,
        driveByIdentity: localDriveByIdentity ?? '',
        driveBySide: passenger.side,
        driveBySinceMs: localDriveBySinceMs,
        lastShotMs: presentation.lastAcceptedShotMs,
        nowMs: performance.now(),
        profile: presentation.info,
        // The driver shares the authored LHS drive-by clip; 'passenger' only selects that visual (remote drivers unchanged).
        seatRole: 'passenger',
        shotSequence: presentation.acceptedShotSequence,
        visible: true,
        weaponId: sampWeaponId(presentation.weaponName ?? '') ?? 0,
      });
      passengerVisualRefreshed = true;
    };
    weaponSystem.configureCombatContext(() => {
      const passenger = readLocalDriveBy();
      localDriveByFixed = null;
      localDriveByAim = { direction: null, source: 'none' };
      if (!enterVehicle.isBusy()) {
        localPassengerContext = { kind: 'on-foot' };
      } else if (passenger === null) {
        localPassengerContext = { kind: 'blocked' };
      } else {
        const muzzle = localWeaponVisual?.muzzlePose() ?? null;
        const vehicle = mpWorld.vehicleEntityOf(passenger.vehicleId);
        game.getCamera().getWorldDirection(weaponFacing);
        localDriveByFixed = muzzle === null ? null : [...muzzle.direction];
        localDriveByAim = driveByAim({
          aiming: weaponSystem.controlIntent().aim,
          fixed: localDriveByFixed,
          freeAim: driveByFreeAim,
          look: [weaponFacing.x, -weaponFacing.z, weaponFacing.y],
        });
        localPassengerContext = passengerCombatContext({
          ...passenger,
          direction: localDriveByAim.direction ?? [0, 0, 0],
          excludedTargetIds:
            vehicle === null
              ? []
              : [...remoteHitTargetIds].filter((id) => mpWorld.playerEntityOf(id)?.isSeatedIn(vehicle)),
          origin: muzzle?.origin ?? null,
        });
      }

      return localPassengerContext;
    });
    const readPassengerCombatWire = (active: boolean): ReturnType<typeof passengerControls> & { driveBy: boolean } => {
      const eligible = active && readLocalDriveBy() !== null;
      const intent = eligible ? weaponSystem.controlIntent() : { aim: false, fire: false };

      return {
        ...passengerControls(intent),
        driveBy: eligible && localPassengerContext.kind === 'passenger' && (intent.aim || intent.fire),
      };
    };
    // Explicit server lights override the occupied car's ordinary night fallback.
    const vehicleHeadlights = new VehicleHeadlightSystem(
      enterVehicle,
      () => game.isNight(),
      game.getStreamingRoot(),
      () => game.getConfig().graphics.headlights,
      GLOW_LAYER,
      game.getCamera(),
      (vehicle) => {
        const twin = mpTwin;
        if (twin === null || twin.enterable !== vehicle || !mpTwinMatchesStream(twin)) return null;

        return vehicleParameterOverride(mp.vehiclesOf().get(twin.vehicleId)?.Params?.lights);
      },
    );
    game.addSystem(vehicleHeadlights);
    game.addPlugin({
      dispose: () => {
        game.removeSystem(vehicleHeadlights);
        vehicleHeadlights.dispose();
      },
      install: () => undefined,
      name: 'vehicle-headlight-cleanup',
    });

    // Breakable props (plan 045): debris lifecycle clock + the smash triggers. Smashing collapses
    // the prop's InstancedMesh slots, flies its shatter mesh as debris, and drops its static body so
    // the car drives through (the cell rebuild respawns it). Shared by the impact + debugger triggers.
    const streamingRoot = game.getStreamingRoot();
    const breakProp = (entry: ReturnType<typeof nearestBreakable>, impact?: Vec3): void => {
      if (entry && breakBreakable(entry, streamingRoot, { impact })) {
        collisionStreaming.removeBreakable(entry.key);
      }
    };
    // Vehicle impact uses the REAL collision (like SA's CObject::ObjectDamage): the chassis collider
    // follows the COL contour and Rapier emits contact-force events for it, so we break the prop a
    // car actually touches — at the real contact point, with the real impact force. Each event whose
    // static body is a registered breakable prop breaks it when the force clears the threshold.
    // object.dat tunes the per-prop threshold (higher damage multiplier → breaks easier) and marks
    // huge-mass props indestructible. (Contact-force events fire only for chassis colliders, so the
    // on-foot player can't smash props — matching vanilla.)
    const BREAK_FORCE = 3000; // base contact force (N) to smash a prop — calibrate via `showLogs:'debug'`
    // Truly indestructible cutscene/fixed props are mass 99999; breakable fences sit at 50000 (uproot
    // tuning, not "indestructible"), so the cutoff must clear 50000.
    const INDESTRUCTIBLE_MASS = 90000;
    const logger = game.getLogger();
    game.addSystem({
      name: 'breakables',
      update(): void {
        updateDebris(performance.now() / 1000);
        for (const impact of character.physics.takeBreakableImpacts()) {
          const keyA = collisionStreaming.breakableKeyOf(impact.bodyA);
          const key = keyA ?? collisionStreaming.breakableKeyOf(impact.bodyB);
          if (key === undefined) {
            continue; // contact didn't involve a breakable prop
          }
          const entry = getBreakableByKey(key);
          if (!entry) {
            continue;
          }
          logger.debug('breakable', `hit ${entry.modelName} force=${impact.force.toFixed(0)}`, impact);
          const info = adapter.breakableInfo(entry.modelName);
          if (info && info.mass >= INDESTRUCTIBLE_MASS) {
            continue; // tuned indestructible (cutscene/fixed prop)
          }
          if (impact.force < BREAK_FORCE / Math.min(3, Math.max(0.5, info?.colDamageMultiplier ?? 1))) {
            continue;
          }
          // Fling the shards along the hitter's (the car's) velocity — the non-breakable body.
          const hitter = keyA ? impact.bodyB : impact.bodyA;
          if (hitter !== null && character.physics.isVehicleExternallyDriven(hitter)) continue;
          breakProp(entry, hitter === null ? undefined : character.physics.getLinvel(hitter));
        }
      },
    });

    // Spawn one car: load it, place it, make it a dynamic body, and register it with the vehicle
    // systems. With `anchor`, the position is computed just in front of it (clear of its body, sized
    // from the car's COL bounds). Returns how to despawn it (used by the LOD system / debug menu) —
    // plus the EnterableVehicle itself (the mp physics twin needs its body/seat/handling handles).
    // Rail carriages (569/570/590) follow their locomotive: local twin rail state while we drive it, else its shown pose.
    const trainChain = new TrainChainSystem({
      entityOf: (id) => mpWorld.vehicleEntityOf(id),
      localLeader: () => {
        const twin = mpTwin;
        const rail = twin !== null && !twin.passenger ? localRail.get(twin.enterable.body) : undefined;

        return twin !== null && rail ? { clockwise: rail.clockwise, state: rail.body.state, track: rail.track, vehicleId: twin.vehicleId } : null;
      },
      now: () => performance.now(),
      partOf: (modelId) => trainPartSizes.get(modelId) ?? null,
      poseOf: (id) => mpWorld.vehiclePoseOf(id),
      tracks: () => trainTracksLoaded,
      vehicles: function* () {
        for (const [id, remote] of mp.vehiclesOf()) yield { id, modelId: remote.ModelID };
      },
    });
    game.addSystem(trainChain);
    const liveVehicles = new Map<number, EnterableVehicle>();
    character.setBeforePhysics((step) => {
      const twin = mpTwin;
      if (!twin || twin.passenger || twin.unowned || !mpTwinMatchesStream(twin) || !mpWorld.isVehicleClaimed(twin.vehicleId)
        || enterVehicle.getActive() !== twin.enterable || !enterVehicle.isSeated() || game.getConfig().gameState !== 'play') return;
      const rail = localRail.get(twin.enterable.body);
      if (!rail || derailedRail.has(twin.enterable.body)) return; // derailed: rail control ended [JUDGEMENT: kinematic body holds the last pose]
      const control = enterVehicle.driverInput();
      // [JUDGEMENT] The shared axis cannot distinguish simultaneously pressed W/S.
      const stopping = enterVehicle.seatedRole() === null;
      const next = stepTrainRailBody(rail.track, rail.body, { length: rail.length, height: rail.height,
        clockwise: rail.clockwise, propulsion: twin.enterable.canPropel?.() !== false, accelerate: Math.max(0, control.throttle) * 256,
        brake: stopping ? 256 : Math.max(0, -control.throttle) * 256, carriagesPulled: trainChain.carriageCountOf(twin.vehicleId), seconds: step });
      if (!next) return;
      const previous = rail.body;
      rail.body = next;
      const forward = new Vector3(...next.forward);
      const right = new Vector3().crossVectors(forward, new Vector3(0, 0, 1)).normalize();
      const up = new Vector3().crossVectors(right, forward);
      const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, forward, up));
      character.physics.setObjectColliderPose(twin.enterable.body, next.position, [q.x, q.y, q.z, q.w], false);
      // Native derail rule (train-derail.ts): player-controlled, |speed| > 1.0, turn dot < 0.996, no carriage in a tunnel.
      // The tunnel probe (CTrain::IsInTunnel = vertical line up 100 m) is a Rapier ray [JUDGEMENT]; run it only when the rest holds.
      const context = { playerControlled: true, anyCarriageInTunnel: false };
      if (trainDerailsAfterStep(rail.track, previous, next, context)
        && character.physics.raycast(next.position, [0, 0, 1], 100, twin.enterable.body) === null) {
        const nodeIndex = trainNodeIndexAt(rail.track, previous.state.distance);
        derailedRail.add(twin.enterable.body);
        derailedTrainVehicles.add(twin.vehicleId);
        trainDerailTrace.push({ vehicleId: twin.vehicleId, body: twin.enterable.body, speed: next.state.speed, nodeIndex,
          turnDot: trainTurnDot(rail.track, nodeIndex), anyCarriageInTunnel: false, distance: next.state.distance });
      }
    });
    const spawnVehicle = async (
      placement: VehiclePlacement,
      anchor?: { facing: number; from: Vec3 },
      trainMode?: TrainTwinMode,
    ): Promise<SpawnedVehicle & { enterable: EnterableVehicle }> => {
      const { heading, model } = placement;
      const {
        animationGroup,
        colliders,
        collisionBounds,
        doors,
        halfExtents,
        handling,
        kind = 'car',
        lod,
        object,
        parts,
        reflectiveMaterials,
        rig,
        seats,
        wheels,
      } = await adapter.loadVehicle(model, placement.colour);
      if (kind === 'unsupported' || (kind === 'train' && trainMode === undefined) || (kind === 'heli' && isRcHeli(model))) {
        disposeVehicle(object);
        throw new Error(`Driving simulation is not implemented for ${model}`);
      }
      const riderPose = vehicleRiderPose(kind, animationGroup);
      if (riderPose.bank) {
        try {
          await demandAnimationBank(riderPose.bank);
        } catch (error) {
          disposeVehicle(object);
          throw error;
        }
      }
      object.userData.importedVehicle = {
        authoredCollision: colliders !== null,
        handling,
        kind,
        model,
        wheels: wheels.length,
      };
      const gap = halfExtents[1] + 2; // car half-length (COL bounds) + clearance, so it clears the player
      let position: Vec3 = anchor
        ? [
            anchor.from[0] - Math.sin(anchor.facing) * gap,
            anchor.from[1] + Math.cos(anchor.facing) * gap,
            anchor.from[2] + 0.5,
          ]
        : placement.position;
      let railSeed: null | { track: TrainTrack; body: TrainRailBody; length: number; height: number; clockwise: boolean } = null;
      let railRotation: null | Quaternion = null;
      if (kind === 'train' && trainMode?.kind === 'passenger') {
        // [JUDGEMENT] A passenger copy follows received transforms rather than owning rail physics.
        if (!colliders) { disposeVehicle(object); throw new Error('No locomotive collision'); }
        railRotation = new Quaternion(...trainMode.rotation);
      } else if (kind === 'train' && trainMode?.kind === 'driver') {
        const railDirection = trainMode.clockwise;
        trainTracksPromise ??= loadTrainTracks(fs).catch((error: unknown) => { trainTracksPromise = null; throw error; });
        const tracks = await trainTracksPromise;
        const projection = collisionBounds && handling.suspensionLowerLimit !== undefined
          ? initialTrainTrackPose(tracks, position, railDirection!, collisionBounds, handling.suspensionLowerLimit) : null;
        if (!projection || !collisionBounds || handling.suspensionLowerLimit === undefined || !colliders) {
          disposeVehicle(object);
          throw new Error('No verified locomotive rail placement or collision');
        }
        const length = collisionBounds.max[1] - collisionBounds.min[1];
        const height = handling.suspensionLowerLimit - collisionBounds.min[2];
        // [JUDGEMENT] Takeover speed seed (train-capture.ts): fresh wire TrainSpeed, else projected move velocity, else rest.
        const seed = seedTrainSpeed({ track: tracks[projection.trackIndex], segmentIndex: projection.segmentIndex, capture: trainMode.capture });
        trainSeedTrace.push({ model, segmentIndex: projection.segmentIndex, speed: seed.speed, source: seed.source, capture: trainMode.capture ?? null });
        if (trainSeedTrace.length > 32) trainSeedTrace.shift();
        const body = trainRailBodyPose(tracks[projection.trackIndex], { speed: seed.speed, distance: projection.railDistance }, length, height, railDirection!);
        if (!body) { disposeVehicle(object); throw new Error('Invalid locomotive rail pose'); }
        railSeed = { track: tracks[projection.trackIndex], body, length, height, clockwise: railDirection! };
        position = body.position;
        const forward = new Vector3(...body.forward);
        const right = new Vector3().crossVectors(forward, new Vector3(0, 0, 1)).normalize();
        railRotation = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, forward, new Vector3().crossVectors(right, forward)));
      }
      object.position.set(position[0], position[1], position[2]);
      object.rotation.z = heading;
      if (railRotation) object.quaternion.copy(railRotation);
      // Driver seat = the front-seat dummy mirrored to the −X (driver) side.
      const seat = seats.frontseat;
      const seatLocal: [number, number, number] = seat
        ? [-Math.abs(seat.elements[12]), seat.elements[13], seat.elements[14]]
        : [-0.4, 0, 0];
      if (kind === 'plane') rig.dropWheels(handling.suspensionLowerLimit ?? -0.2); // park on the native suspension line (plane-gear-rest design §3)
      const createPhysics = () =>
        kind === 'train'
          ? (() => { const body = character.physics.createKinematicVehicleCollider(colliders?.shape ?? null, position, [railRotation!.x, railRotation!.y, railRotation!.z, railRotation!.w]); if (body === null) throw new Error('Cannot create locomotive collider'); character.physics.setBodyEnabled(body, true); return { body, controller: null }; })()
          : kind === 'heli'
          ? character.physics.createDynamicHeli(
              position,
              heading,
              colliders?.shape ?? null,
              handling.mass,
              wheels,
              halfExtents,
              handling,
            )
          : kind === 'plane'
            ? character.physics.createDynamicPlane(
                position,
                heading,
                colliders?.shape ?? null,
                handling.mass,
                wheels,
                halfExtents,
                handling,
                mpVehicleModelIds.get(model.toLowerCase()) ?? 0,
              )
            : kind === 'boat'
              ? character.physics.createDynamicBoat(
                  position,
                  heading,
                  colliders?.shape ?? null,
                  handling,
                  halfExtents,
                  (x, y) => adapter.waterHeightAt(x, y),
                  (x, y) => adapter.waterSurfaceAt(x, y),
                )
              : kind === 'bike' || kind === 'bicycle'
                ? character.physics.createDynamicBike(
                    position,
                    heading,
                    colliders?.shape ?? null,
                    handling.mass,
                    wheels,
                    halfExtents,
                    handling,
                  )
                : character.physics.createDynamicVehicle(
                    position,
                    heading,
                    colliders?.shape ?? null,
                    handling.mass,
                    wheels,
                    halfExtents,
                  );
      let created: ReturnType<typeof createPhysics>;
      try {
        await collisionStreaming.prepareAt(position);
        created = createPhysics();
      } catch (error) {
        disposeVehicle(object);
        throw error;
      }
      const { body, controller } = created;
      game.getStreamingRoot().add(object);
      reflection.register(reflectiveMaterials);
      // The physics system keeps these live from the body; seed with the placement.
      const live: [number, number, number] = [position[0], position[1], position[2]];
      const vehicle: EnterableVehicle = {
        body,
        canDrive: (): boolean => mpTwin?.enterable !== vehicle || mpTwinHealth > 0,
        canEnter: (): boolean =>
          vehicleManualEntryAllowed(
            mpTwin?.enterable === vehicle ? mp.vehiclesOf().get(mpTwin.vehicleId)?.Params : null,
          ),
        canPropel: (): boolean =>
          vehiclePropulsionEnabled(
            mpTwin?.enterable === vehicle ? mp.vehiclesOf().get(mpTwin.vehicleId)?.Params : null,
          ),
        controller,
        controlsEnabled: vehicleControlsEnabled,
        doors,
        enterClip: riderPose.enter,
        exitClip: riderPose.exit,
        halfExtents,
        handling,
        heading,
        kind,
        model,
        object,
        passengerClip: riderPose.passenger,
        position: live,
        rearSeatLocal: seats.backseat
          ? [-Math.abs(seats.backseat.elements[12]), seats.backseat.elements[13], seats.backseat.elements[14]]
          : undefined,
        ridingClip: riderPose.ride,
        rig,
        seatLocal,
        wheels,
      };
      if (railSeed) localRail.set(body, railSeed);
      liveVehicles.set(body, vehicle);
      vehiclePhysics.add(vehicle);
      enterVehicle.add(vehicle);
      vehicleDamage.add({ body, object, parts });
      const aircraftVisual = kind === 'heli' || kind === 'plane' ? AircraftVisual.create(object, model) : null;
      if (aircraftVisual !== null) localAircraft.add(body, aircraftVisual);

      return {
        despawn: (): void => {
          localAircraft.remove(body);
          localRail.delete(body);
          derailedRail.delete(body);
          liveVehicles.delete(body);
          vehiclePhysics.remove(vehicle);
          enterVehicle.remove(vehicle);
          vehicleDamage.remove(body);
          if (controller !== null) character.physics.removeVehicle(controller);
          character.physics.removeBodies([body]);
          reflection.unregister(reflectiveMaterials);
          game.getStreamingRoot().remove(object);
          disposeVehicle(object);
        },
        enterable: vehicle,
        lod,
        object,
        position: live,
      };
    };

    const vehicleLod = new VehicleLodSystem(character.viewOf, game.getConfig(), spawnVehicle);
    game.addSystem(vehicleLod);
    for (const placement of config.vehiclesSpawn ?? []) {
      vehicleLod.add(placement, await spawnVehicle(placement));
    }

    // Local driving (M3.1) + forced seating (M3.2): while online, Enter targets SERVER vehicles
    // only — client-config parked cars have no server identity to sync, so the enter filter
    // rejects them (the twin itself stays enterable for re-entry). Entering spawns a physics
    // twin at the rendered remote pose (same machinery as the parked cars above), force-seats
    // the player, and CLAIMS the remote entity (it hides and ignores driver sync while packet
    // 200 owns the pose). The same twin path serves RPC 70 PutPlayerInVehicle (derby seats you
    // on spawn AND respawn) — seat ≠ 0 marks a passenger with received-pose authority and211.
    // Exiting hands the car back: the entity re-seeds at the twin's final pose, the twin
    // despawns, and the session's foot sync resumes.
    const MP_ENTER_RANGE = 5; // planar metres to the car centre (enter-vehicle's own range is door-walk based)
    // Single-flight guard: the enter key and an RPC 70 can race — the loser despawns its twin.
    let mpTwinLoading = false;
    const mpTwinModelLoads = createVehicleModelLoads((model, error) => {
      logger.warn('vehicle', `[mp] model ${model} unavailable; seating skipped until reconnect`, error);
    });
    const mpTwinModelOf = (vehicleId: number): null | string => {
      const remote = mp.vehiclesOf().get(vehicleId);

      return remote === undefined
        ? null
        : resolveVehicleModel(mpVehicleModels, remote.ModelID, config.vehicles[0] ?? 'admiral');
    };
    let mpTwinSessionOnline = false;
    const mpSyncTwinConnection = (): void => {
      const online = mp.status().connection === 'online';
      if (online !== mpTwinSessionOnline) {
        mpTwinModelLoads.reset();
        mpTwinSessionOnline = online;
      }
    };
    const mpDiscardFailedTwin = (
      vehicleId: number,
      spawned: SpawnedVehicle & { enterable: EnterableVehicle },
      pose: { position: Vector3; rotation: Quaternion },
    ): void => {
      if (mpTwin?.enterable === spawned.enterable) mpTwin = null;
      try {
        if (enterVehicle.getActive() === spawned.enterable) enterVehicle.eject();
        mpWorld.releaseVehicle(vehicleId, pose);
        spawned.despawn();
      } catch {
        // The original setup failure was already reported once for this model.
      }
    };
    const mpSpawnTwin = async (vehicleId: number, passenger = false, forced = false): Promise<boolean> => {
      mpSyncTwinConnection();
      if (!forced && destinationPlacement?.isPending()) return false;
      const placementGeneration = destinationPlacement?.snapshot().generation;
      const removalEpoch = mpVehicleRemovalEpoch;
      if (mpTwinLoading || mpTwin !== null || enterVehicle.isBusy()) {
        return false;
      }
      const pool = mp.vehiclesOf();
      const remote = pool.get(vehicleId);
      const sourceEntity = mpWorld.vehicleEntityOf(vehicleId);
      const requestedSeating = forced ? mp.localSeatingOf() : null;
      const seat = passenger ? (requestedSeating?.seat ?? 1) : 0;
      const pose = mpWorld.vehiclePoseOf(vehicleId);
      if (
        remote === undefined ||
        pose === null ||
        remote.Interior !== adapter.interiorOf() ||
        (!forced && !vehicleManualEntryAllowed(remote.Params)) ||
        (!forced && !trainBoardingAllowed({ derailed: derailedTrainVehicles.has(vehicleId) }))
      ) {
        return false; // not streamed in this area (yet) — the mp-seating poll below retries
      }
      const modelName = mpTwinModelOf(vehicleId);
      if (modelName === null || mpTwinModelLoads.failed(modelName)) return false;
      const acceptsLoadedTwin = (): boolean =>
        mp.status().connection === 'online' &&
        mpTwin === null &&
        !enterVehicle.isBusy() &&
        mpVehicleRemovalEpoch === removalEpoch &&
        mp.vehiclesOf().get(vehicleId)?.ModelID === remote.ModelID &&
        mp.vehiclesOf().get(vehicleId)?.StreamGeneration === remote.StreamGeneration &&
        mpWorld.vehicleEntityOf(vehicleId) === sourceEntity &&
        mpWorld.vehicleEntityOf(vehicleId)?.interiorOf() === adapter.interiorOf() &&
        (forced
          ? mp.localSeatingOf() === requestedSeating && !mpSeatingLocked
          : vehicleControlsEnabled() &&
            vehicleManualEntryAllowed(mp.vehiclesOf().get(vehicleId)?.Params) &&
            !destinationPlacement.isPending() &&
            destinationPlacement.snapshot().generation === placementGeneration);
      mpTwinLoading = true;
      let spawned: null | (SpawnedVehicle & { enterable: EnterableVehicle }) = null;
      try {
        const { position, rotation } = pose;
        // The entity's colour is current even while the worker's pool snapshot still lags an RPC 96.
        const paint = mpWorld.vehicleEntityOf(vehicleId)?.colourOf();
        const trainCapture = mpWorld.vehicleEntityOf(vehicleId)?.trainCapture(performance.now()) ?? null;
        spawned = await mpTwinModelLoads.load(modelName, () =>
          spawnVehicle({
            colour: paint ? `${paint.colour1},${paint.colour2}` : `${remote.Colour1},${remote.Colour2}`,
            heading: headingFromQuat([rotation.x, rotation.y, rotation.z, rotation.w]),
            model: modelName,
            position: [position.x, position.y, position.z],
          }, undefined, trainTwinMode(remote.ModelID, passenger, remote.Angle, [rotation.x, rotation.y, rotation.z, rotation.w], trainCapture)),
        );
        if (spawned === null) return false;
        // The world moved while the model loaded (disconnect, another enter, stream-out,
        // or a debug teleport's seat lockout — forced seatings only, never a manual
        // E-press): discard.
        if (!acceptsLoadedTwin()) {
          spawned.despawn();

          return false;
        }
        pendingDamage.clear();
        mpTwin = {
          despawn: spawned.despawn,
          enterable: spawned.enterable,
          modelId: remote.ModelID,
          object: spawned.object,
          passenger,
          seat,
          streamGeneration: remote.StreamGeneration,
          unowned: false,
          vehicleId,
        };
        mpTwinHealth = sourceEntity!.healthOf();
        // A colour event that landed while the model loaded found no twin to repaint.
        const wanted = mpWorld.vehicleEntityOf(vehicleId)?.colourOf();
        const spawnPaint = paint ?? { colour1: remote.Colour1, colour2: remote.Colour2 };
        if (wanted && (wanted.colour1 !== spawnPaint.colour1 || wanted.colour2 !== spawnPaint.colour2)) {
          mpTwinRepainter.request({ colour1: wanted.colour1, colour2: wanted.colour2, twin: mpTwin });
        }
        applyTwinTuning(mpTwin);
        // The hidden remote entity carries the latest RPC 164/106 status, including
        // updates received while the model was loading. Seed the physical twin too.
        const initialDamage = sourceEntity!.damageStatusOf();
        if (initialDamage !== null) {
          const decoded = decodeVehicleDamageStatus(initialDamage);
          applyVehicleDamageStatusVisual(spawned.object, withoutPlaneTyreDamage(decoded, modelName));
          for (const action of localDamageActionsOf(decoded)) {
            vehicleDamage.applyWireAction(spawned.enterable.body, action.partName, action.kind, action.state);
          }
        }
        mpWorld.claimVehicle(vehicleId, passenger ? 'passenger' : 'driver');
        if (passenger) character.physics.setVehicleExternallyDriven(spawned.enterable.body, true);
        const currentPose = mpWorld.vehiclePoseOf(vehicleId) ?? pose;
        if (!localRail.has(spawned.enterable.body)) character.physics.holdBody(
          spawned.enterable.body,
          [currentPose.position.x, currentPose.position.y, currentPose.position.z],
          [currentPose.rotation.x, currentPose.rotation.y, currentPose.rotation.z, currentPose.rotation.w],
        );
        // RPC 26 OnPlayerEnterVehicle (M5-10): announce the seat we take (the sync switch still
        // tells the seat change itself; the script's OnPlayerEnterVehicle fires from this).
        mp.sendEnterVehicle(vehicleId, passenger);
        enterVehicle.forceSeat(spawned.enterable, passenger, seat);

        return true;
      } catch (error) {
        mpTwinModelLoads.reportFailure(modelName, error);
        if (spawned !== null) mpDiscardFailedTwin(vehicleId, spawned, pose);

        return false;
      } finally {
        if (mpVehicleRemovalEpoch === removalEpoch) mpTwinLoading = false;
      }
    };
    const mpEnterServerVehicle = async (): Promise<void> => {
      if (!vehicleControlsEnabled()) return;
      const pool = mp.vehiclesOf();
      const [px, py] = character.viewOf();
      let best: null | { id: number } = null;
      let bestDistance = MP_ENTER_RANGE * MP_ENTER_RANGE;
      for (const [vehicleId, remote] of pool) {
        if (
          !vehicleManualEntryAllowed(remote.Params) ||
          mpWorld.vehicleEntityOf(vehicleId)?.interiorOf() !== adapter.interiorOf()
        )
          continue;
        const pose = mpWorld.vehiclePoseOf(vehicleId);
        if (pose === null) {
          continue;
        }
        const dx = pose.position.x - px;
        const dy = pose.position.y - py;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
          best = { id: vehicleId };
          bestDistance = distance;
        }
      }
      if (best === null) {
        return;
      }
      await mpSpawnTwin(best.id);
    };
    const mpReleaseTwin = (): void => {
      const twin = mpTwin;
      if (twin === null) {
        return;
      }
      const { position, quaternion } = character.physics.readBody(twin.enterable.body);
      const [vx, vy] = character.physics.getLinvel(twin.enterable.body);
      // The M5-9 takeover handoff: an exiting car that still ROLLS stays as a
      // local simulation (the vanilla model — the ex-driver is the nearest
      // player, so their client owns the driverless car's packet 209 stream
      // until it stops). The claim + twin survive; only the DRIVER sync ends
      // (mpTwin.unowned stops packet 200 in the localVehicle closure), and the
      // mp-driving system feeds the unoccupied state + finishes the handoff.
      if (!twin.passenger && twin.enterable.kind !== 'train' && Math.hypot(vx, vy) > 0.5) {
        twin.unowned = true;
        mpTwinStoppedMs = 0;

        return;
      }
      mpFinishRelease(twin, position, quaternion);
    };
    /** The FINAL release: stop the unoccupied stream, re-seed the entity, despawn the twin. */
    const mpFinishRelease = (
      twin: NonNullable<typeof mpTwin>,
      position: [number, number, number] | Float32Array,
      quaternion: [number, number, number, number] | Float32Array,
      resume = true,
    ): void => {
      if (enterVehicle.getActive() === twin.enterable) {
        if (!resume && !destinationPlacement.isPending()) enterVehicle.ejectAtCurrentPosition();
        else enterVehicle.eject();
      }
      mpTwin = null;
      mp.setUnoccupiedVehicleState(null);
      mp.setTrailerState(null);
      if (mpTrailerLink?.cabId === twin.vehicleId) {
        mpTrailerLink.offsetPosition = null;
        mpTrailerLink.offsetRotation = null;
      }
      // Re-seed the remote entity where driving stopped; the next server snapshot takes over.
      if (resume && !twin.passenger && mpTwinMatchesStream(twin)) {
        mpWorld.vehicleEntityOf(twin.vehicleId)?.setHealth(mpTwinHealth);
      }
      mpWorld.releaseVehicle(
        twin.vehicleId,
        resume
          ? {
              position: { x: position[0], y: position[1], z: position[2] },
              rotation: { w: quaternion[3], x: quaternion[0], y: quaternion[1], z: quaternion[2] },
            }
          : undefined,
      );
      twin.despawn();
    };
    enterVehicle.setEnterFilter((vehicle) => {
      if (!vehicleControlsEnabled()) return false;

      return mp.status().connection !== 'online' ? null : vehicle === mpTwin?.enterable;
    });
    let mpEnterHeld = false;
    /** How long the unowned twin has been (near-)stopped — ends the handoff after a grace. */
    let mpTwinStoppedMs = 0;
    // A foreign driver taking our handoff car: the server starts relaying THEIR
    // 200 for the vehicle — end the unowned stream immediately (we're no longer
    // the nearest simulator by definition; the driver's sync owns the pose).
    mp.onRemoteUpdate((update) => {
      // A passenger observes the driver's health but never owns packet200 or136.
      if (
        update.type === 'vehicle' &&
        mpTwin?.passenger &&
        update.data.VehicleID === mpTwin.vehicleId &&
        Number.isFinite(update.data.Health)
      ) {
        mpTwinHealth = update.data.Health;
      }
      if (update.type === 'vehicle' && mpTwin?.unowned && update.data.VehicleID === mpTwin.vehicleId) {
        const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
        mpFinishRelease(mpTwin, position, quaternion);
      }
    });
    /** Whether a passenger state is currently streamed (a null push ends it once on exit). */
    let mpPassengerStreaming = false;
    /** The last no-twin seat pose — the body lands there when the seating ends. */
    let mpRemoteSeatPose: null | { x: number; y: number; z: number } = null;
    const remotePassengerPose = { position: new Vector3(), quaternion: new Quaternion() };
    /**
     * Debug-teleport seat lockout (2026-10-17 finding 6, part 2): a FORCED seating
     * (RPC 70) whose vehicle still has a streamed pose re-seats the player within a
     * frame of any relocation (mp-seating spawns a twin at the car and force-seats) —
     * a debug teleport must dismiss forced seatings until the next spawn. Manual
     * E-enters are unaffected (they never read the seating).
     */
    let mpSeatingLocked = false;
    game.addSystem({
      name: 'mp-driving',
      update(delta: number): void {
        const online = mp.status().connection === 'online';
        const pressed = character.input.isActive('enterExit');
        const edge = pressed && !mpEnterHeld;
        mpEnterHeld = pressed;
        // Scripted facing (RPC 19): sustain the ped's turn each frame (the controller
        // recomputes the ECS rotation from movement otherwise) and drop it on the first
        // movement input — vanilla keeps the anim until the player walks.
        if (mpFacingAngle !== null) {
          const move = character.input.move();
          if (Math.abs(move.x) > 0.25 || Math.abs(move.y) > 0.25) {
            mpFacingAngle = null;
          } else {
            const q = quatFromZAngle(mpFacingAngle);
            const eid = character.playerEid;
            Transform.qx[eid] = q.x;
            Transform.qy[eid] = q.y;
            Transform.qz[eid] = q.z;
            Transform.qw[eid] = q.w;
            // PhysicsSystem rewrites Transform.q from the (never-rotating) kinematic body
            // BEFORE this system runs, and RenderSync reads it before us too — writing the
            // ECS alone never reaches the render. The render object is the LAST writer
            // before the frame's draw, so it must carry the override as well.
            player.quaternion.set(q.x, q.y, q.z, q.w);
          }
        }
        // Passenger sync (packet 211, M5-10): while the server seats us in a passenger seat the
        // session must stream 211 instead of foot sync (a 207 flips the server to OnFoot and
        // un-seats us). Two paths feed the seat's world position:
        //  - the physics TWIN (own E-press enter, or the RPC 70 twin spawned because the car
        //    was streamed in range), and
        //  - the REMOTE vehicle pose when the server seating has NO twin — the car wasn't
        //    streamed when RPC 70 arrived (/dbseat at distance) and the mp-seating retry
        //    hasn't spawned one yet. The pose appears once the RPC 164 + render land (the
        //    attach-resolver seam already reads it); until then this frame holds (no push, no
        //    207 leak either — the mode only arms on a real pose). The local character rides
        //    the same pose so the camera and ped sit in the car.
        const seatingNow = online && !mpSeatingLocked ? mp.localSeatingOf() : null;
        const twinPassenger =
          mpTwin !== null &&
          mpTwin.passenger &&
          !mpTwin.unowned &&
          mpWorld.isVehicleClaimed(mpTwin.vehicleId) &&
          mpTwinMatchesStream(mpTwin) &&
          mpWorld.vehicleEntityOf(mpTwin.vehicleId)?.interiorOf() === adapter.interiorOf() &&
          enterVehicle.isBusy() &&
          enterVehicle.getActive() === mpTwin.enterable;
        const remotePassenger =
          mpTwin === null && seatingNow !== null && seatingNow !== mpSeatingHandled && seatingNow.seat !== 0;
        if (online && (twinPassenger || remotePassenger)) {
          let seatPosition: null | { x: number; y: number; z: number } = null;
          let seatVehicleId: number;
          let seatNumber: number;
          if (twinPassenger) {
            mpRemoteSeatPose = null;
            const position = character.viewOf();
            seatPosition = { x: position[0], y: position[1], z: position[2] };
            seatVehicleId = mpTwin!.vehicleId;
            seatNumber = mpTwin!.seat;
          } else {
            seatVehicleId = seatingNow!.vehicleId;
            seatNumber = seatingNow!.seat;
            const vehicle = mpWorld.vehicleEntityOf(seatVehicleId);
            if (vehicle !== null && vehicle.interiorOf() === adapter.interiorOf()) {
              vehicle.seatPose(remotePassengerPose, seatNumber);
              const pose = remotePassengerPose;
              seatPosition = { x: pose.position.x, y: pose.position.y, z: pose.position.z };
              // Kinematic render placement only (moveBody false — the body must not
              // enter the car's physics); the twin takes over seamlessly later.
              character.placePlayer([seatPosition.x, seatPosition.y, seatPosition.z], false);
            }
          }
          if (seatPosition !== null) {
            if (remotePassenger && !twinPassenger) {
              mpRemoteSeatPose = seatPosition;
            }
            const state: LocalPassengerState = {
              ...readPassengerCombatWire(twinPassenger),
              armour: mpHealth.armour(),
              health: mpEffectiveHealth(),
              position: seatPosition,
              seat: seatNumber,
              streamGeneration: mp.vehiclesOf().get(seatVehicleId)?.StreamGeneration,
              vehicleId: seatVehicleId,
              weapon: sampWeaponId(weaponSystem.hudState().name ?? '') ?? 0,
            };
            mp.setPassengerState(state);
            mpPassengerStreaming = true;
          }
        } else if (mpPassengerStreaming) {
          mpPassengerStreaming = false;
          mp.setPassengerState(null);
          // A no-twin seating ended (RPC 71 / world flip): land the physics body
          // where the car was, so the exit doesn't snap the render back to the
          // pre-seating street.
          if (mpRemoteSeatPose !== null) {
            character.placePlayer([mpRemoteSeatPose.x, mpRemoteSeatPose.y, mpRemoteSeatPose.z], true);
            mpRemoteSeatPose = null;
          }
        }
        if (edge && online && mpTwin === null && !enterVehicle.isBusy()) {
          void mpEnterServerVehicle();
        }
        if (online && mpTwin !== null && !mpTwin.unowned && enterVehicle.acceptedExitInput()) {
          // RPC 154 OnPlayerExitVehicle (M5-10): the exit key starts the climb-out — announce it
          // like vanilla (the server fires OnPlayerExitVehicle and relays ExitVehicle).
          mp.sendExitVehicle(mpTwin.vehicleId);
        }
        let twinMaySync = false;
        if (mpTwin !== null) {
          const lifecycle = vehicleTwinLifecycle({
            claimed: mpWorld.isVehicleClaimed(mpTwin.vehicleId),
            inCurrentInterior: mpWorld.vehicleEntityOf(mpTwin.vehicleId)?.interiorOf() === adapter.interiorOf(),
            modelId: mpTwin.modelId,
            online,
            streamedGeneration: mp.vehiclesOf().get(mpTwin.vehicleId)?.StreamGeneration,
            streamedModelId: mp.vehiclesOf().get(mpTwin.vehicleId)?.ModelID,
            streamGeneration: mpTwin.streamGeneration,
          });
          twinMaySync = lifecycle === 'keep';
          if (lifecycle !== 'keep') {
            // Stop packet209 before a server can reuse this id. A replacement keeps its own pose.
            mp.setUnoccupiedVehicleState(null);
            const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
            mpFinishRelease(mpTwin, position, quaternion, false);
          }
        }
        if (mpTwin !== null && !mpTwin.unowned && !enterVehicle.isBusy()) {
          mpReleaseTwin(); // climb-out finished: roll into the takeover handoff (or release)
        }
        if (mpTwin?.unowned && twinMaySync) {
          // The unoccupied stream (packet 209): our still-rolling ex-car, fed
          // from the twin's live physics until it stops (then the final
          // release re-seeds the entity for server snapshots).
          const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
          const [vx, vy, vz] = character.physics.getLinvel(mpTwin.enterable.body);
          mp.setUnoccupiedVehicleState({
            position: { x: position[0], y: position[1], z: position[2] },
            rotation: { w: quaternion[3], x: quaternion[0], y: quaternion[1], z: quaternion[2] },
            streamGeneration: mpTwin.streamGeneration,
            vehicleId: mpTwin.vehicleId,
            velocity: nativeVelocity([vx, vy, vz]),
          });
          mpTwinStoppedMs = Math.hypot(vx, vy) < 0.4 ? mpTwinStoppedMs + delta * 1000 : 0;
          if (mpTwinStoppedMs > 1500) {
            mpFinishRelease(mpTwin, position, quaternion);
          }
        }
        // Driver-initiated hitching (docs/trailers-planes-2026-10-30 §4): while WE drive a tow-bar
        // cab with no link yet, scan the streamed trailers around it (CTrailer::ScanForTowLink
        // port). A hit seeds the rigid link, which the ordinary trailer machinery below streams.
        if (
          mpTwin !== null &&
          !mpTwin.passenger &&
          !mpTwin.unowned &&
          twinMaySync &&
          mpTrailerLink === null &&
          hasTowBar(mpTwin.modelId)
        ) {
          const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
          const candidates: HitchCandidate[] = [];
          for (const [id, row] of mp.vehiclesOf()) {
            if (id === mpTwin.vehicleId || !isHitchTrailerModel(row.ModelID)) continue;
            const pose = mpWorld.vehiclePoseOf(id);
            if (pose !== null) {
              candidates.push({
                id,
                model: row.ModelID,
                position: pose.position,
                rotation: new Quaternion(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w),
              });
            }
          }
          const hit = hitchTracker.scan(
            {
              model: mpTwin.modelId,
              position: new Vector3(position[0], position[1], position[2]),
              rotation: new Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]),
            },
            candidates,
          );
          if (hit !== null) {
            hitchTracker.attach(mpTwin.vehicleId, hit.trailerId);
            mpTrailerLink = {
              cabId: mpTwin.vehicleId,
              offsetPosition: hit.offsetPosition,
              offsetRotation: hit.offsetRotation,
              trailerId: hit.trailerId,
            };
          }
        }
        // The linked trailer while we drive the cab (packet 210 rides with the
        // 200): rigid follow from the offset captured at link time.
        if (
          mpTwin !== null &&
          !mpTwin.passenger &&
          !mpTwin.unowned &&
          twinMaySync &&
          mpTrailerLink !== null &&
          mpTrailerLink.cabId === mpTwin.vehicleId
        ) {
          const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
          const [vx, vy, vz] = character.physics.getLinvel(mpTwin.enterable.body);
          const cabPosition = new Vector3(position[0], position[1], position[2]);
          const cabRotation = new Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
          if (mpTrailerLink.offsetPosition === null || mpTrailerLink.offsetRotation === null) {
            // First driving frame with the link: freeze the current relative
            // transform (GTA Z-up) — SA-MP trailers are rigid.
            const trailerPose = mpWorld.vehiclePoseOf(mpTrailerLink.trailerId);
            if (trailerPose !== null) {
              const offsetRotation = cabRotation
                .clone()
                .invert()
                .multiply(
                  new Quaternion(
                    trailerPose.rotation.x,
                    trailerPose.rotation.y,
                    trailerPose.rotation.z,
                    trailerPose.rotation.w,
                  ),
                );
              const offsetPosition = trailerPose.position
                .clone()
                .sub(cabPosition)
                .applyQuaternion(cabRotation.clone().invert());
              mpTrailerLink.offsetPosition = [offsetPosition.x, offsetPosition.y, offsetPosition.z];
              mpTrailerLink.offsetRotation = offsetRotation;
            }
          }
          if (mpTrailerLink.offsetPosition !== null && mpTrailerLink.offsetRotation !== null) {
            const trailerPosition = cabPosition
              .clone()
              .add(new Vector3(...mpTrailerLink.offsetPosition).applyQuaternion(cabRotation));
            const trailerRotation = cabRotation.clone().multiply(mpTrailerLink.offsetRotation);
            mp.setTrailerState({
              position: { x: trailerPosition.x, y: trailerPosition.y, z: trailerPosition.z },
              rotation: { w: trailerRotation.w, x: trailerRotation.x, y: trailerRotation.y, z: trailerRotation.z },
              streamGeneration: mp.vehiclesOf().get(mpTrailerLink.trailerId)?.StreamGeneration,
              vehicleId: mpTrailerLink.trailerId,
              velocity: nativeVelocity([vx, vy, vz]),
            });
            // The 210 never relays back to its own sender: drive the driver's
            // local trailer copy from the same rigid pose (attempt1 evidence).
            mpWorld.applyLocalTowPose(mpTrailerLink.trailerId, trailerPosition, trailerRotation, performance.now());
          }
        } else {
          mp.setTrailerState(null);
        }
      },
    });

    let crashOwner: MpVehicleTwin | null = null;
    let crashGeneration = 0;
    character.physics.captureStaticDriverImpacts({
      apply: (batch) => {
        const twin = ownedDriverVehicle();
        if (
          !twin ||
          twin !== crashOwner ||
          twin.enterable.body !== batch.motion.body ||
          crashGeneration !== batch.motion.ownershipGeneration
        )
          return;
        const handling = twin.enterable.handling;
        const healthBefore = mpTwinHealth;
        const damage = evaluateNativeStaticImpact(
          {
            authoredChassis: true,
            body: twin.enterable.body,
            canBeDamaged: true,
            collisionProof: false,
            externallyDriven: false,
            handling: {
              centerOfMass: handling.centerOfMass!,
              collisionDamageMultiplier: handling.collisionDamageMultiplier!,
              mass: handling.mass,
              turnMass: handling.turnMass!,
            },
            nativeBranch: 'ordinary-player-automobile',
            ownershipGeneration: crashGeneration,
            role: 'driver',
            wrecked: mpTwinHealth <= 0,
          },
          batch.motion,
          batch.contacts,
          healthBefore,
        );
        if (!damage || damage.calculatedLoss <= 0) return;
        mpTwinHealth = damage.healthAfter;
        vehicleCrashDamage.push({
          at: Date.now(),
          fixedStep: damage.fixedStep,
          healthAfter: mpTwinHealth,
          healthBefore,
          intensity: damage.intensity,
          motionPhase: batch.motionPhase,
          obstacleKind: damage.obstacleKind,
          vehicleId: twin.vehicleId,
        });
        if (vehicleCrashDamage.length > 64) vehicleCrashDamage.shift();
        // Ordinary 200 carries current health; burn/repair/death retain their existing authority.
        mp.setVehicleState(readLocalVehicleState());
      },
      select: () => {
        const twin = ownedDriverVehicle();
        if (twin !== crashOwner) {
          crashOwner = twin;
          crashGeneration += 1;
        }
        // These model branches have special collision or destruction rules.
        if (
          twin === null ||
          [428, 432, 441, 464, 501, 564, 594].includes(twin.modelId) ||
          mpTrailerOfCab(twin.vehicleId) !== null ||
          mpTrailerLink?.trailerId === twin.vehicleId
        )
          return null;
        if (!enterVehicle.isSeated() || enterVehicle.seatedRole() !== 'driver') return null;
        const source = twin.object.userData.importedVehicle as undefined | { authoredCollision?: boolean };
        const handling = twin.enterable.handling;
        if (
          !source?.authoredCollision ||
          handling.collisionDamageMultiplier === undefined ||
          !handling.centerOfMass ||
          handling.turnMass === undefined ||
          mpTwinHealth <= 0 ||
          character.physics.isVehicleExternallyDriven(twin.enterable.body)
        )
          return null;

        return { body: twin.enterable.body, ownershipGeneration: crashGeneration };
      },
    });
    game.addSystem({
      name: 'mp-vehicle-combat',
      update(delta): void {
        const twin = refreshVehicleCombatOwner();
        if (twin === null) return;
        const pose = character.physics.readBody(twin.enterable.body);
        vehicleHitHistory.record(Date.now(), { position: pose.position, rotation: pose.quaternion });
        const water = adapter.waterHeightAt(pose.position[0], pose.position[1]);
        const burn = automobileBurn.advance(mpTwinHealth, delta * 1000, water === null || pose.position[2] > water);
        vehicleBurningMs = burn.burningMs;
        if (burn.exploded) {
          mpTwinHealth = burn.health;
          mp.setVehicleState(readLocalVehicleState());
          // The final normal200 precedes vehicle/ped death;136 alone does not set HP.
          mp.reportVehicleDeath(twin.vehicleId);
          vehicleCombatBurns.push({ at: Date.now(), burningMs: burn.burningMs, vehicleId: twin.vehicleId });
          if (vehicleCombatBurns.length > 32) vehicleCombatBurns.shift();
          killVehicleOccupant(twin, 'local-burn');
        }
      },
    });
    game.addSystem({
      name: 'mp-passenger-burn',
      update(delta): void {
        const twin = occupiedPassengerVehicle();
        if (twin !== passengerCombatOwner) {
          passengerCombatOwner = twin;
          passengerAutomobileBurn.reset();
          passengerBurningMs = 0;
        }
        if (twin === null) return;
        const { position } = character.physics.readBody(twin.enterable.body);
        const water = adapter.waterHeightAt(position[0], position[1]);
        const burn = passengerAutomobileBurn.advance(mpTwinHealth, delta * 1000, water === null || position[2] > water);
        passengerBurningMs = burn.burningMs;
        if (burn.exploded) killVehicleOccupant(twin, 'passenger-burn');
      },
    });

    // Forced seating (M3.2): the poll covers what the mpWorld change-hook can't — retries while
    // the forced vehicle hasn't streamed in yet (RPC 70 can beat its RPC 164 through the world's
    // async body load) or the player is mid exit-sequence, and re-seats after the SERVER drags us
    // back in (derby re-puts every driver that leaves). A seating that disappears (RPC 71) stops
    // the twin via the normal exit path.
    let mpLastSeating: LocalSeating | null = null;
    /**
     * The RPC 70 object already acted on (both connection paths hand out a fresh object per
     * RPC 70, so identity works): a seating is honoured ONCE — servers that never send RPC 71
     * (one-shot PutPlayerInVehicle) must not trap the player back in the car after every exit
     * (2026-10-16 review; derby masked it by re-putting every leaver anyway).
     */
    let mpSeatingHandled: LocalSeating | null = null;
    let mpSeatingLastSession = '';
    game.addSystem({
      name: 'mp-seating',
      update(): void {
        const status = mp.status();
        mpSyncTwinConnection();
        if (status.connection !== 'online') {
          mpLastSeating = null;
          mpSeatingHandled = null;
          mpSeatingLocked = false;
          mpSeatingLastSession = '';

          return;
        }
        // Every respawn re-seats (derby): the debug-teleport lockout ends with the
        // spawn that follows it, so forced seating works again from there.
        if (status.session !== mpSeatingLastSession) {
          mpSeatingLastSession = status.session;
          if (status.session === 'spawned') {
            mpSeatingLocked = false;
          }
        }
        const seating = mpSeatingLocked ? null : mp.localSeatingOf();
        if (
          seating !== null &&
          seating !== mpSeatingHandled &&
          mpTwin !== null &&
          (mpTwin.vehicleId !== seating.vehicleId || mpTwin.seat !== seating.seat)
        ) {
          const twin = mpTwin;
          const { position, quaternion } = character.physics.readBody(twin.enterable.body);
          enterVehicle.eject();
          mpFinishRelease(twin, position, quaternion);
        }
        if (seating === null && mpLastSeating !== null && mpTwin !== null) {
          enterVehicle.requestExit(); // RPC 71 RemovePlayerFromVehicle: the server pulled us out
        }
        mpLastSeating = seating;
        if (
          seating !== null &&
          seating !== mpSeatingHandled &&
          !mpTwinModelLoads.failed(mpTwinModelOf(seating.vehicleId) ?? '') &&
          (mpTwin === null || mpTwin.vehicleId !== seating.vehicleId || !enterVehicle.isSeated()) &&
          !enterVehicle.isBusy()
        ) {
          void mpSpawnTwin(seating.vehicleId, seating.seat !== 0, true).then((seated) => {
            if (seated) {
              mpSeatingHandled = seating; // a failed attempt (vehicle not streamed yet) retries
            }
          });
        }
      },
    });

    /**
     * F2 debug teleport (2026-10-17 finding 6): while online the player may be SEATED
     * (an RPC 70 physics twin, or a no-twin remote passenger) — the per-frame seat
     * placement snaps a plain placePlayer back within one fixed step and the camera
     * trails the car object. EJECT first (twin released, 211 stream stopped, seat
     * exited), THEN relocate; foot sync resumes from the new spot once the stale
     * server placement override (RPC 12/13) drops. A short-range teleport may
     * legitimately re-seat us right after: the still-current RPC 70 seating respawns
     * the twin once the car is in range — matching the server's own re-put behaviour.
     */
    const mpDebugTeleport = (coords: Vec3): void => {
      mpPendingTeleport = null;
      const online = mp.status().connection === 'online';
      if (online && mpTwin !== null) {
        // Abandon the driven/rolling twin where it stands: stop its 200/209 stream and
        // hand the pose back to the server entity (the M5-9 driverless handoff is
        // skipped — a debug relocation is not a nearest-player simulation transfer).
        const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
        mp.sendExitVehicle(mpTwin.vehicleId); // announce like the exit key (RPC 154)
        mpFinishRelease(mpTwin, position, quaternion);
      }
      if (mpPassengerStreaming) {
        mpPassengerStreaming = false; // no seat-pose landing: we relocate, not climb out
        mpRemoteSeatPose = null;
        if (online) {
          mp.setPassengerState(null); // back to foot sync (the server flips us OnFoot)
        }
      }
      // Dismiss FORCED seatings until the next spawn: a still-streamed RPC 70 car
      // re-seats within a frame of the move otherwise (mp-seating twin spawn) — the
      // exact "camera detaches, character stays" repro. Manual E-enters still work.
      mpSeatingLocked = true;
      enterVehicle.eject();
      destinationPlacement.request(coords, 'debug');
      if (online) {
        mp.clearServerPlacement();
        mp.setLocalState(readLocalState());
      }
    };

    // Script-driven vehicle state (M5-10 S2): the remote entities take everything through
    // R2's applyVehicleEvent; the vehicle WE drive (the physics twin) additionally gets health,
    // teleports, heading (RPC 160, via holdBody + restored linvel) and velocity applied here. Wrecks:
    // RPC 136 VehicleDeath is CLIENT-reported by the driver (OnVehicleDeath needs it).
    // RPC 96 SetColour on the car we sit in: the twin stands in for the hidden remote body, so it is
    // repainted in place from a fresh build of the same model (paint markers are baked at build time).
    // One build at a time: colour events that land during a build coalesce to the newest one.
    // The car we sit in draws its tuning (components, paintjob) on the twin body too: the same state the
    // hidden remote entity follows, redrawn whenever a component / paintjob / removal event arrives.
    const mpTwinTuning = vehicleTuning.createVisual();
    const applyTwinTuning = (twin: MpVehicleTwin): void => {
      const snapshot = vehicleTuning.snapshotOf(twin.vehicleId);
      const modelName = vehicleTuning.modelNameOf(twin.vehicleId);
      const remote = mp.vehiclesOf().get(twin.vehicleId);
      if (snapshot === null || modelName === null || remote === undefined) return;
      const colour = mpWorld.vehicleEntityOf(twin.vehicleId)?.colourOf() ?? {
        colour1: remote.Colour1,
        colour2: remote.Colour2,
      };
      void mpTwinTuning
        .apply({ colour: { ...colour }, modelName, object: twin.object }, snapshot)
        .catch((error: unknown) => logger.warn('vehicle', `[mp] tuning of vehicle ${twin.vehicleId} failed`, error));
    };
    const mpTwinRepainter = createLatestOnlyRunner<{ colour1: number; colour2: number; twin: MpVehicleTwin }>(
      async ({ colour1, colour2, twin }) => {
        const modelName = mpTwinModelOf(twin.vehicleId);
        if (mpTwin !== twin || modelName === null) return;
        const { object: painted } = await adapter.loadVehicle(modelName, `${colour1},${colour2}`);
        try {
          if (mpTwin === twin) {
            // The tuning layer adds materials: detach it while the body materials are paired by order.
            await mpTwinTuning.withoutLayer(() => {
              copyVehiclePaint(twin.object, painted, (have, want) =>
                logger.warn(
                  'vehicle',
                  `[mp] repaint of vehicle ${twin.vehicleId} skipped: ${have} vs ${want} materials`,
                ),
              );

              return Promise.resolve();
            });
            mpTwinTuning.repaint({ colour1, colour2 });
          }
        } finally {
          disposeVehicle(painted);
        }
      },
      (error) => logger.warn('vehicle', '[mp] vehicle repaint failed', error),
    );
    mp.onVehicleEvent((event) => {
      const now = performance.now();
      mpWorld.applyVehicleEvent(event, now);
      const twin = mpTwin;
      if (twin === null || twin.unowned) {
        return;
      }
      switch (event.type) {
        case 'colour':
          if (event.data.VehicleID === twin.vehicleId) {
            mpTwinRepainter.request({ colour1: event.data.Colour1, colour2: event.data.Colour2, twin });
          }

          return;
        case 'component':
        case 'paintjob':
        case 'removeComponent':
          if (event.data.VehicleID === twin.vehicleId) applyTwinTuning(twin);

          return;
        case 'death':
          if (event.data.VehicleID === twin.vehicleId) {
            mpTwinHealth = 0;
            enterVehicle.requestExit();
          }

          return;
        case 'health':
          if (event.data.VehicleID === twin.vehicleId) {
            mpTwinHealth = event.data.health;
          }

          return;
        case 'position':
          if (event.data.VehicleID === twin.vehicleId) {
            vehicleHitHistory.clear(Date.now());
            const p = event.data.position;
            character.physics.teleport(twin.enterable.body, [p.x, p.y, p.z]);
          }

          return;
        case 'zAngle':
          // RPC 160 SetVehicleZAngle (DEGREES): turn the car we drive about world Z only (pitch/roll kept),
          // position kept. [JUDGEMENT] native velocity semantics are unverified: the linear velocity vector
          // is preserved exactly like the 'position' case; angular velocity is zeroed by holdBody. An
          // undefined heading (nose-down car) / non-finite angle leaves the body untouched.
          if (event.data.VehicleID === twin.vehicleId) {
            const { position, quaternion } = character.physics.readBody(twin.enterable.body);
            const turned = withHeading(quaternion, event.data.angle);
            if (turned !== null) {
              const linvel = character.physics.getLinvel(twin.enterable.body);
              vehicleHitHistory.clear(Date.now());
              character.physics.holdBody(twin.enterable.body, position, turned);
              character.physics.setLinvel(twin.enterable.body, linvel);
            }
          }

          return;
        case 'velocity':
          // No vehicle id on the wire — it targets the vehicle we DRIVE (passengers never get
          // it). SA units per 1/50 s frame → units per second; Type 1 (angular) has no setter.
          if (!twin.passenger && event.data.Type === 0) {
            const v = event.data.Velocity;
            character.physics.setLinvel(twin.enterable.body, [v.x * 50, v.y * 50, v.z * 50]);
          }

          return;
        default:
          return;
      }
    });
    mp.onActor((event) => actors.apply(event));

    // Server-owned world state (M5): weather + world time drive the SAME APIs the F2 debug
    // Weather/Time menus use (game.setWeather eases the timecyc blend; game.setTime jumps the
    // GameClock and emits 'time' — the HUD clock follows), a server teleport reuses the F2
    // debug teleport (placePlayer), and interior changes select the adapter area grid. Streaming systems observe
    // its revision and replace geometry and collision together. Server gravity scales the local
    // character's existing tuning; vehicle/world gravity remains a separate native-parity slice.
    // SA-MP weather ids are the SA weather types (gta-reversed eWeatherType.h): 0-22 map
    // 1:1 onto WEATHER_NAMES; the extra-colour ids 23-45 have no timecyc row here and wrap.
    let mpPendingTeleport: null | { x: number; y: number; z: number } = null;
    // Hole-fall rescue: a server teleport can land over a streamed-collision hole (a missing
    // trimesh triangle) and the ped free-falls through a world that renders fine — re-issue the
    // same ready destination while it has fallen >15 m below the target, at most twice
    // (grounding or a new teleport resets; then the fall stays visible, never a teleport loop).
    const mpFallRescue = new ServerTeleportFallGuard();
    destinationPlacement = new DestinationPlacement({
      onError: (error) => logger.warn('streaming', 'Destination collision preparation failed', error),
      place: (position) => {
        character.placePlayer(position, true);
        if (mp.status().connection === 'online') {
          mp.setLocalState({ ...readLocalState(), position: { x: position[0], y: position[1], z: position[2] } });
        }
      },
      prepareAt: async (position, signal) => {
        await Promise.all([
          collisionStreaming.prepareAt(position, signal),
          serverObjects.prepareAt(position, { signal }),
        ]);
      },
      readinessAt: (position) => {
        const objects = serverObjects.readinessAt(position);

        return {
          pendingObjectIds: objects.pending,
          ready: collisionStreaming.isReadyAt(position) && objects.ready,
          version: `${adapter.worldRevision()}:${objects.fingerprint}`,
        };
      },
      retryAt: (position) => serverObjects.retryFailedAt(position),
      setPending: (pending) => {
        character.controllerSystem.setPlacementPending(pending);
        weaponSystem.setEnabled(weaponControlEnabled());
      },
      settle: (position, source) => {
        if (source === 'debug' || adapter.interiorOf() !== 0) return;
        const hit = character.physics.raycast(
          [position[0], position[1], position[2] + TELEPORT_RAY_MARGIN],
          [0, 0, -1],
          TELEPORT_RAY_REACH,
          character.bodyHandle,
        );
        // Keep the existing exterior anti-burial correction, after real collision is ready.
        // Authored empty destinations release into ordinary gravity without a floor substitute.
        const z = snapTeleportZ(position[2], hit?.point[2] ?? null) + ((source === 'spawn' || source === 'offline') && hit !== null ? 1 : 0);
        if (z !== position[2]) {
          // A later SetPlayerVelocity belongs to this destination, even while its assets load.
          const eid = character.playerEid;
          const velocity: Vec3 = [Velocity.x[eid], Velocity.y[eid], Velocity.z[eid]];
          character.placePlayer([position[0], position[1], z], true);
          [Velocity.x[eid], Velocity.y[eid], Velocity.z[eid]] = velocity;
        }
      },
    });
    const mpPlaceAtServerPos = (position: { x: number; y: number; z: number }): void => {
      destinationPlacement.request([position.x, position.y, position.z], 'server');
    };
    mp.onWorldState((state) => {
      if (state.kind === 'weather') {
        mpServerWeather = true;
        setMpClock({ online: true });
        const index = ((state.weather % WEATHER_NAMES.length) + WEATHER_NAMES.length) % WEATHER_NAMES.length;
        game.setWeather(index, serverWeatherSeconds(mpClock, OFFLINE_WEATHER_TRANSITION_SECONDS));
      } else if (state.kind === 'worldTime') {
        setMpClock({ online: true });
        game.setTime(state.minutes); // minutes since midnight — the GameClock's own unit
      } else if (state.kind === 'clock') {
        setMpClock({ clockOn: state.shown, online: true });
      } else if (state.kind === 'interior') {
        character.controllerSystem.resetFalling();
        victimHistory.clear(Date.now());
        if (adapter.interiorOf() !== state.interior) {
          adapter.setInterior(state.interior);
          if (!enterVehicle.isSeated()) destinationPlacement.request(character.viewOf(), 'interior');
        }
      } else if (state.kind === 'gravity') {
        mpCharacterGravity = state.gravity;
      } else if (state.kind === 'worldBounds') {
        worldBounds.set(state.bounds);
      } else if (state.kind === 'position') {
        spawnTrace.noteServerPosition(performance.now(), state.position);
        victimHistory.clear(Date.now());
        destinationPlacement.cancel();
        mpFallRescue.reset(); // a NEW server destination restores the rescue allowance
        mpPlacedSession = mp.status().session; // an authoritative teleport supersedes even a not-yet-rendered spawn

        // RPC 12/13 SetPlayerPos: the server moved us. Same mechanism as the F2 debug
        // teleport (physics body + object), ground-guarded. While an enter/exit sequence
        // runs (e.g. the RPC 71 + stream-out that scripted teleports send first), defer
        // to its end — the climb-out would otherwise drag the player back to the car.
        if (enterVehicle.isBusy()) {
          mpPendingTeleport = state.position;
        } else {
          mpPendingTeleport = null;
          mpPlaceAtServerPos(state.position);
        }
      }
    });
    game.addSystem({
      name: 'mp-teleport',
      update(): void {
        if (destinationPlacement.isPending() && enterVehicle.isSeated()) destinationPlacement.cancel();
        if (mpPendingTeleport !== null && !enterVehicle.isBusy()) {
          mpPlaceAtServerPos(mpPendingTeleport);
          mpPendingTeleport = null;
        }
        destinationPlacement.update();
        if (Velocity.grounded[character.playerEid] === 1) {
          mpFallRescue.reset(); // grounded — the ped stands, the allowance is back
        } else {
          const destination = destinationPlacement.snapshot();
          if (
            destination.source === 'server' &&
            destination.state === 'ready' &&
            destination.target !== null &&
            mp.status().session === 'spawned' &&
            !enterVehicle.isBusy() &&
            mpFallRescue.shouldRescue(character.viewOf()[2], destination.target[2])
          ) {
            mpFallRescue.noteRescue();
            destinationPlacement.request(destination.target, 'server');
          }
        }
      },
    });

    // Victim-side death/respawn (M3.2): the session self-reports death (RPC 53) when the pushed
    // health reaches 0 and flips to 'wasted' — freeze control here (the corpse doesn't walk) and
    // drop out of the car (derby destroys it under us). It then re-requests spawn itself; on
    // the state's return the player re-uses the class spawn (the server sends no position —
    // the vanilla client does the same) and control returns unless the respawn already re-seated us.
    let mpWasted = false;
    let mpControlFrozen = false;
    // Every class spawn uses the same dependency gate as server/debug placement.
    let mpPlacedSession = '';
    const mpPlaceAtSpawnSpot = (spot: { x: number; y: number; z: number }): void => {
      mpPendingTeleport = null;
      destinationPlacement.request([spot.x, spot.y, spot.z], 'spawn');
    };
    game.addSystem({
      name: 'mp-vitals',
      update(): void {
        const session = mp.status().session;
        const wasted = session === 'wasted';
        if (session === 'spawned' && session !== mpPlacedSession) {
          mpPlacedSession = session;
          victimHistory.clear(Date.now());
          const spawn = spawnPositionOf(mp.classSpawnOf()?.position);
          if (spawn !== null) {
            mpPlaceAtSpawnSpot({ x: spawn[0], y: spawn[1], z: spawn[2] });
          }
        } else if (session !== 'spawned') {
          mpPlacedSession = '';
          if (destinationPlacement.snapshot().source === 'spawn' || wasted || mp.spectatingOf().enabled) {
            mpPendingTeleport = null;
            destinationPlacement.cancel();
          }
        }
        if (wasted && !mpWasted) {
          victimHistory.clear(Date.now());
          victimMeleeWatcher.reset(); // local death: drop every inferred attack
          victimReactionPose = null; // and any in-flight reaction pose
          character.controllerSystem.setEnabled(false);
          mpControlFrozen = true;
          if (enterVehicle.isSeated()) {
            enterVehicle.requestExit();
          }
        }
        mpWasted = wasted;
        if (mpControlFrozen && !wasted && !enterVehicle.isBusy()) {
          character.controllerSystem.setEnabled(true); // script permission remains an independent gate
          mpControlFrozen = false;
        }
      },
    });

    // [JUDGEMENT] Standalone death recovery: 3 s and the configured initial spawn are
    // provisional; native hospital selection, penalties and fade timing are not modeled.
    // Multiplayer death/spawn remains server-owned, and connecting cancels this timer.
    const offlineRespawn = new OfflineRespawn();
    game.addSystem({
      name: 'offline-respawn',
      update(): void {
        const offline = mp.status().connection === 'closed';
        const action = offlineRespawn.update(performance.now(), offline, mpHealth.isDead());
        if (action === 'begin') {
          character.controllerSystem.setEnabled(false);
          weaponSystem.setEnabled(false);
        } else if (action === 'respawn') {
          mpHealth.respawn();
          swimming.reset();
          character.controllerSystem.resetFalling();
          character.controllerSystem.resetCrouching();
          character.controllerSystem.resetParachute();
          victimHistory.clear(Date.now());
          destinationPlacement.request(spawn, 'offline');
          if (!enterVehicle.isBusy()) character.controllerSystem.setEnabled(true);
          weaponSystem.setEnabled(weaponControlEnabled());
        } else if (action === 'cancel' && offline) {
          if (!enterVehicle.isBusy()) character.controllerSystem.setEnabled(true);
          weaponSystem.setEnabled(weaponControlEnabled());
        }
      },
    });

    // Ordered connection teardown must finish before any new session events, even without rAF.
    mp.onSessionEnd(() => {
      mpVehicleRemovalEpoch++;
      mpTwinModelLoads.reset();
      mpTwinSessionOnline = false;
      mpTwinLoading = false;
      if (mpTwin !== null) {
        const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
        mpFinishRelease(mpTwin, position, quaternion, false);
      } else if (enterVehicle.isBusy()) {
        enterVehicle.ejectAtCurrentPosition();
      }
      mpWorld.resetSession();
      mpLastSeating = null;
      mpSeatingHandled = null;
      mpSeatingLocked = false;
      mpSeatingLastSession = '';
      mpPassengerStreaming = false;
      mpRemoteSeatPose = null;
      mpSpawnWeapons = null;
      mpPlacedSession = '';
      mpWasted = false;
      mpControlFrozen = false;
      mpFacingAngle = null;
      mpWeaponSlotsAtMs = 0;
      meleeSwings.abort();
      victimMeleeWatcher.reset();
      victimReactionPose = null;
      localDriveByEpoch++;
      localDriveByIdentity = null;
      vehicleCombatOwner = null;
      passengerCombatOwner = null;
      vehicleHitHistory.clear(Date.now());
      automobileBurn.reset();
      passengerAutomobileBurn.reset();
      vehicleBurningMs = 0;
      passengerBurningMs = 0;
      serverObjects.dispose();
      playerAttachments.clear();
      localAppearance.reset();
      adapter.setInterior(0);
      adapter.resetBuildingRemovals();
      serverPickups.dispose();
      serverPickupData.clear();
      pickupArmed.clear();
      dropMarkers.clear();
      textLabels.clear();
      gangZones.clear();
      checkpoints.clear();
      for (const playerId of remoteHitTargetIds) {
        weaponSystem.removeHitTarget(playerId);
      }
      remoteHitTargetIds.clear();
      remotePositions.clear();
      weaponSkills.clear();
      remoteWeaponStates.clear();
      for (const visual of remoteWeaponVisuals.values()) visual.dispose();
      remoteWeaponVisuals.clear();
      weaponSystem.resetSkillLevels();
      mpPlayerInfo.clear();
      pendingShot = null;
      mpTrailerLink = null;
      hitchTracker.reset();
      mpPlaneSyncBody = null;
      mpPlanePreviousNozzle = 0;
      mpServerWeather = false;
      setMpClock({ clockOn: false, online: false });
      mpCharacterGravity = null;
      mpPendingTeleport = null;
      mpFallRescue.reset();
      destinationPlacement.cancel();
      mpSpecialAction = 0;
      mpHealth.respawn();
      swimming.reset();
      character.controllerSystem.resetCrouching();
      character.controllerSystem.resetFalling();
      fallingDamageEvents.length = 0;
      victimHistory.clear(Date.now());
      gameTextStore.clear();
      killFeedStore.clear();
      cameraScript.release();
      audioStream.stop();
      actors.clear();
      mpWantedLevel = 0;
      for (const cb of wantedCbs) cb(0);
      mpClockShown = true;
      for (const cb of clockCbs) cb(true);
      scriptEffects.reset();
      mpScriptFrozen = false;
      character.controllerSystem.setEnabled(true);
    });
    game.addSystem({
      name: 'mp-session-reset',
      update(): void {
        scriptEffects.syncConnection(mp.status().connection);
      },
    });

    character.controllerSystem.configureCrouching(() => {
      if (!weaponControlEnabled()) return 'multiplayer-controls';
      if (enterVehicle.isBusy()) return 'vehicle';
      if (mpSpecialAction !== 0 && mpSpecialAction !== 1) return 'special-action';
      const info = weaponSystem.presentation().info;

      return info && (info.flags & 0x2000) === 0 ? 'weapon-cannot-duck' : null;
    });

    (window as unknown as { __opensaCombat?: unknown }).__opensaCombat = {
      snapshot: () => ({
        aimIK: localWeaponVisual?.snapshot().aimIK ?? null,
        controlsEnabled: weaponControlEnabled(),
        heldWeapon: localWeaponVisual?.snapshot().heldWeapon ?? null,
        localZones: samplePedHitZones(player),
        occupantCombat: {
          ...occupantCombatSnapshot({
            aim: localDriveByAim,
            context: localPassengerContext,
            eligible: localDriveByIdentity !== null,
            fixedDirection: localDriveByFixed,
            identity: localDriveByIdentity,
            intent: weaponSystem.controlIntent(),
            role: localDriveByRole,
          }),
          freeAim: driveByFreeAim,
        },
        passengerCombat: {
          context: { ...localPassengerContext },
          eligible: localDriveByIdentity !== null,
          identity: localDriveByIdentity,
          intent: weaponSystem.controlIntent(),
          muzzlePose: localWeaponVisual?.muzzlePose() ?? null,
          sinceMs: localDriveBySinceMs,
          visual: localWeaponVisual?.snapshot().passengerDriveBy ?? null,
        },
        received: combatReceived.map((row) => ({ ...row })),
        remoteSkills: weaponSkills.snapshot(),
        shots: combatShots.map((row) => ({ ...row })),
        slots: weaponSystem.slotsSnapshot(),
        targets: [...remoteHitTargetIds].map((playerId) => ({
          playerId,
          zones: samplePedHitZones(mpWorld.playerEntityOf(playerId)?.wrapper ?? null),
        })),
        weapon: weaponSystem.hudState(),
        weaponAnimation: animationSystem.weaponSnapshot(),
        weaponPresentation: weaponSystem.presentation(),
        weaponSkill: (() => {
          const state = weaponSystem.presentation();
          const info = state.info;

          return info
            ? {
                animationGroup: info.animGroup,
                clipCapacity: info.clip,
                dualWield: (info.flags & 0x800) !== 0,
                fireMs: info.fireDelayMs,
                level: state.level,
                reloadMs: info.reloadMs,
                skillType: state.skillType,
                tier: info.skill,
                weaponId: sampWeaponId(info.name),
              }
            : null;
        })(),
        weaponSync: lastWeaponTaskSync,
      }),
    };

    // SFX per-frame wiring (audio track O1): the listener follows the camera (scene space —
    // every hook converts its GTA Z-up position into it), the local locomotion ticks a stride
    // timer for footsteps (grounded + moving on foot only), and the occupied car's engine loop
    // tracks its position with a speed→pitch mapping. All cheap; failures stay on audio.errors.
    let engineLoopId: null | number = null;
    let engineLoopVehicle: EnterableVehicle | null = null;
    let footstepStrideS = 0;
    const listenerForward = new Vector3();
    const listenerUp = new Vector3();
    game.addSystem({
      name: 'audio-sfx',
      update(delta: number): void {
        const camera = game.getCamera();
        camera.getWorldDirection(listenerForward);
        listenerUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
        audio.setListener(camera.position, listenerForward, listenerUp);
        // Footsteps: grounded + planar speed while on foot (seated/approaching cars are silent).
        const eid = character.playerEid;
        const planarSpeed = Math.hypot(Velocity.x[eid], Velocity.y[eid]);
        if (!enterVehicle.isSeated() && !enterVehicle.isBusy() && Velocity.grounded[eid] === 1 && planarSpeed > 0.5) {
          footstepStrideS -= delta;
          if (footstepStrideS <= 0) {
            footstepStrideS = Math.min(FOOTSTEP_STRIDE_MAX_S, Math.max(FOOTSTEP_STRIDE_MIN_S, 1.4 / planarSpeed));
            const feet = character.viewOf();
            audio.play(footstepRef('generic'), { gain: 0.5, position: gtaToScene([feet[0], feet[1], feet[2] + 0.1]) });
            audioCounts.footsteps++;
          }
        } else {
          footstepStrideS = 0; // the first step of a fresh walk fires immediately
        }
        // Engine loop: follows the occupied car (the mp physics twin AND offline parked cars
        // run the same enter-vehicle machinery). Entering swaps the loop, exiting stops it.
        const active = enterVehicle.isSeated() ? enterVehicle.getActive() : null;
        if (active !== engineLoopVehicle) {
          if (engineLoopId !== null) {
            audio.stopLoop(engineLoopId);
          }
          engineLoopId = null;
          engineLoopVehicle = active;
          if (active !== null) {
            // PROVISIONAL class from the model name (see engineClassOf) until the audio tables land.
            engineLoopId = audio.startLoop(engineLoopRef(engineClassOf(active.model)), { gain: 0.5 });
            audioCounts.engineLoops++;
          }
        }
        if (engineLoopId !== null && active !== null) {
          const [vx, vy] = character.physics.getLinvel(active.body);
          audio.updateLoop(engineLoopId, {
            playbackRate: 0.8 + Math.min(1.2, (Math.hypot(vx, vy) / ENGINE_PITCH_TOP_SPEED) * 1.2),
            position: gtaToScene(active.position),
          });
        }
      },
    });

    // Flip the occupied car: a 180° roll about its forward axis (wheels ↔ roof), lifted clear of
    // the ground, via holdBody (one-shot teleport that also zeroes velocity).
    const flipVehicle = (): void => {
      const active = enterVehicle.getActive();
      if (!active) {
        return;
      }
      const { position, quaternion } = character.physics.readBody(active.body);
      const q = new Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
      const forward = new Vector3(0, 1, 0).applyQuaternion(q); // car forward in world space
      const flipped = new Quaternion().setFromAxisAngle(forward, Math.PI).multiply(q);
      character.physics.holdBody(
        active.body,
        [position[0], position[1], position[2] + 1.5],
        [flipped.x, flipped.y, flipped.z, flipped.w],
      );
    };

    // Browse every imported car definition with actual assets, including bare native archive entries.
    const vehicleModels = spawnableVehicleModels(
      parseVehicleDefs(fs.getText('data/vehicles.ide') ?? '').values(),
      fs.names,
    );
    const describeVehicle = (vehicle: EnterableVehicle) => {
      const dynamics = character.physics.vehicleDynamicsOf(vehicle.body);

      return {
        authoredCollision:
          (vehicle.object.userData.importedVehicle as undefined | { authoredCollision?: boolean })
            ?.authoredCollision === true,
        bikeHandling: vehicle.handling.bike ?? null,
        boatHandling: vehicle.handling.boat ?? null,
        body: vehicle.body,
        aircraft: localAircraft.snapshotOf(vehicle.body),
        aircraftDamage: localAircraft.damageSnapshotOf(vehicle.body),
        angularVelocity: character.physics.getAngvel(vehicle.body),
        bodyContacts: character.physics.bodyContactSnapshot(vehicle.body),
        dynamics,
        externallyDriven: character.physics.isVehicleExternallyDriven(vehicle.body),
        groundedWheels: vehicle.wheels.filter((_, index) => vehicle.controller?.wheelIsInContact(index)).length,
        handling: vehicle.handling,
        kind: vehicle.kind ?? 'car',
        model: vehicle.model,
        passenger: mpTwin?.enterable === vehicle && mpTwin.passenger,
        pedals: vehicle.rig.pedalSnapshot(),
        position: [...vehicle.position],
        physicsSteps: character.physics.completedStepCount(),
        quaternion: character.physics.readBody(vehicle.body).quaternion,
        riderPoseDuration: clips.get(vehicle.ridingClip ?? '')?.duration ?? 0,
        ridingClip: vehicle.ridingClip,
        seated: enterVehicle.getActive() === vehicle && enterVehicle.isSeated(),
        vehicleId: mpTwin?.enterable === vehicle ? mpTwin.vehicleId : null,
        velocity: character.physics.getLinvel(vehicle.body),
        waterHeight: adapter.waterHeightAt(vehicle.position[0], vehicle.position[1]),
        waterSurface: adapter.waterSurfaceAt(vehicle.position[0], vehicle.position[1]),
        wheelCount: vehicle.wheels.length,
        wheels: vehicle.wheels,
      };
    };
    Object.assign(window, {
      __opensaImportedVehicles: {
        snapshot: () => ({
          active: enterVehicle.isSeated() ? (enterVehicle.getActive()?.model ?? null) : null,
          canEnterExit: enterVehicle.canEnterExit(),
          catalog: vehicleModels,
          enterState: { busy: enterVehicle.isBusy(), candidate: enterVehicle.getActive()?.model ?? null },
          vehicles: game
            .getStreamingRoot()
            .children.filter((node) => node.userData.importedVehicle)
            .map((node) => ({
              ...(node.userData.importedVehicle as {
                authoredCollision: boolean;
                handling: unknown;
                model: string;
                wheels: number;
              }),
              position: node.position.toArray(),
              uuid: node.uuid,
            })),
        }),
      },
      __opensaVehicles: {
        snapshot: () => {
          const vehicle = enterVehicle.isBusy() ? enterVehicle.getActive() : null;

          return {
            active: vehicle && liveVehicles.has(vehicle.body) ? describeVehicle(vehicle) : null,
            vehicles: [...liveVehicles.values()].map(describeVehicle),
          };
        },
      },
    });

    // Cycle each car's OWN carcols combos on repeated debug spawns (so re-spawning gives a different
    // colour); undefined when the car has no carcols entry → loadVehicle picks its default.
    const colourCycle = new Map<string, number>();
    const nextVehicleColour = async (model: string): Promise<string | undefined> => {
      const combos = await adapter.vehicleColourCombos(model);
      if (combos.length === 0) {
        return undefined;
      }
      const index = colourCycle.get(model) ?? 0;
      colourCycle.set(model, index + 1);

      return combos[index % combos.length].join(',');
    };

    const debugActions: DebugActions = {
      bloom: () => game.getConfig().graphics.bloom,
      breakNearest: () => breakProp(nearestBreakable(character.viewOf(), 8)),
      camera: () => game.getConfig().camera,
      cameraDistance: () => game.getCameraDistance(),
      city: () => game.getCity(),
      clouds: () => game.getConfig().graphics.clouds,
      effects: () => game.getConfig().graphics.effects,
      flipVehicle,
      fogDistance: () => game.getConfig().fog.distance,
      gameTime: () => game.getTime(),
      godrays: () => game.getConfig().graphics.sun.godrays,
      godraysSize: () => game.getConfig().graphics.sun.godraysSize,
      headlights: () => game.getConfig().graphics.headlights,
      lights: () => game.getConfig().graphics.lights,
      moon: () => game.getConfig().graphics.moon,
      night: () => game.getConfig().graphics.night,
      playerCoords: () => character.viewOf(),
      procObj: () => game.getConfig().graphics.procobj,
      respawnPlayer: () => {
        const [x, y, z] = character.viewOf();
        character.placePlayer([x, y, z + 1], true); // re-drop slightly above the current spot to unstick
      },
      setBloom: (patch) => game.setBloom(patch),
      setCamera: (patch) => game.setCamera(patch),
      setClouds: (patch) => game.setClouds(patch),
      setEffects: (patch) => game.setEffects(patch),
      setFogDistance: (distance) => game.setFogDistance(distance),
      setGameTime: (minutes) => game.setTime(minutes),
      setGodrays: (enabled) => game.setGodrays(enabled),
      setGodraysSize: (size) => game.setGodraysSize(size),
      setHeadlights: (patch) => game.setHeadlights(patch),
      setLights: (patch) => game.setLights(patch),
      setMoon: (patch) => game.setMoon(patch),
      setNight: (patch) => game.setNight(patch),
      setProcObj: (category, patch) => {
        game.setProcObj(category, patch);
        if (patch.density !== undefined || patch.enabled !== undefined) {
          reloadClutterColliders(); // keep clutter collision in sync with the rendered set
        }
      },
      setShadows: (patch) => game.setShadows(patch),
      setShowFaces: (enabled) => game.setShowFaces(enabled),
      setShowNormals: (enabled) => game.setShowNormals(enabled),
      setSky: (patch) => game.setSky(patch),
      setSsao: (patch) => game.setSsao(patch),
      setStars: (patch) => game.setStars(patch),
      setStreaming: (patch) => game.setStreaming(patch),
      setSunSize: (size) => game.setSunSize(size),
      setToneMapping: (enabled) => game.setToneMapping(enabled),
      setVehicleReflection: (patch) => game.setVehicleReflection(patch),
      setWater: (patch) => game.setWater(patch),
      setWeaponTargets,
      setWeather: (index) => game.setWeather(index),
      setWorldLight: (patch) => game.setWorldLight(patch),
      shadows: () => game.getConfig().graphics.shadows,
      sky: () => game.getConfig().graphics.sky,
      spawnVehicle: async (model) => {
        const facing = animationSystem.getFacing();
        const from = character.viewOf();
        const colour = await nextVehicleColour(model);
        const spawned = await spawnVehicle({ colour, heading: facing, model, position: from }, { facing, from });
        const at: Vec3 = [spawned.position[0], spawned.position[1], spawned.position[2]];
        vehicleLod.add({ colour, heading: facing, model, position: at }, spawned);
      },
      ssao: () => game.getConfig().graphics.ssao,
      stars: () => game.getConfig().graphics.stars,
      streaming: () => game.getConfig().streaming,
      sunSize: () => game.getConfig().graphics.sun.sunSize,
      // Debug teleports are CLIENT-authoritative relocations: eject from any server
      // seat/twin FIRST (2026-10-17 finding 6 — a seated player snaps back within one
      // fixed step otherwise), drop any stale server placement override (RPC 12/13 —
      // e.g. the connect-time seating chain) so the outgoing foot sync follows the new
      // spot, then push the state once so the wire catches up immediately.
      teleport: (coords) => {
        mpDebugTeleport(coords);
      },
      teleportToGanton: () => {
        mpDebugTeleport(spawn);
      },
      toneMapping: () => game.getConfig().graphics.toneMapping,
      topDownView: () => game.topDownView(),
      vehicleModels: () => vehicleModels,
      vehicleReflection: () => game.getConfig().graphics.vehicleReflection,
      water: () => game.getConfig().graphics.water,
      weaponTargets: (): boolean => dummies !== null,
      weather: () => game.getWeather(),
      weatherList: () => WEATHERS,
      worldLight: () => game.getConfig().graphics.worldLight,
    };

    // On a touch device, add an on-screen-controls input source (the overlay drives it); the combiner merges
    // it with keyboard/mouse, so a 2-in-1 keeps both (plan 055).
    const touchInput = isTouchDevice() ? new TouchInputSource() : null;
    if (touchInput) {
      game.addInputSource(touchInput);
    }

    const stopInputAvailability = observeInputAvailability(
      (available) => {
        // Latch raw holds before device resets. The worker neutralizes its own
        // current caches, preserving newer server effects even without a frame.
        if (!available) {
          localDriveByEpoch++;
          localDriveByIdentity = null;
        }
        game.setInputAvailable(available);
        if (!available) enterVehicle.suspendControls();
        weaponSystem.setEnabled(weaponControlEnabled());
        mp.setInputAvailable(available);
      },
      () => game.observeInputReleases(),
    );
    game.addPlugin({
      dispose(): void {
        stopInputAvailability();
        mp.setInputAvailable(false);
      },
      install(): void {
        // Bootstrap has already installed the listeners synchronously above.
      },
      name: 'input-availability',
    });

    const cameraDiagnostics: {
      lastQuery: null | { direction: Vec3; hit: null | number; maxDistance: number; origin: Vec3; radius: number };
      queryCount: number;
    } = { lastQuery: null, queryCount: 0 };
    game.getCameraController().setCollisionQuery((origin, direction, distance, radius): null | number => {
      const excluded = [character.bodyHandle];
      const occupied = enterVehicle.isSeated() ? enterVehicle.getActive() : null;
      if (occupied !== null) excluded.push(occupied.body);
      const hit = character.physics.sweepCamera(origin, direction, distance, radius, excluded);
      cameraDiagnostics.queryCount++;
      cameraDiagnostics.lastQuery = { direction, hit, maxDistance: distance, origin, radius };

      return hit;
    });
    (window as unknown as { __opensaCamera?: unknown }).__opensaCamera = {
      snapshot: () => ({
        ...cameraDiagnostics,
        fov: game.getCamera().getEffectiveFOV(),
        near: game.getCamera().near,
        position: [game.getCamera().position.x, -game.getCamera().position.z, game.getCamera().position.y],
        requestedDistance: game.getCameraController().getDistance(),
        script: cameraScript.isActive(),
        target: character.viewOf(),
      }),
      sweep: (origin: Vec3, direction: Vec3, distance: number, radius: number): null | number =>
        character.physics.sweepCamera(origin, direction, distance, radius, [character.bodyHandle]),
    };

    // Textdraw sprites (`LD_*:name` from the game's TXDs) and style-5 model previews (skins via peds.ide,
    // vehicles via vehicles.ide, the same loaders the world uses). Page-lifetime, like the rest of bootstrap.
    let genericVehicleTextureNames: null | ReadonlySet<string> = null;
    // Native textdraw text: the fonts.txd atlases behind the same TXD loader the
    // sprites use. Lazy — nothing fetches until a textdraw styles 0-3 actually
    // renders; the FONTS.DAT tables are the verbatim transcription (font-metrics).
    const loadFontsTxd = createFsSpriteTxdLoader(fs, parseTxd);
    const textdrawNativeText = createLazyNativeTextRenderer({
      dat: FONTS_DAT,
      loadTextures: async () => {
        const txd = await loadFontsTxd('fonts');

        return txd === null ? null : (name) => txd.raster(name);
      },
      makeCanvas: (width, height) => {
        const canvas = document.createElement('canvas');
        canvas.height = height;
        canvas.width = width;

        return canvas;
      },
    });
    const textdrawImages = createTextdrawImageResolvers({
      fs,
      loadModel: async (modelId, colours) => {
        const vehicleName = mpVehicleModels.get(modelId);
        if (vehicleName !== undefined) {
          const paint = colours.color1 >= 0 && colours.color2 >= 0 ? `${colours.color1},${colours.color2}` : undefined;
          const { object } = await adapter.loadVehicle(vehicleName, paint);
          // `loadVehicle` merges the adapter-cached generic vehicle.txd textures (shared with the world) with textures
          // built fresh from the car's own TXD on EVERY call: free the car's own ones, never the generic ones
          // (resident by now: loadVehicle just made it so).
          const genericBytes = fs.get('models/generic/vehicle.txd');
          genericVehicleTextureNames ??= new Set(
            genericBytes === null ? [] : parseTxd(genericBytes).textures.map((texture) => texture.name.toLowerCase()),
          );
          const generic = genericVehicleTextureNames;

          return {
            dispose: () =>
              disposeObjectTree(object, {
                shared: (texture) => generic.has(texture.name.toLowerCase()),
                textures: true,
              }),
            object,
          };
        }
        const skinName = modelId === 0 ? config.mainCharacter : pedSkins.get(modelId);
        if (skinName === undefined) {
          return null;
        }
        const model =
          modelId === 0 && nativeCj ? await loadDefaultCjModel(fs) : await adapter.loadCharacterByModel(skinName);

        // The DFF bind pose LIES along +Y (the idle clip stands the ped up, arms down): previews show the idle pose.
        const idle =
          model.skeleton === null
            ? undefined
            : retargetedClipsOf(clips, model.bonesByName, model.skeleton.bones[0]?.name).get('idle_stance');
        const mixer = idle === undefined ? null : new AnimationMixer(model.object);
        if (mixer !== null && idle !== undefined) {
          mixer.clipAction(idle).play();
          mixer.update(0);
        }

        return {
          dispose: () => {
            mixer?.stopAllAction();
            mixer?.uncacheRoot(model.object);
            disposeLocalCharacterModel(model);
          },
          object: model.object,
        };
      },
      parseTxd,
    });

    return {
      audio,
      canEnterExit: () => game.isInputAvailable() && !destinationPlacement.isPending() && enterVehicle.canEnterExit(),
      debugActions,
      destination: destinationPlacement,
      game,
      mp,
      mpHud,
      mpVitals,
      radar,
      radarAssets: adapter,
      // peds.ide names model 0 literally "null" (the vanilla player model row) —
      // display it as CJ, the player-character convention; other unknowns fall
      // back to the panel's own "Skin <id>".
      skinName: (modelId: number) => (modelId === 0 ? 'CJ' : (pedSkins.get(modelId) ?? '')),
      textdrawImages,
      textdrawNativeText,
      touchInput,
      weaponIcon: (id) => adapter.loadWeaponIcon(id),
      weapons: weaponSystem,
    };
  })();

  return bootstrapped;
}

/** Free a despawned car's GPU buffers. Materials only — textures are shared (generic vehicle TXD). */
function disposeVehicle(object: Object3D): void {
  object.traverse((node) => {
    const mesh = node as Partial<Mesh>;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      material.forEach((entry) => entry.dispose());
    } else {
      material?.dispose();
    }
  });
}

const disposedLocalCharacterModels = new WeakSet<CharacterModel>();

/** These adapter calls create exclusive texture maps; cached world/vehicle TXDs are never passed here. */
function disposeLocalCharacterModel(model: CharacterModel): void {
  if (disposedLocalCharacterModels.has(model)) return;
  disposedLocalCharacterModels.add(model);
  if (model.object.userData.nativeCj === true) {
    disposeDefaultCjModel(model);

    return;
  }
  const textures = new Set<Texture>();
  model.object.traverse((node) => {
    const material = (node as Partial<Mesh>).material;
    for (const entry of Array.isArray(material) ? material : material ? [material] : []) {
      const map = (entry as { map?: null | Texture }).map;
      if (map) textures.add(map);
    }
  });
  disposeOwnedLocalPedModel(model);
  for (const texture of textures) texture.dispose();
}
