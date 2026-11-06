import type { WeaponHudState } from '@opensa/game';
import type { Game } from '@opensa/game';
import type { NativeTextRenderFn } from '@opensa/game/textdraws/native-text-render';
import type { BoardEntry } from '@samp-web/client/samp-session.js';

import { frameCount } from '@opensa/game/diagnostics/frame-stats';
import { buildScoreboardRows, type ScoreboardRow } from '@opensa/game/plugins/mp/scoreboard';
import { pricedownHudStack } from '@opensa/game/textdraws/font-stacks';
import { WARM_NATIVE_REQUEST } from '@opensa/game/textdraws/native-text-render';
import { createCanvasTextMeasurer } from '@opensa/game/textdraws/text-measure';
import { GameClock } from '@opensa/game/time/game-clock';
import { type CSSProperties, type ReactElement, useEffect, useMemo, useState } from 'react';

import { GameTextOverlay } from './game-text-overlay';
import {
  type HudClock,
  type HudGameText,
  type HudKillFeed,
  type HudVehicleName,
  type HudWanted,
  type HudWidescreen,
  useClockShown,
  useGameTextEntries,
  useKillFeedLines,
  useVehicle,
  useViewportSize,
  useWantedLevel,
  useWidescreen,
} from './hud-mp-hooks';
import { ammoText, formatMoney, HUD_COLOURS } from './hud-native';
import { hudClockRequest, hudMoneyRequest, HudNativeGlyph } from './hud-native-glyph';
import { KillFeedPanel } from './kill-feed-panel';
import { PlaceNameLabels } from './place-names-view';
import { scoreboardMaxRowsFor, ScoreboardPanel } from './scoreboard-panel';
import { type TabContext, tabContextOf } from './tab-context';
import { VitalsBars } from './vitals-bars';
import { WantedStars } from './wanted-stars';
import { WeaponIcon, type WeaponIconLoader } from './weapon-icon';
import { WidescreenBars } from './widescreen-bars';
import './native-units.css';
import './vitals.css';

export type { HudClock, HudGameText, HudKillFeed, HudVehicleName, HudWanted, HudWidescreen } from './hud-mp-hooks';

/**
 * GameText styles that make the native area name fade out while they are up: the bottom-right and white
 * middle big messages (Hud.cpp:519-522; the style numbers are `eMessageStyle`, Enums/eHud.h).
 */
const ZONE_HIDING_TEXT_STYLES: readonly number[] = [1, 2];

/** A Tab press at least this long is a scoreboard hold (not a focus-moving tap) for the Click-to-play focus drop. */
const TAB_HOLD_MS = 250;

/** Connection poll for the money readout's offline gate (a plain class — no change events). */
const MONEY_STATUS_POLL_MS = 250;

/** Poll cadence for the multiplayer vitals readout (a plain class — no change events). */
const VITALS_POLL_MS = 100;
/** WASTED fade-in/out (ms) — the overlay's CSS opacity transition. */
const WASTED_FADE_MS = 700;

/** Crosshair tick size/weight (px) — four ticks around a gap, centered on the screen. */
const CROSSHAIR_TICK = 8;
const CROSSHAIR_GAP = 5;
const CROSSHAIR_THICKNESS = 2;

/**
 * The multiplayer surface the hold-TAB panel and the money readout read
 * (`MpConnection` in the app — a structural slice, so the HUD stays decoupled
 * from the connection class).
 */
export interface HudScoreboard {
  /** Our SA-MP player id (null before the welcome burst) — flags the local row. */
  localPlayerId(): null | number;
  /** The running money total (raw; 0 while offline — the readout clamps at 0 for display). */
  moneyOf(): number;
  /** Money change push (RPC 18/20); receives the new running total. */
  onMoney(cb: (total: number) => void): () => void;
  /** Board change push (join/quit/score/colour); receives the fresh snapshot. */
  onPlayers(cb: (players: BoardEntry[]) => void): () => void;
  /** Board snapshot (remote pool + ourselves, last-known score/ping); empty while offline. */
  playersOf(): BoardEntry[];
  /** PlayerInit.ServerName for the scoreboard header (optional — the header is omitted without it). */
  serverName?(): string;
  /** Connection state — an offline Tab keeps its browser default. */
  status(): { connection: 'closed' | 'connecting' | 'online' };
}

/** The multiplayer health model surface the readout + WASTED fade poll (`MpHealth` in the app). */
export interface HudVitals {
  armour?(): number;
  breath?(): null | number;
  health(): number;
  isDead(): boolean;
}

/**
 * The HUD layer (DOM, above the canvas → unaffected by post-processing). Shows the in-game clock top-right
 * (updated on the `'time'` event, frozen while paused) and the **district name** and **vehicle name**
 * bottom-right, which fade in on entering a zone / a vehicle, hold, then fade out like the native HUD
 * (see place-names.ts). Weapons add a centered crosshair while aiming and a
 * authored weapon icon and ammo under the clock (fist while unarmed). Multiplayer vitals add health and armour
 * bars and a WASTED fade while dead, the multiplayer scoreboard overlays the board
 * while TAB is held (online only — see {@link HudScoreboard}), and the money line shows the native
 * `$%08d` total (red `-$%07d` in debt; hidden while offline). Placement follows gta-reversed's HUD
 * coordinates (see vitals.css). The M5-10 script
 * widgets sit on top: wanted stars under the bars, the GameText slots at their vanilla placements,
 * the kill feed at the right, and RPC 30 can hide the clock. Hidden in map-viewer/screenshot (fly) modes.
 */
export function Hud({
  clockShown = null,
  game,
  gameText = null,
  killFeed = null,
  nativeTextRenderer = null,
  scoreboard = null,
  vehicleName = null,
  vitals = null,
  wanted = null,
  weaponIcon = null,
  weapons = null,
  widescreen = null,
}: {
  /** RPC 30 TogglePlayerClock surface; null (offline) keeps the clock shown. */
  clockShown?: HudClock | null;
  game: Game;
  /** RPC 73 GameText surface (push + host-owned store); null hides the layer. */
  gameText?: HudGameText | null;
  /** RPC 55 kill-feed surface (resolved push + host-owned store); null hides the feed. */
  killFeed?: HudKillFeed | null;
  /** The fonts.txd atlas renderer (the textdraw layer's lazy one); null keeps GameText on the web fonts. */
  nativeTextRenderer?: NativeTextRenderFn | null;
  /**
   * The multiplayer scoreboard surface — hold TAB shows the panel while online (rows seeded from
   * the snapshot, then kept fresh by board pushes); null (offline/single-player) leaves Tab's
   * default browser behaviour untouched.
   */
  scoreboard?: HudScoreboard | null;
  /** The local player's vehicle (name shown on entering it; aircraft hide the area name); null = no surface. */
  vehicleName?: HudVehicleName | null;
  /**
   * The local player's multiplayer health (victim-side combat). Polled — the model is a plain class without
   * events; null (offline/single-player) hides both the vitals bars and the WASTED fade.
   */
  vitals?: HudVitals | null;
  /** RPC 133 wanted-level surface; null (offline) shows no stars. */
  wanted?: HudWanted | null;
  weaponIcon?: null | WeaponIconLoader;
  /**
   * The weapon system — seeds the readout on mount (it lands in the same batched render as `game`);
   * `'weapon-state'` keeps it live afterwards (that event only fires on CHANGE).
   */
  weapons?: null | { hudState(): WeaponHudState };
  /**
   * RPC 111 TogglePlayerWidescreen surface; null (offline) keeps the HUD. While on, the black bars show and
   * the native-gated HUD (clock, weapon, vitals, money, stars, crosshair, district name) is hidden.
   */
  widescreen?: HudWidescreen | null;
}): null | ReactElement {
  frameCount('hud.render');
  const [minutes, setMinutes] = useState(() => game.getTime());
  const [zone, setZone] = useState(() => game.getZone());
  const [weapon, setWeapon] = useState<null | WeaponHudState>(() => weapons?.hudState() ?? null);
  const [mapViewer, setMapViewer] = useState(false);
  const [flyCamera, setFlyCamera] = useState(false);
  const [hp, setHp] = useState(100);
  const [armour, setArmour] = useState(0);
  const [breath, setBreath] = useState<null | number>(null);
  const [dead, setDead] = useState(false);
  const [wastedShown, setWastedShown] = useState(false); // flips a frame after mount → the CSS fade runs
  const [scoreRows, setScoreRows] = useState<ScoreboardRow[]>([]);
  const [scoreShown, setScoreShown] = useState(false);
  const [scoreMaxRows, setScoreMaxRows] = useState(() => scoreboardMaxRowsFor(window.innerHeight));
  const [moneyTotal, setMoneyTotal] = useState(0);
  const [serverName, setServerName] = useState('');
  const [mpOnline, setMpOnline] = useState(false);
  const vehicle = useVehicle(vehicleName);
  const gameTextEntries = useGameTextEntries(gameText);
  const killFeedLines = useKillFeedLines(killFeed);
  const wantedLevel = useWantedLevel(wanted);
  const clockVisible = useClockShown(clockShown);
  const viewport = useViewportSize();
  const textMeasurer = useMemo(() => createCanvasTextMeasurer(), []);
  const wide = useWidescreen(widescreen);
  // The warmed-renderer pattern (textdraw-overlay.tsx): the lazy renderer's first call kicks its atlas
  // load, whose progress emit must not land during a render pass — warm it in this effect instead and
  // keep every HUD line on the web font until armed. The drawn pixels never change.
  const [nativeArmed, setNativeArmed] = useState(false);
  useEffect(() => {
    if (nativeTextRenderer === null) {
      return;
    }
    nativeTextRenderer(WARM_NATIVE_REQUEST);
    setNativeArmed(true);
  }, [nativeTextRenderer]);

  useEffect(() => {
    const offTime = game.events.on('time', (e) => setMinutes(e.minutes));
    const offZone = game.events.on('zone', (e) => setZone(e.name));
    const offMap = game.events.on('map-viewer', (e) => setMapViewer(e.enabled));
    const offFly = game.events.on('fly-camera', (e) => setFlyCamera(e.enabled));
    const offWeapon = game.events.on('weapon-state', (state) => setWeapon(state.name === null ? null : state));

    return (): void => {
      offTime();
      offZone();
      offMap();
      offFly();
      offWeapon();
    };
  }, [game]);

  // Multiplayer vitals: poll the health model (no events), and run the WASTED fade — the overlay
  // mounts transparent and flips opaque a frame later so the CSS transition animates it in.
  useEffect(() => {
    if (vitals === null) {
      setHp(100);
      setArmour(0);
      setBreath(null);
      setDead(false);
      setWastedShown(false);

      return;
    }
    const poll = window.setInterval(() => {
      setHp(vitals.health());
      setArmour(vitals.armour?.() ?? 0);
      setBreath(vitals.breath?.() ?? null);
      setDead(vitals.isDead());
    }, VITALS_POLL_MS);

    return (): void => window.clearInterval(poll);
  }, [vitals]);

  useEffect(() => {
    if (!dead) {
      setWastedShown(false);

      return;
    }
    const frame = requestAnimationFrame(() => setWastedShown(true));

    return (): void => cancelAnimationFrame(frame);
  }, [dead]);

  // Hold-TAB scoreboard (GTA-style): while the multiplayer session is online, keydown Tab reveals
  // the panel (seeded from the players snapshot) and keyup hides it. Offline, Tab keeps its default
  // browser behaviour (never prevented); so does Tab under the pause menu and the "Click to play"
  // prompt (see tab-context.ts), so keyboard users can reach those buttons. The multiplayer inputs
  // and the class/dialog hosts stop their keyup before it bubbles to window, so the hide listener
  // runs in the CAPTURE phase, and a window blur / hidden tab also hides the board (a Tab released
  // while focus was elsewhere would otherwise leave it stuck open).
  useEffect(() => {
    if (scoreboard === null) {
      return;
    }
    const board = scoreboard; // captured so the narrowing holds inside the listeners below
    let heldIn: null | { at: number; context: TabContext } = null;
    function hide(): void {
      setScoreShown(false);
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (!isTabKey(event) || board.status().connection !== 'online') {
        return;
      }
      const context = tabContextOf(document);
      if (context === 'paused') {
        return;
      }
      if (context === 'playing') {
        event.preventDefault();
      }
      if (!event.repeat) {
        heldIn = { at: Date.now(), context };
      }
      if (event.repeat) {
        return; // auto-repeat must not re-sort and re-render the whole board ~30x/s
      }
      setScoreRows(buildScoreboardRows(board.playersOf(), board.localPlayerId()));
      setServerName(board.serverName?.() ?? '');
      setScoreMaxRows(scoreboardMaxRowsFor(window.innerHeight));
      setScoreShown(true);
    }
    function onKeyUp(event: KeyboardEvent): void {
      if (!isTabKey(event)) {
        return;
      }
      hide();
      // A HOLD at the Click-to-play prompt was a scoreboard peek, but Tab kept its default and focused a control:
      // drop that focus so the next T / Space / Enter is not swallowed by the button. A quick tap keeps it, so
      // keyboard users can still Tab onto the button and press Enter.
      if (heldIn?.context === 'capture-prompt' && Date.now() - heldIn.at >= TAB_HOLD_MS) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body) {
          active.blur();
        }
      }
      heldIn = null;
    }
    function onVisibilityChange(): void {
      if (document.hidden) {
        hide();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [scoreboard]);

  // While the board is held, board pushes (join/quit/score/colour — scores land every ~3 s) refresh the rows.
  useEffect(() => {
    if (scoreboard === null || !scoreShown) {
      return;
    }

    return scoreboard.onPlayers((players) => setScoreRows(buildScoreboardRows(players, scoreboard.localPlayerId())));
  }, [scoreboard, scoreShown]);

  // GTA money readout (RPC 18 GivePlayerMoney / RPC 20 ResetPlayerMoney): the native HUD keeps the total on
  // screen permanently with no flash on change: CHud::ReInitialise starts the score, wanted, weapon and
  // energy-lost fade states at 5 = "no fade" (Hud.cpp:140-151), which DrawFadeState draws at alpha 255
  // (Hud.cpp:828-927). Only an unreversed caller (DrawPlayerInfo, scripts) could start a fade, and no
  // SA-MP RPC does. So just mirror the running total; the line itself is gated on being online below.
  useEffect(() => {
    if (scoreboard === null) {
      setMoneyTotal(0);

      return;
    }
    setMoneyTotal(scoreboard.moneyOf()); // catch up if a change landed before this effect ran

    return scoreboard.onMoney(setMoneyTotal);
  }, [scoreboard]);

  // Hidden when offline: money events only arrive while connected, but a disconnect mid-flash
  // must drop the readout too — poll the connection state (a plain class, no change events).
  useEffect(() => {
    if (scoreboard === null) {
      setMpOnline(false);

      return;
    }
    const poll = window.setInterval(
      () => setMpOnline(scoreboard.status().connection === 'online'),
      MONEY_STATUS_POLL_MS,
    );

    return (): void => window.clearInterval(poll);
  }, [scoreboard]);

  if (mapViewer || flyCamera) {
    return null;
  }

  const { clock, zone: zoneStyle } = game.getConfig().hud;
  const { hud: fonts } = game.getConfig().fonts;
  // Outlined HUD text; positions and sizes come from vitals.css (native units). Judgement: the outline
  // width/colour stay the configured clock border, native uses CFont edge 2 (Hud.cpp:1473).
  const outline: CSSProperties = {
    fontFamily: `'${fonts.clock}', sans-serif`,
    WebkitTextStrokeColor: clock.borderColor,
    WebkitTextStrokeWidth: `${clock.borderWidth}px`,
  };
  const clockCss: CSSProperties = { ...outline, color: HUD_COLOURS.lightGray };
  const money = formatMoney(moneyTotal);
  const moneyCss: CSSProperties = { ...outline, color: money.color };
  // Native atlas glyphs for the two permanently-up HUD lines. Every null answer — the renderer not
  // armed (yet), the atlas failed, a glyph this install's fonts lack — keeps the web-font element.
  const nativeText = nativeArmed ? nativeTextRenderer : null;
  const clockGlyphs =
    !wide && clockVisible && nativeText !== null
      ? nativeText(hudClockRequest(GameClock.format(minutes), viewport))
      : null;
  const moneyGlyphs =
    !wide && scoreboard !== null && mpOnline && nativeText !== null
      ? nativeText(hudMoneyRequest(money, viewport))
      : null;
  const ammo = weapon === null ? null : ammoText(weapon);
  const starsCss: CSSProperties = {
    ...outline,
    color: HUD_COLOURS.lightGray,
    fontSize: Math.max(20, Math.round(clock.fontSize / 2)),
  };
  // WASTED fade: the whole viewport dims while the local player is dead (until the respawn).
  const wastedCss: CSSProperties = {
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.65)',
    display: 'flex',
    inset: 0,
    justifyContent: 'center',
    opacity: wastedShown ? 1 : 0,
    pointerEvents: 'none',
    position: 'absolute',
    transition: `opacity ${WASTED_FADE_MS}ms ease`,
  };
  const wastedTextCss: CSSProperties = {
    color: '#a8241d',
    fontFamily: `'${fonts.zone}', sans-serif`,
    fontSize: Math.round(clock.fontSize * 1.6),
    letterSpacing: '0.08em',
    lineHeight: 1,
    userSelect: 'none',
    WebkitTextStrokeColor: clock.borderColor,
    WebkitTextStrokeWidth: `${Math.max(1, clock.borderWidth)}px`,
  };
  // Area and vehicle names (native positions in place-names.css): the configured zone font and black edge,
  // native edge 2 (Hud.cpp:528, 1333).
  const placeCss: CSSProperties = {
    fontFamily: pricedownHudStack(fonts.zone),
    WebkitTextStrokeColor: zoneStyle.borderColor,
    WebkitTextStrokeWidth: `${zoneStyle.borderWidth}px`,
  };
  const messageUp = gameTextEntries.some((entry) => ZONE_HIDING_TEXT_STYLES.includes(entry.style));

  return (
    <>
      {wide && <WidescreenBars />}
      {!wide && clockVisible && (
        <div className="sa-hud-clock" style={clockCss}>
          {clockGlyphs === null ? GameClock.format(minutes) : <HudNativeGlyph glyphs={clockGlyphs} />}
        </div>
      )}
      {!wide && weapons && (
        <div className="sa-hud-weapon" data-reloading={weapon?.reloading ?? false} title={weapon?.name ?? 'UNARMED'}>
          <WeaponIcon load={weaponIcon} name={weapon?.name ?? null} />
          {ammo !== null && (
            <span className="sa-hud-ammo" style={outline}>
              {ammo}
            </span>
          )}
        </div>
      )}
      {!wide && vitals !== null && mpOnline && (
        <div className="sa-hud-vitals">
          <VitalsBars armour={armour} breath={breath} health={hp} />
        </div>
      )}
      {!wide && scoreboard !== null && mpOnline && (
        <div className="sa-hud-money" data-testid="hud-money" style={moneyCss}>
          {moneyGlyphs === null ? money.text : <HudNativeGlyph glyphs={moneyGlyphs} />}
        </div>
      )}
      {!wide && <WantedStars className="sa-hud-stars" level={wantedLevel} style={starsCss} />}
      <GameTextOverlay
        entries={gameTextEntries}
        fonts={fonts}
        measure={textMeasurer}
        nativeTextRenderer={nativeTextRenderer}
        viewport={viewport}
      />
      <KillFeedPanel lines={killFeedLines} />
      {!wide && weapon?.aiming && <Crosshair />}
      <PlaceNameLabels
        aircraft={vehicle?.aircraft ?? false}
        hidden={wide}
        messageUp={messageUp}
        nativeText={nativeText}
        outline={placeCss}
        vehicle={vehicle?.name ?? null}
        viewport={viewport}
        zone={zone}
      />
      {scoreboard !== null && scoreShown && (
        <ScoreboardPanel entries={scoreRows} maxRows={scoreMaxRows} serverName={serverName} />
      )}
      {dead && (
        <div style={wastedCss}>
          <span style={wastedTextCss}>WASTED</span>
        </div>
      )}
    </>
  );
}

/** Centered aiming crosshair: four ticks around a gap (screen center = the shot ray). */
function Crosshair(): ReactElement {
  const tick: CSSProperties = {
    background: 'rgba(255,255,255,0.9)',
    boxShadow: '0 0 2px #000',
    position: 'absolute',
  };

  return (
    <div
      data-testid="hud-crosshair"
      style={{
        height: CROSSHAIR_TICK * 2 + CROSSHAIR_GAP * 2,
        left: '50%',
        pointerEvents: 'none',
        position: 'absolute',
        top: '50%',
        transform: 'translate(-50%, -50%)',
        userSelect: 'none',
        width: CROSSHAIR_TICK * 2 + CROSSHAIR_GAP * 2,
      }}
    >
      <div
        style={{
          ...tick,
          height: CROSSHAIR_THICKNESS,
          left: 0,
          top: CROSSHAIR_TICK + CROSSHAIR_GAP,
          width: CROSSHAIR_TICK,
        }}
      />
      <div
        style={{
          ...tick,
          height: CROSSHAIR_THICKNESS,
          right: 0,
          top: CROSSHAIR_TICK + CROSSHAIR_GAP,
          width: CROSSHAIR_TICK,
        }}
      />
      <div
        style={{
          ...tick,
          height: CROSSHAIR_TICK,
          left: CROSSHAIR_TICK + CROSSHAIR_GAP,
          top: 0,
          width: CROSSHAIR_THICKNESS,
        }}
      />
      <div
        style={{
          ...tick,
          bottom: 0,
          left: CROSSHAIR_TICK + CROSSHAIR_GAP,
          width: CROSSHAIR_THICKNESS,
        }}
      />
    </div>
  );
}

/** Tab on either axis — `key` for real presses, `code` for synthetic events dispatched without it. */
function isTabKey(event: KeyboardEvent): boolean {
  return event.key === 'Tab' || event.code === 'Tab';
}
