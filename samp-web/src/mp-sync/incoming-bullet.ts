/**
 * SERVER -> CLIENT bullet sync (packet 206 relay) parser + the pure local
 * health model that consumes it.
 *
 * When a shooter's bullet sync is accepted, the server re-broadcasts it to
 * everyone streamed in EXCEPT the shooter (player_pool.hpp
 * PlayerBulletSyncHandler -> broadcastToStreamed), prefixing the shooter's id:
 *
 *   [u16 PlayerID=shooter]                          (packet id byte stripped by the wire)
 *   u8 HitType, u16 HitID, vec3 Origin, vec3 HitPos, vec3 Offset, u8 WeaponID
 *
 * This is the exact inverse of `PlayerBulletSyncCodec.encode` in
 * src/netcode/core.ts (which writes the same body behind the packet id byte)
 * — that encode is the byte-verified oracle for the tests.
 *
 * Damage is decided by the VICTIM in SA-MP (lag compensation): the vanilla
 * client ray-tests the incoming shot itself, applies the weapon's damage to
 * its own health, reports the reduced health in its foot sync, and sends RPC
 * 53 OnPlayerDeath when it reaches 0. Server hitType/hitId routing is not proof
 * of an actual geometric hit: the game must validate the incoming geometry and
 * timing before applying damage. `LocalVitals` only holds bounded health and
 * does not perform those game-side checks.
 */
import type { PlayerBulletSync } from "../netcode/core.js";
import { BitStream } from "../netcode/bitstream.js";

/** One relayed shot (PlayerID = the shooter). */
export type IncomingBulletSync = PlayerBulletSync;

/**
 * Parse a server->client bullet-sync body (`[u16 shooterId][...]`, packet id
 * byte already stripped). Returns null on malformed/short input.
 */
export function parseIncomingBulletSync(body: Uint8Array): IncomingBulletSync | null {
  const bs = BitStream.wrap(body);
  const PlayerID = bs.readU16();
  const HitType = bs.readU8();
  const HitID = bs.readU16();
  const Origin = bs.readVec3();
  const HitPos = bs.readVec3();
  const Offset = bs.readVec3();
  const WeaponID = bs.readU8();
  if (
    PlayerID === null || HitType === null || HitID === null || Origin === null ||
    HitPos === null || Offset === null || WeaponID === null
  ) {
    return null;
  }
  return { PlayerID, HitType, HitID, Origin, HitPos, Offset, WeaponID };
}

/**
 * Pure local health model (the "victim decides" half of SA-MP combat):
 * starts at `max` (100), subtracts per-hit damage until 0, latches dead,
 * resets on respawn. Damage VALUES come from the caller — weapon.dat damage
 * x 0.33 in SA-MP (colt45 25 -> 8.25); see the SA-MP id table below.
 */
export class LocalVitals {
  private current: number;
  private dead = false;

  constructor(readonly max = 100) {
    this.current = max;
  }

  /** Current health (0..max). */
  health(): number {
    return this.current;
  }

  /** Whether the last hit reached 0 (until {@link reset}). */
  isDead(): boolean {
    return this.dead;
  }

  /** Apply one hit; negative/NaN amounts are ignored. Returns the damage applied. */
  hit(damage: number): number {
    if (this.dead || !Number.isFinite(damage) || damage <= 0) {
      return 0;
    }
    const applied = Math.min(damage, this.current);
    this.current -= applied;
    if (this.current <= 0) {
      this.current = 0;
      this.dead = true;
    }
    return applied;
  }

  /** Respawn: back to full health. */
  reset(): void {
    this.current = this.max;
    this.dead = false;
  }
}

/**
 * Default SA-MP body damage per weapon id (weapon.dat damage x 0.33 — the
 * well-known 0.3.7 values; the browser client derives the same table from the
 * real weapon.dat via OpenSA's weapon-info instead of hardcoding it).
 */
export const SAMP_WEAPON_DAMAGE: Readonly<Record<number, number>> = {
  22: 8.25, // Colt 45   (weapon.dat 25 x 0.33)
  23: 13.2, // Silenced  (40 x 0.33)
  24: 46.2, // Deagle    (140 x 0.33)
  29: 8.25, // MP5       (25 x 0.33)
};
