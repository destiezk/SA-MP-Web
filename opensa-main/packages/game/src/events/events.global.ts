import type { LogEntry } from '../diagnostics/logger';
import type { GameState } from '../interfaces/config.interface';
import type { WorldObjectInfo } from '../interfaces/world-adapter.interface';
import type { City } from '../zones/city';

/** Typed event map for the game's {@link EventBus}. */
export interface GameEvents {
  /** Player moved into a different city (Los Santos / San Fierro / Las Venturas / Countryside). */
  city: { city: City };
  'fly-camera': { enabled: boolean };
  'game-state': { state: GameState };
  loaded: void;
  loading: { fraction: number };
  log: LogEntry;
  'map-viewer': { enabled: boolean };
  ready: void;
  select: null | WorldObjectInfo;
  /** In-game clock ticked to a new whole minute (minutes since midnight). */
  time: { minutes: number };
  /** Equipped-weapon HUD state (weapons system); `name: null` = no weapon granted. Emitted on change only. */
  'weapon-state': WeaponHudState;
  /** Player moved into a different named district (`info.zon` zone); `name` is the resolved GXT text. */
  zone: { name: string };
}

/** Equipped-weapon readout for the HUD (emitted by the weapons system on change). */
export interface WeaponHudState {
  /** Whether the player holds the aim button with a weapon in hand (crosshair). */
  aiming: boolean;
  /** Rounds left in the clip. */
  clip: number;
  /** weapon.dat name of the equipped weapon; null = nothing granted. */
  name: null | string;
  /** Whether a reload is in flight. */
  reloading: boolean;
  /** Rounds left outside the clip. */
  reserve: number;
}
