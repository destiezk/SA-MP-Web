import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PortRateLoop, PumpLoopChannel, PumpLoopHarness } from "./port-rate-loop.js";

describe("pure client throttle-immune port rate loop", () => {
  describe("negative cases", () => {
    test("a stopped loop neither sends nor re-arms from an in-flight fire", () => {
      const channel = new PumpLoopChannel();
      let sends = 0;
      const loop = new PortRateLoop(channel, () => ++sends > 0, { now: () => 0 });
      loop.start(40);
      loop.stop();
      channel.pump();
      assert.equal(sends, 0);
      assert.equal(loop.running, false);
      assert.equal(channel.pending, 0, "no chain continues after stop");
    });

    test("fires inside the rate window tick but never send early", () => {
      const harness = new PumpLoopHarness();
      const channel = harness.makeLoopChannel();
      let sends = 0;
      const loop = new PortRateLoop(channel, () => ++sends > 0, { now: harness.loopClock });
      loop.start(40);
      harness.advance(30);
      assert.equal(sends, 0, "the first send is one full rate after start");
      assert.equal(loop.ticks > 0, true, "the chain ticked between");
      assert.equal(loop.lastSendAtMs, null);
    });

    test("resetCounters clears the diagnostic counters without touching the loop", () => {
      const harness = new PumpLoopHarness();
      const loop = new PortRateLoop(harness.makeLoopChannel(), () => true, { now: harness.loopClock });
      loop.start(40);
      harness.advance(80);
      assert.ok(loop.ticks > 0 && loop.lastSendAtMs !== null);
      loop.resetCounters();
      assert.equal(loop.ticks, 0);
      assert.equal(loop.lastTickAtMs, null);
      assert.equal(loop.lastSendAtMs, null);
      assert.equal(loop.running, true);
    });
  });

  describe("positive cases", () => {
    test("sends one pass per elapsed deadline, catching up collapsed fires", () => {
      const harness = new PumpLoopHarness();
      const channel = harness.makeLoopChannel();
      let sends = 0;
      const loop = new PortRateLoop(channel, () => ++sends > 0, { now: harness.loopClock });
      loop.start(40);
      harness.advance(40);
      assert.equal(sends, 1);
      harness.advance(30);
      assert.equal(sends, 1, "still inside the second window");
      harness.advance(10);
      assert.equal(sends, 2);
      // A stalled host (hidden page waking late) collapses several deadlines into
      // one pass each — the server never sees a gap longer than one rate.
      harness.advance(120);
      assert.equal(sends, 5);
      loop.stop();
    });

    test("restart re-bases the first deadline one full rate after the restart", () => {
      const harness = new PumpLoopHarness();
      let sends = 0;
      const loop = new PortRateLoop(harness.makeLoopChannel(), () => ++sends > 0, { now: harness.loopClock });
      loop.start(40);
      harness.advance(80);
      loop.start(40);
      sends = 0;
      harness.advance(20);
      assert.equal(sends, 0);
      harness.advance(20);
      assert.equal(sends, 1);
      loop.stop();
    });

    test("the PumpLoopHarness advances every created channel (session loops tick together)", () => {
      const harness = new PumpLoopHarness();
      let sync = 0;
      let aim = 0;
      new PortRateLoop(harness.makeLoopChannel(), () => ++sync > 0, { now: harness.loopClock }).start(40);
      new PortRateLoop(harness.makeLoopChannel(), () => ++aim > 0, { now: harness.loopClock }).start(40);
      harness.advance(40);
      assert.equal(sync, 1);
      assert.equal(aim, 1);
    });
  });
});
