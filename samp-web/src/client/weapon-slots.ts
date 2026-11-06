import type { WeaponSlotEntry } from "../netcode/index.js";

/**
 * Packet 204 is a patch on open.mp's weapons_ array, not a replacement.
 * Include empty native slots so ResetPlayerWeapons and slot replacement clear
 * GetPlayerWeaponData/GetPlayerAmmo instead of retaining an old server value.
 */
export function completeWeaponSlots(
  entries: readonly WeaponSlotEntry[],
  preferredWeaponId?: number,
): WeaponSlotEntry[] {
  const slots = Array.from({ length: 13 }, (_, slot) => ({ slot, id: 0, ammo: 0 }));
  for (const entry of entries) {
    if (!Number.isInteger(entry.slot) || entry.slot < 0 || entry.slot >= slots.length ||
        !Number.isInteger(entry.id) || entry.id < 0 || entry.id > 46 ||
        !Number.isFinite(entry.ammo)) continue;
    const previous = slots[entry.slot]!;
    // The actual selected weapon must agree with packet 207 even when a caller
    // temporarily has two names for one native slot. Otherwise last grant wins.
    if (previous.id !== 0 && previous.id === preferredWeaponId && entry.id !== preferredWeaponId) continue;
    slots[entry.slot] = {
      slot: entry.slot,
      id: entry.id,
      ammo: entry.id === 0 ? 0 : Math.max(0, Math.min(0xffff, Math.trunc(entry.ammo))),
    };
  }
  return slots;
}
