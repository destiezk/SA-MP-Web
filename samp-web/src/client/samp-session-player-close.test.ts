import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import {
  GivePlayerMoneyCodec,
  PACKET,
  PlayerStatsSyncCodec,
  RPC,
  SetPlayerDrunkLevelCodec,
  SetPlayerVirtualWorldCodec,
  SetPlayerWantedLevelCodec,
  SetWorldBoundsCodec,
  TogglePlayerClockCodec,
  TogglePlayerControllableCodec,
  TogglePlayerSpectatingCodec,
  ToggleWidescreenCodec,
} from "../netcode/index.js";
import { type PlayerEffect, SampSession, type SampWire, type WorldStateEvent } from "./samp-session.js";
import type { SpectateEvent } from "./session-events.js";

/**
 * RPC 40 PlayerClose is what open.mp broadcasts from `Core::resetAll()` (gmx / script reload, core_impl.hpp:1675-1688),
 * right before `Player::reset()` (player_impl.hpp:151-208) clears widescreen_, drunkLevel_, worldBounds_, virtualWorld_,
 * wantedLevel_, controllable_, money_ and spectateData_ on the server WITHOUT sending any RPC for them.
 */
const PLAYER_CLOSE = RPC.PlayerClose;
const REQUEST_SPAWN = 129;

class MockWire implements SampWire {
  sentRpcs: Array<[number, Uint8Array]> = [];
  sentPackets: Array<[number, Uint8Array]> = [];
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  sendRpc(rpcId: number, body: Uint8Array): void {
    this.sentRpcs.push([rpcId, body]);
  }
  sendPacket(packetId: number, body: Uint8Array): void {
    this.sentPackets.push([packetId, body]);
  }
  onRpc(cb: (id: number, body: Uint8Array) => void): void {
    this.rpcCbs.push(cb);
  }
  onPacket(): void {}
  incomingRpc(rpcId: number, body: Uint8Array): void {
    for (const cb of this.rpcCbs) cb(rpcId, body);
  }
  stats(): Array<{ Money: number; DrunkLevel: number }> {
    return this.sentPackets
      .filter(([id]) => id === PACKET.PlayerStatsSync)
      .map(([, body]) => PlayerStatsSyncCodec.decode!(new BitStream(body))!);
  }
}

const DEFAULT_BOUNDS = { x: 20000, y: -20000, z: 20000, w: -20000 };
const close = (wire: MockWire): void => wire.incomingRpc(PLAYER_CLOSE, new Uint8Array(0));

function fresh(): { effects: PlayerEffect[]; session: SampSession; spectate: SpectateEvent[]; states: WorldStateEvent[]; wire: MockWire } {
  const wire = new MockWire();
  const session = new SampSession(wire, { name: "webclient", token: 42 });
  const effects: PlayerEffect[] = [];
  const states: WorldStateEvent[] = [];
  const spectate: SpectateEvent[] = [];
  session.onPlayerEffect((effect) => effects.push(effect));
  session.onWorldState((state) => states.push(state));
  session.onSpectate((event) => spectate.push(event));
  return { effects, session, spectate, states, wire };
}

describe("RPC 40 PlayerClose (gamemode reload)", () => {
  describe("negative cases", () => {
    it("is a silent no-op on a session that holds only defaults", () => {
      const { effects, session, spectate, states, wire } = fresh();
      close(wire);
      assert.deepEqual([effects, states, spectate], [[], [], []]);
      assert.deepEqual(wire.sentRpcs, []);
      assert.deepEqual(wire.sentPackets, []);
      assert.equal(session.widescreen(), false);
      session.stop();
    });

    it("a second close right after the first emits nothing more", () => {
      const { effects, states, wire, session } = fresh();
      wire.incomingRpc(111, ToggleWidescreenCodec.encode!({ enable: true }).toBytes());
      wire.incomingRpc(35, SetPlayerDrunkLevelCodec.encode!({ Level: 800 }).toBytes());
      close(wire);
      const seenStates = states.length;
      const seenEffects = effects.length;
      close(wire);
      assert.equal(states.length, seenStates);
      assert.equal(effects.length, seenEffects);
      session.stop();
    });

    it("leaves what open.mp's reset() never sent an RPC for and the PlayerInit that follows re-seeds alone: the clock flag stays", () => {
      const { session, states, wire } = fresh();
      wire.incomingRpc(30, TogglePlayerClockCodec.encode!({ Toggle: true }).toBytes());
      close(wire);
      assert.equal(session.clockShown(), true);
      assert.equal(states.filter((state) => state.kind === "clock").length, 1);
      session.stop();
    });

    it("does not request a respawn when it ends a spectate (the script that toggled it is gone)", () => {
      const { session, wire } = fresh();
      wire.incomingRpc(124, TogglePlayerSpectatingCodec.encode!({ Enable: true }).toBytes());
      close(wire);
      assert.equal(wire.sentRpcs.filter(([id]) => id === REQUEST_SPAWN).length, 0);
      session.stop();
    });
  });

  describe("positive cases", () => {
    it("clears widescreen the server forgot, and a later RPC 111 works again", () => {
      const { session, states, wire } = fresh();
      wire.incomingRpc(111, ToggleWidescreenCodec.encode!({ enable: true }).toBytes());
      close(wire);
      assert.equal(session.widescreen(), false);
      assert.deepEqual(states.filter((state) => state.kind === "widescreen"), [
        { kind: "widescreen", enabled: true },
        { kind: "widescreen", enabled: false },
      ]);
      wire.incomingRpc(111, ToggleWidescreenCodec.encode!({ enable: true }).toBytes());
      assert.equal(session.widescreen(), true);
      session.stop();
    });

    it("clears the drunk level and the packet 205 echo no longer resurrects it on the server", () => {
      const { effects, session, wire } = fresh();
      wire.incomingRpc(35, SetPlayerDrunkLevelCodec.encode!({ Level: 2000 }).toBytes());
      close(wire);
      assert.equal(session.drunkLevel(), 0);
      assert.deepEqual(effects.filter((effect) => effect.kind === "drunkLevel"), [
        { kind: "drunkLevel", level: 2000 },
        { kind: "drunkLevel", level: 0 },
      ]);
      wire.incomingRpc(18, GivePlayerMoneyCodec.encode!({ Money: 7 }).toBytes());
      assert.equal(wire.stats().at(-1)?.DrunkLevel, 0);
      session.stop();
    });

    it("resets world bounds, virtual world, wanted level and the controllable freeze", () => {
      const { effects, session, states, wire } = fresh();
      wire.incomingRpc(17, SetWorldBoundsCodec.encode!({ coords: { x: 500, y: -500, z: 600, w: -600 } }).toBytes());
      wire.incomingRpc(48, SetPlayerVirtualWorldCodec.encode!({ worldId: 5 }).toBytes());
      wire.incomingRpc(133, SetPlayerWantedLevelCodec.encode!({ Level: 4 }).toBytes());
      wire.incomingRpc(15, TogglePlayerControllableCodec.encode!({ Enable: false }).toBytes());
      close(wire);
      assert.deepEqual(session.worldBounds(), DEFAULT_BOUNDS);
      assert.equal(session.virtualWorld(), 0);
      assert.equal(session.wantedLevel(), 0);
      assert.equal(session.isControllable(), true);
      assert.deepEqual(states.at(-1), { kind: "virtualWorld", worldId: 0 });
      assert.deepEqual(effects.filter((effect) => effect.kind === "controllable").at(-1), { kind: "controllable", enabled: true });
      assert.deepEqual(effects.filter((effect) => effect.kind === "wantedLevel").at(-1), { kind: "wantedLevel", level: 0 });
      session.stop();
    });

    it("zeroes the money total and tells the server so the next change does not restore the old one", () => {
      const { session, wire } = fresh();
      wire.incomingRpc(18, GivePlayerMoneyCodec.encode!({ Money: 900 }).toBytes());
      close(wire);
      assert.equal(session.money(), 0);
      assert.equal(wire.stats().at(-1)?.Money, 0);
      session.stop();
    });

    it("ends a spectate silently so the sync loop stops sending packet 212", () => {
      const { session, spectate, wire } = fresh();
      wire.incomingRpc(124, TogglePlayerSpectatingCodec.encode!({ Enable: true }).toBytes());
      close(wire);
      assert.deepEqual(session.spectatingOf(), { enabled: false, target: null });
      assert.deepEqual(spectate.at(-1), { type: "toggle", enabled: false });
      session.stop();
    });
  });
});
