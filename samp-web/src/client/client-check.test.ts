import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import { RPC } from "../netcode/ids.js";
import {
  CLIENT_CHECK_TYPE,
  decideClientCheck,
  decodeClientCheckChallenge,
  encodeClientCheckReply,
  handleClientCheckBody,
  honestTimingReply,
} from "./client-check.js";
import { SampSession, type SampSessionConfig, type SampWire } from "./samp-session.js";

/**
 * RPC 103 ClientCheck — honest-answer policy (roadmap 5.2).
 * Wire layouts: open.mp Shared/NetCode/core.hpp:1530-1545 (challenge write =
 * u8 Type, u32 Address, u16 Offset, u16 Count; reply read = u8 Type,
 * u32 Address, u8 Results). Vanilla answer semantics per check type:
 * SA-MP-main saco/net/netrpc.cpp:915-1043 (guard netrpc.cpp:944, checksum
 * netrpc.cpp:100, timing probe 0x48 at netrpc.cpp:1041-1042).
 */

/** Byte-exact challenge fixture: type 0x46, address 400 (a model id), offset 16, count 16. */
const MODEL_INFO_CHALLENGE = Uint8Array.of(0x46, 0x90, 0x01, 0x00, 0x00, 0x10, 0x00, 0x10, 0x00);

/** Byte-exact challenge fixture: the timing probe 0x48 (address is ignored by the vanilla handler). */
const TIMING_CHALLENGE = Uint8Array.of(0x48, 0x01, 0x00, 0x00, 0x00, 0x04, 0x00, 0x08, 0x00);

/** Recording mock wire: captures outgoing traffic, lets tests inject incoming. */
class MockWire implements SampWire {
  sentRpcs: Array<[number, Uint8Array]> = [];
  sentPackets: Array<[number, Uint8Array]> = [];
  private rpcCbs: Array<(id: number, body: Uint8Array) => void> = [];
  private packetCbs: Array<(id: number, body: Uint8Array) => void> = [];

  sendRpc(rpcId: number, body: Uint8Array): void {
    this.sentRpcs.push([rpcId, body]);
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    this.sentPackets.push([packetId, body]);
  }

  onRpc(cb: (id: number, body: Uint8Array) => void): void {
    this.rpcCbs.push(cb);
  }

  onPacket(cb: (id: number, body: Uint8Array) => void): void {
    this.packetCbs.push(cb);
  }

  incomingRpc(rpcId: number, body: Uint8Array): void {
    for (const cb of this.rpcCbs) cb(rpcId, body);
  }

  sentRpcsOf(id: number): Array<Uint8Array> {
    return this.sentRpcs.filter(([rpcId]) => rpcId === id).map(([, body]) => body);
  }
}

/** A session wired to a fake clock the test advances (the loopClock seam also feeds the 0x48 uptime). */
function sessionAtClock(): { now: () => number; session: SampSession; wire: MockWire; setNow: (ms: number) => void } {
  let nowMs = 1_000;
  const wire = new MockWire();
  const config: SampSessionConfig = { name: "webclient", token: 42, loopClock: () => nowMs };
  const session = new SampSession(wire, config);
  return { now: () => nowMs, session, wire, setNow: (ms: number) => (nowMs = ms) };
}

describe("decodeClientCheckChallenge", () => {
  describe("negative cases", () => {
    it("returns null for every truncated body shorter than 9 bytes", () => {
      for (let len = 0; len < 9; len++) {
        assert.equal(decodeClientCheckChallenge(new Uint8Array(len)), null, `length ${len}`);
      }
    });

    it("returns null for the empty body", () => {
      assert.equal(decodeClientCheckChallenge(new Uint8Array(0)), null);
    });
  });

  describe("positive cases", () => {
    it("decodes the byte-exact model-info challenge fixture (u8, u32 LE, u16 LE, u16 LE)", () => {
      assert.deepEqual(decodeClientCheckChallenge(MODEL_INFO_CHALLENGE), {
        type: 0x46,
        address: 400,
        offset: 16,
        count: 16,
      });
    });

    it("decodes the byte-exact timing-probe challenge fixture", () => {
      assert.deepEqual(decodeClientCheckChallenge(TIMING_CHALLENGE), {
        type: 0x48,
        address: 1,
        offset: 4,
        count: 8,
      });
    });

    it("decodes a challenge with high address bytes (absolute-memory check)", () => {
      // type 5, address 0x00856E00 (the top of the vanilla gta_sa.exe window), offset 0, count 256.
      const body = Uint8Array.of(0x05, 0x00, 0x6e, 0x85, 0x00, 0x00, 0x00, 0x00, 0x01);
      assert.deepEqual(decodeClientCheckChallenge(body), { type: 5, address: 0x856e00, offset: 0, count: 256 });
    });
  });
});

describe("decideClientCheck", () => {
  describe("negative cases", () => {
    it("ignores a challenge whose offset exceeds the vanilla 256 guard, even for 0x48", () => {
      const decision = decideClientCheck({ type: 0x48, address: 0, offset: 257, count: 8 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "vanilla-guard" });
    });

    it("ignores a challenge whose count exceeds the vanilla 256 guard", () => {
      const decision = decideClientCheck({ type: CLIENT_CHECK_TYPE.ModelInfo, address: 400, offset: 0, count: 257 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "vanilla-guard" });
    });

    it("ignores a challenge whose count is below the vanilla minimum of 2", () => {
      const decision = decideClientCheck({ type: CLIENT_CHECK_TYPE.Timing, address: 0, offset: 4, count: 1 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "vanilla-guard" });
    });

    it("never fabricates the samp.dll-relative checksum (0x45)", () => {
      const decision = decideClientCheck({ type: 0x45, address: 0x1000, offset: 0, count: 16 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "native-memory" });
    });

    it("never fabricates the model-info checksum (0x46)", () => {
      const decision = decideClientCheck({ type: 0x46, address: 400, offset: 16, count: 16 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "native-memory" });
    });

    it("never fabricates the model-load checksum (0x47)", () => {
      const decision = decideClientCheck({ type: 0x47, address: 400, offset: 16, count: 16 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "native-memory" });
    });

    it("never fabricates the running-process memory checksum (type 5)", () => {
      const decision = decideClientCheck({ type: 5, address: 0x400000, offset: 0, count: 16 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "native-memory" });
    });

    it("never fabricates the native entity dwPhysFlags answer (type 2)", () => {
      const decision = decideClientCheck({ type: 2, address: 0, offset: 4, count: 8 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "entity-flags" });
    });

    it("stays silent for an unknown check type like the vanilla fall-through", () => {
      const decision = decideClientCheck({ type: 0x99, address: 0, offset: 4, count: 8 }, 100);
      assert.deepEqual(decision, { action: "ignore", reason: "unknown-type" });
    });
  });

  describe("positive cases", () => {
    it("answers the timing probe with the masked-and-tagged uptime", () => {
      const decision = decideClientCheck({ type: 0x48, address: 1, offset: 4, count: 8 }, 0x12345678);
      assert.deepEqual(decision, {
        action: "reply",
        reply: { type: 0x48, address: 0x32345678, results: 0 },
      });
    });

    it("answers the timing probe at zero uptime with the bare 0x30000000 tag", () => {
      const decision = decideClientCheck({ type: 0x48, address: 1, offset: 4, count: 8 }, 0);
      assert.deepEqual(decision, { action: "reply", reply: { type: 0x48, address: 0x30000000, results: 0 } });
    });

    it("wraps uptime through the vanilla 28-bit mask before tagging", () => {
      // (0x10000000 & 0xFFFFFFF) | 0x30000000 = 0x30000000 — the mask drops bit 28.
      const decision = decideClientCheck({ type: 0x48, address: 1, offset: 4, count: 8 }, 0x10000000);
      assert.deepEqual(decision, { action: "reply", reply: { type: 0x48, address: 0x30000000, results: 0 } });
    });
  });
});

describe("encodeClientCheckReply", () => {
  describe("negative cases", () => {
    it("is pure: repeated encodes produce identical bytes", () => {
      const reply = honestTimingReply(4000);
      assert.deepEqual(encodeClientCheckReply(reply), encodeClientCheckReply(reply));
    });
  });

  describe("positive cases", () => {
    it("emits the byte-exact 6-byte reply {u8 Type, u32 Address, u8 Results}", () => {
      assert.deepEqual(Array.from(encodeClientCheckReply({ type: 0x48, address: 0x30000000, results: 0 })), [
        0x48,
        0x00,
        0x00,
        0x00,
        0x30,
        0x00,
      ]);
    });

    it("round-trips through the open.mp server-side read order (core.hpp ClientCheck::read)", () => {
      const body = encodeClientCheckReply(honestTimingReply(0x12345678));
      const bs = new BitStream(body);
      const type = bs.readU8();
      const address = bs.readU32();
      const results = bs.readU8();
      assert.deepEqual({ type, address, results }, { type: 0x48, address: 0x32345678, results: 0 });
    });
  });
});

describe("handleClientCheckBody", () => {
  describe("negative cases", () => {
    it("returns null for a short body so malformed challenges never reach the decision", () => {
      assert.equal(handleClientCheckBody(Uint8Array.of(0x48, 0x00, 0x00), 100), null);
    });
  });

  describe("positive cases", () => {
    it("parses and decides in one step", () => {
      const parsed = handleClientCheckBody(TIMING_CHALLENGE, 0x12345678);
      assert.deepEqual(parsed, {
        challenge: { type: 0x48, address: 1, offset: 4, count: 8 },
        decision: { action: "reply", reply: { type: 0x48, address: 0x32345678, results: 0 } },
      });
    });
  });
});

describe("SampSession RPC 103 dispatch", () => {
  describe("negative cases", () => {
    it("does not reply to the entity-flags check and counts it as unanswered", () => {
      const { session, wire } = sessionAtClock();
      wire.incomingRpc(RPC.ClientCheck, Uint8Array.of(0x02, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x08, 0x00));
      assert.equal(wire.sentRpcsOf(RPC.ClientCheck).length, 0);
      assert.deepEqual(session.clientCheckStats, {
        received: 1,
        replied: 0,
        unanswered: 1,
        byReason: { malformed: 0, "vanilla-guard": 0, "native-memory": 0, "entity-flags": 1, "unknown-type": 0 },
      });
    });

    it("does not reply to a guard-violating timing probe (vanilla silent return)", () => {
      const { session, wire } = sessionAtClock();
      wire.incomingRpc(RPC.ClientCheck, Uint8Array.of(0x48, 0x01, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01, 0x00)); // count 1
      assert.equal(wire.sentRpcsOf(RPC.ClientCheck).length, 0);
      assert.equal(session.clientCheckStats.unanswered, 1);
      assert.equal(session.clientCheckStats.byReason["vanilla-guard"], 1);
    });

    it("counts a malformed short challenge without sending anything", () => {
      const { session, wire } = sessionAtClock();
      wire.incomingRpc(RPC.ClientCheck, Uint8Array.of(0x48, 0x00, 0x00));
      assert.equal(wire.sentRpcsOf(RPC.ClientCheck).length, 0);
      assert.deepEqual(session.clientCheckStats, {
        received: 1,
        replied: 0,
        unanswered: 1,
        byReason: { malformed: 1, "vanilla-guard": 0, "native-memory": 0, "entity-flags": 0, "unknown-type": 0 },
      });
    });

    it("leaves other RPC ids and the client-check counters untouched (dispatch regression)", () => {
      const { session, wire } = sessionAtClock();
      wire.incomingRpc(222, Uint8Array.of(0xde, 0xad));
      wire.incomingRpc(RPC.PlayerClose, new Uint8Array(0));
      assert.equal(wire.sentRpcsOf(RPC.ClientCheck).length, 0);
      assert.deepEqual(session.clientCheckStats, {
        received: 0,
        replied: 0,
        unanswered: 0,
        byReason: { malformed: 0, "vanilla-guard": 0, "native-memory": 0, "entity-flags": 0, "unknown-type": 0 },
      });
      // PlayerClose still ran (script effects reset is a no-op pre-init; the
      // observable fact is that dispatch did not crash and sent nothing).
      assert.equal(wire.sentRpcs.length, 0);
    });
  });

  describe("positive cases", () => {
    it("answers the timing probe with the byte-exact honest uptime reply", () => {
      const { session, wire, setNow } = sessionAtClock();
      setNow(5_000); // constructed at 1_000 -> uptime 4_000 ms
      wire.incomingRpc(RPC.ClientCheck, TIMING_CHALLENGE);
      const replies = wire.sentRpcsOf(RPC.ClientCheck);
      assert.equal(replies.length, 1);
      assert.deepEqual(Array.from(replies[0]), [0x48, 0xa0, 0x0f, 0x00, 0x30, 0x00]);
      assert.deepEqual(session.clientCheckStats, {
        received: 1,
        replied: 1,
        unanswered: 0,
        byReason: { malformed: 0, "vanilla-guard": 0, "native-memory": 0, "entity-flags": 0, "unknown-type": 0 },
      });
    });

    it("answers every repeated timing probe (the vanilla handler always replies)", () => {
      const { wire, setNow } = sessionAtClock();
      setNow(2_000);
      wire.incomingRpc(RPC.ClientCheck, TIMING_CHALLENGE);
      setNow(3_000);
      wire.incomingRpc(RPC.ClientCheck, TIMING_CHALLENGE);
      const replies = wire.sentRpcsOf(RPC.ClientCheck);
      assert.equal(replies.length, 2);
      assert.deepEqual(Array.from(replies[0]), [0x48, 0xe8, 0x03, 0x00, 0x30, 0x00]); // uptime 1000  = 0x3E8
      assert.deepEqual(Array.from(replies[1]), [0x48, 0xd0, 0x07, 0x00, 0x30, 0x00]); // uptime 2000  = 0x7D0
    });

    it("records unanswered skips in the session log ring", () => {
      const { session, wire } = sessionAtClock();
      wire.incomingRpc(RPC.ClientCheck, MODEL_INFO_CHALLENGE);
      assert.ok(session.log.some((line) => line.includes("clientcheck") && line.includes("native-memory")));
    });
  });
});
