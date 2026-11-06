import { weaponNameShowsHudAmmo } from '@opensa/game/weapons/non-firearm-weapons';

/**
 * Native-evidenced HUD constants and text rules, read from gta-reversed-master/source/game_sa
 * (Hud.cpp / HudColours.cpp). Anything not cited here is a labelled judgement elsewhere.
 */

/** CHudColours::CHudColours (HudColours.cpp:19-35), as CSS. */
export const HUD_COLOURS = {
  green: '#36682c',
  lightBlue: '#accbf1',
  lightGray: '#e1e1e1',
  red: '#b4191d',
} as const;

/** The same four entries as 0xRRGGBB — the native atlas renderer's colour form. */
export const HUD_COLOUR_RGB: Readonly<Record<keyof typeof HUD_COLOURS, number>> = {
  green: 0x36682c,
  lightBlue: 0xaccbf1,
  lightGray: 0xe1e1e1,
  red: 0xb4191d,
};

/**
 * weapon.dat gun rows whose clip size (column K) is 1: CHud::DrawAmmo (Hud.cpp:1401) prints just the
 * total for `ammoClip <= 1` — verified against the user's data/weapon.dat (SHOTGUN, COUNTRYRIFLE, SNIPERRIFLE,
 * GRENADE, TEARGAS, MOLOTOV, RLAUNCHER, RLAUNCHER_HS, SATCHEL_CHARGE).
 */
const SINGLE_SHOT_WEAPONS: ReadonlySet<string> = new Set([
  'COUNTRYRIFLE',
  'GRENADE',
  'MOLOTOV',
  'RLAUNCHER',
  'RLAUNCHER_HS',
  'SATCHEL_CHARGE',
  'SHOTGUN',
  'SNIPERRIFLE',
  'TEARGAS',
]);
/** Hud.cpp:1436: a reserve of 9999 or more draws no ammo at all. */
const AMMO_HIDDEN_FROM = 9999;

/**
 * CHud::DrawAmmo text (Hud.cpp:1394-1425): `reserve-clip` (the native `total` is totalAmmo - ammoInClip),
 * just the total for single-shot weapons, nothing while unarmed, for melee/gift/parachute/USE weapons
 * (knife, bat, cane, flowers, parachute, detonator, goggles) or with a 9999+ reserve.
 */
export function ammoText(weapon: { clip: number; name: null | string; reserve: number }): null | string {
  if (weapon.name === null || !Number.isFinite(weapon.clip) || !Number.isFinite(weapon.reserve)) return null;
  if (!weaponNameShowsHudAmmo(weapon.name)) return null; // melee, gifts, parachute, detonator, goggles (Hud.cpp:1440-1449)
  const clip = Math.max(0, Math.trunc(weapon.clip));
  const reserve = Math.max(0, Math.trunc(weapon.reserve));
  if (reserve >= AMMO_HIDDEN_FROM) return null;
  if (SINGLE_SHOT_WEAPONS.has(weapon.name)) return String(clip + reserve);

  return `${reserve}-${clip}`;
}

/**
 * CHud::DrawMoney (Hud.cpp:1489-1495): `$%08d` in green, or `-$%07d` in red below zero.
 * The previous HUD clamped negatives to $0; the native HUD shows the debt. `rgb` carries the same
 * colour for the native atlas renderer.
 */
export function formatMoney(total: number): { color: string; rgb: number; text: string } {
  const whole = Number.isFinite(total) ? Math.trunc(total) : 0;
  if (whole < 0) {
    return { color: HUD_COLOURS.red, rgb: HUD_COLOUR_RGB.red, text: `-$${String(-whole).padStart(7, '0')}` };
  }

  return { color: HUD_COLOURS.green, rgb: HUD_COLOUR_RGB.green, text: `$${String(whole).padStart(8, '0')}` };
}
