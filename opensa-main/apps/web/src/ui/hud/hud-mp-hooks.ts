import type { GameTextEntry, GameTextStore } from '@opensa/game/plugins/mp/game-text';
import type { KillFeedLine, KillFeedPush, KillFeedStore } from '@opensa/game/plugins/mp/kill-feed';
import type { SendGameText } from '@samp-web/netcode/index.js';

import { useEffect, useState } from 'react';

import type { HudVehicle } from './vehicle-hud-info';

/**
 * The multiplayer surfaces the M5-10 HUD widgets consume — structural slices
 * (like `HudScoreboard`) so the HUD stays decoupled from the connection class.
 * The host keeps each prop object stable (`useMemo`): a new object re-subscribes.
 */

/** RPC 30 TogglePlayerClock. */
export interface HudClock {
  clockShownOf(): boolean;
  onClock(cb: (shown: boolean) => void): () => void;
}

/** RPC 73 game text: the push plus the host-owned store the HUD relays into. */
export interface HudGameText {
  /** Game-text push (RPC 73 SendGameText verbatim). */
  onGameText(cb: (event: SendGameText) => void): () => void;
  /** The host-owned store (the host clears it on disconnect). */
  store: GameTextStore;
}

/** RPC 55 kill feed: the push already resolved to names/colours, plus the host-owned store. */
export interface HudKillFeed {
  /** Death-message push with `KillerID`/`PlayerID` resolved to names and CSS colours. */
  onDeathMessage(cb: (line: KillFeedPush) => void): () => void;
  /** The host-owned store (the host clears it on disconnect). */
  store: KillFeedStore;
}

/** The vehicle the local player is in: a plain host closure (no change events), so the HUD polls it. */
export interface HudVehicleName {
  current(): HudVehicle | null;
}

/** RPC 133 wanted level (0-6). */
export interface HudWanted {
  onWantedLevel(cb: (level: number) => void): () => void;
  wantedLevelOf(): number;
}

/** RPC 111 TogglePlayerWidescreen (`WidescreenState` satisfies this). */
export interface HudWidescreen {
  enabled(): boolean;
  onChange(cb: (on: boolean) => void): () => void;
}

/** Poll cadence for {@link HudVehicleName}. */
const VEHICLE_POLL_MS = 100;

/** The slice of `GameTextStore` / `KillFeedStore` the timed mirror needs. */
interface TimedStore<Entry> {
  msUntilNextExpiry(): null | number;
  visible(): Entry[];
}

/** Whether the clock is shown (RPC 30; true by default and while offline). */
export function useClockShown(clock: HudClock | null): boolean {
  const [shown, setShown] = useState(true);

  useEffect(() => {
    if (clock === null) {
      setShown(true);

      return;
    }
    setShown(clock.clockShownOf());

    return clock.onClock(setShown);
  }, [clock]);

  return shown;
}

/** The live game-text entries (RPC 73 relayed into the store; expiry-timed). */
export function useGameTextEntries(gameText: HudGameText | null): GameTextEntry[] {
  return useTimedStore<HudGameText, GameTextEntry>(gameText, subscribeGameText);
}

/** The live kill-feed lines (RPC 55 relayed into the store; age-out timed). */
export function useKillFeedLines(killFeed: HudKillFeed | null): KillFeedLine[] {
  return useTimedStore<HudKillFeed, KillFeedLine>(killFeed, subscribeKillFeed);
}

/** The local player's vehicle (null on foot, offline, or without a surface); the state only changes with its fields. */
export function useVehicle(source: HudVehicleName | null): HudVehicle | null {
  const [vehicle, setVehicle] = useState<HudVehicle | null>(null);

  useEffect(() => {
    if (source === null) {
      setVehicle(null);

      return;
    }
    const read = (): void => {
      const next = source.current();
      setVehicle((shown) =>
        next === null || shown === null || next.name !== shown.name || next.aircraft !== shown.aircraft ? next : shown,
      );
    };
    read();
    const poll = window.setInterval(read, VEHICLE_POLL_MS);

    return (): void => window.clearInterval(poll);
  }, [source]);

  return vehicle;
}

/** The window size in CSS px, kept current on resize (the GameText slots are sized in screen px). */
export function useViewportSize(): { height: number; width: number } {
  const [size, setSize] = useState(() => ({ height: window.innerHeight, width: window.innerWidth }));

  useEffect(() => {
    const onResize = (): void => {
      setSize((shown) =>
        shown.height === window.innerHeight && shown.width === window.innerWidth
          ? shown
          : { height: window.innerHeight, width: window.innerWidth },
      );
    };
    onResize();
    window.addEventListener('resize', onResize);

    return (): void => window.removeEventListener('resize', onResize);
  }, []);

  return size;
}

/** The current wanted level (0 while offline). */
export function useWantedLevel(wanted: HudWanted | null): number {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (wanted === null) {
      setLevel(0);

      return;
    }
    setLevel(wanted.wantedLevelOf());

    return wanted.onWantedLevel(setLevel);
  }, [wanted]);

  return level;
}

/** Whether script widescreen is on (RPC 111; false by default and while offline). */
export function useWidescreen(widescreen: HudWidescreen | null): boolean {
  const [on, setOn] = useState(false);

  useEffect(() => {
    if (widescreen === null) {
      setOn(false);

      return;
    }
    setOn(widescreen.enabled());

    return widescreen.onChange(setOn);
  }, [widescreen]);

  return on;
}

function subscribeGameText(gameText: HudGameText, refresh: () => void): () => void {
  return gameText.onGameText((event) => {
    gameText.store.show(event);
    refresh();
  });
}

function subscribeKillFeed(killFeed: HudKillFeed, refresh: () => void): () => void {
  return killFeed.onDeathMessage((line) => {
    killFeed.store.push(line);
    refresh();
  });
}

/**
 * Mirror a timed store into React state: `subscribe` relays each push into
 * the store and calls `refresh`; a timer armed at the soonest expiry drops
 * entries on time without polling.
 */
function useTimedStore<Surface extends { store: TimedStore<Entry> }, Entry>(
  surface: null | Surface,
  subscribe: (surface: Surface, refresh: () => void) => () => void,
): Entry[] {
  const [entries, setEntries] = useState<Entry[]>([]);

  useEffect(() => {
    if (surface === null) {
      setEntries([]);

      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = (): void => {
      clearTimeout(timer);
      setEntries(surface.store.visible());
      const delay = surface.store.msUntilNextExpiry();
      if (delay !== null) {
        timer = setTimeout(refresh, Math.max(0, delay));
      }
    };
    refresh(); // catch up on what landed before this effect ran
    const off = subscribe(surface, refresh);

    return (): void => {
      off();
      clearTimeout(timer);
    };
  }, [surface, subscribe]);

  return entries;
}
