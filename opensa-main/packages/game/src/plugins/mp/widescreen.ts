/**
 * Server-script widescreen (SA-MP RPC 111 TogglePlayerWidescreen). The native effect is
 * CCamera::m_bWideScreenOn, so the evidence below is read from gta-reversed-master/source/game_sa.
 *
 * Native-evidenced:
 *  - On: ProcessWideScreenOn (Camera.cpp:1425-1437) sets the screen reduction to 30 at once (no animation);
 *    off: SetWideScreenOff only flags it and the same function clears it on its next call (Camera.cpp:857-860).
 *  - Bars: CCamera::DrawBordersForWideScreen (Camera.cpp:1538-1548) fills opaque black from the top edge down to
 *    GetScreenRect().top and from GetScreenRect().bottom to the bottom edge. GetScreenRect (Camera.cpp:1720-1730):
 *    top = (H / 2) * 30 / 100 - 22 * H / 448, bottom = H - (H / 2) * 30 / 100 - 14 * H / 448 (448 =
 *    DEFAULT_SCREEN_HEIGHT, common.h:27). The two bars are NOT the same height.
 *  - HUD: CHud::Draw (Hud.cpp:334-369) skips the crosshair, player info (health/armour/weapon/money/clock),
 *    wanted stars, vehicle name, mission timers, the radar and 3D markers while it is on, and
 *    CHud::DrawAfterFade (Hud.cpp:402) skips the area (district) name. Help text, subtitles, script/big messages
 *    and the WASTED message are not gated.
 * Judgement: the web chat, dialogs, textdraws, kill feed and scoreboard are SA-MP/web layers with no native rule
 * and stay visible. Not mapped (native effects with no web counterpart here): 5:4 aspect (Draw.cpp:25),
 * pickups hidden (Pickup.cpp:179), pause menu refused (MenuManager_Input.cpp:980), idle animations and hunger
 * processing suppressed (TaskSimplePlayerOnFoot.cpp:693, PlayerInfo.cpp:342), motion-blur alpha (app_game.cpp:364).
 */

/** common.h:27 — the reference height the native pixel offsets are authored on. */
const NATIVE_SCREEN_HEIGHT = 448;
/** Camera.cpp:1434 — m_fScreenReductionPercentage while wide-screen is on. */
const SCREEN_REDUCTION_PERCENT = 30;
/** Camera.cpp:1724 / 1725 — the PS2-pixel nudges applied to the top / bottom edge. */
const TOP_NUDGE = 22;
const BOTTOM_NUDGE = 14;

/** Top bar height as a fraction of the screen height (native GetScreenRect().top / H). */
export const WIDESCREEN_TOP_BAR_FRACTION = SCREEN_REDUCTION_PERCENT / 200 - TOP_NUDGE / NATIVE_SCREEN_HEIGHT;
/** Bottom bar height as a fraction of the screen height ((H - GetScreenRect().bottom) / H). */
export const WIDESCREEN_BOTTOM_BAR_FRACTION = SCREEN_REDUCTION_PERCENT / 200 + BOTTOM_NUDGE / NATIVE_SCREEN_HEIGHT;

/** The local player's widescreen flag. Only a strict `true` turns it on; reset on disconnect/new session. */
export class WidescreenState {
  private readonly listeners = new Set<(on: boolean) => void>();
  private on = false;

  enabled(): boolean {
    return this.on;
  }

  /** Subscribe to changes (fires only when the value flips). Returns the unsubscriber. */
  onChange(cb: (on: boolean) => void): () => void {
    this.listeners.add(cb);

    return (): void => {
      this.listeners.delete(cb);
    };
  }

  reset(): void {
    this.set(false);
  }

  set(value: unknown): void {
    const next = value === true;
    if (next === this.on) return;
    this.on = next;
    for (const cb of this.listeners) cb(next);
  }
}

/** Bar heights in pixels for a viewport height; a non-finite or non-positive height yields no bars. */
export function widescreenBarHeights(viewportHeight: number): Readonly<{ bottom: number; top: number }> {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return { bottom: 0, top: 0 };

  return {
    bottom: viewportHeight * WIDESCREEN_BOTTOM_BAR_FRACTION,
    top: viewportHeight * WIDESCREEN_TOP_BAR_FRACTION,
  };
}
