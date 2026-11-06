import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BitStream } from "../netcode/bitstream.js";
import { PlayerWeaponsUpdateCodec } from "../netcode/index.js";
import { encodeWeaponsUpdate } from "./samp-session.js";
import { completeWeaponSlots } from "./weapon-slots.js";

describe("completeWeaponSlots", () => {
  describe("negative cases", () => {
    it("rejects invalid slots and IDs and bounds native uint16 ammunition", () => {
      const slots = completeWeaponSlots([
        { slot: -1, id: 22, ammo: 100 },
        { slot: 13, id: 22, ammo: 100 },
        { slot: 1.5, id: 22, ammo: 100 },
        { slot: 2, id: 256, ammo: 100 },
        { slot: 3, id: 25, ammo: Number.NaN },
        { slot: 5, id: 31, ammo: 100000 },
        { slot: 6, id: 34, ammo: -100 },
      ]);
      assert.equal(slots.length, 13);
      assert.deepEqual(slots[2], { slot: 2, id: 0, ammo: 0 });
      assert.deepEqual(slots[3], { slot: 3, id: 0, ammo: 0 });
      assert.deepEqual(slots[5], { slot: 5, id: 31, ammo: 65535 });
      assert.deepEqual(slots[6], { slot: 6, id: 34, ammo: 0 });
    });
  });

  describe("positive cases", () => {
    it("clears stale server slots through the actual packet 204 decoder", () => {
      // player_pool.hpp's handler patches only entries received; it never
      // clears omitted slots. Model that independently of the helper.
      const server = Array.from({ length: 13 }, (_, slot) => ({ slot, id: 24, ammo: 99 }));
      const packet = encodeWeaponsUpdate({
        targetPlayer: 0xffff,
        targetActor: 0xffff,
        slots: completeWeaponSlots([{ slot: 5, id: 31, ammo: 200 }]),
      });
      const decoded = PlayerWeaponsUpdateCodec.decode!(new BitStream(packet))!;
      assert.equal(packet.length, 56);
      for (const entry of decoded.WeaponData) server[entry.slot] = entry;
      assert.deepEqual(server[5], { slot: 5, id: 31, ammo: 200 });
      assert.equal(server.filter((entry) => entry.id !== 0).length, 1);
      const empty = completeWeaponSlots([]);
      for (const entry of empty) server[entry.slot] = entry;
      assert.ok(server.every((entry) => entry.id === 0 && entry.ammo === 0));
    });

    it("chooses the equipped ID over another weapon in its slot, in either order", () => {
      const pistol = { slot: 2, id: 22, ammo: 100 };
      const deagle = { slot: 2, id: 24, ammo: 40 };
      assert.deepEqual(completeWeaponSlots([pistol, deagle], 22)[2], pistol);
      assert.deepEqual(completeWeaponSlots([deagle, pistol], 22)[2], pistol);
      assert.deepEqual(completeWeaponSlots([pistol, deagle])[2], deagle);
      assert.deepEqual(completeWeaponSlots([pistol], 0)[2], pistol, "holster retains ammunition");
      assert.deepEqual(pistol, { slot: 2, id: 22, ammo: 100 });
    });
  });
});
