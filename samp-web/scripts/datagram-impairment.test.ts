import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import { DATAGRAM_IMPAIRMENT_PROFILES, DatagramImpairment, seededDatagramRandom, type Delivery, type ImpairmentClock, type ImpairmentLimits, type ImpairmentProfile } from "./datagram-impairment.js";

class FakeClock implements ImpairmentClock {
  time = 0;
  peakTimers = 0;
  readonly timers = new Map<number, { due: number; callback: () => void }>();
  private nextId = 0;
  now(): number { return this.time; }
  setTimer(callback: () => void, delayMs: number): number {
    const id = ++this.nextId;
    this.timers.set(id, { due: this.time + delayMs, callback });
    this.peakTimers = Math.max(this.peakTimers, this.timers.size);
    return id;
  }
  clearTimer(id: unknown): void { if (typeof id === "number") this.timers.delete(id); }
  advance(ms: number): void {
    const target = this.time + ms;
    let iterations = 0;
    while (true) {
      const next = [...this.timers].filter(([, item]) => item.due <= target).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
      if (!next) break;
      assert.ok(++iterations < 10_000, "no runaway timers");
      this.time = next[1].due;
      this.timers.delete(next[0]);
      next[1].callback();
    }
    this.time = target;
  }
}

function harness(options: { profile?: ImpairmentProfile; limits?: Partial<ImpairmentLimits>; random?: () => number; seed?: number } = {}) {
  const clock = new FakeClock();
  const delivered: { bytes: number[]; meta: Readonly<Delivery> }[] = [];
  const scheduler = new DatagramImpairment({
    ...options, clock,
    forward: (payload, meta) => { delivered.push({ bytes: [...payload], meta }); return undefined; },
  });
  return { clock, delivered, scheduler };
}

function samples(values: number[]): () => number {
  let cursor = 0;
  return () => {
    const value = values[cursor++];
    assert.notEqual(value, undefined, "scripted random exhausted");
    return value!;
  };
}

const packet = (id: number): Uint8Array => new Uint8Array([0x84, id, 0, 255, id ^ 0x5a]);

describe("bounded datagram impairment", () => {
  describe("negative cases", () => {
    it("loss excludes delivery, bytes and timers rather than merely annotating packets", () => {
      const h = harness({ profile: { lossRate: 1 } });
      for (let i = 0; i < 5; i++) assert.equal(h.scheduler.enqueue(packet(i)), "loss");
      h.clock.advance(1000);
      h.scheduler.finish();
      assert.equal(h.delivered.length, 0);
      assert.equal(h.scheduler.snapshot().lost, 5);
      assert.equal(h.scheduler.snapshot().scheduled, 0);
      assert.equal(h.scheduler.snapshot().pendingBytes, 0);
      assert.equal(h.scheduler.snapshot().state, "closed");
      assert.equal(h.clock.timers.size, 0);
    });

    it("fails closed deterministically at queue count/bytes, including duplicate copies", () => {
      for (const limits of [{ maxQueueDatagrams: 1 }, { maxQueueBytes: 9 }]) {
        const h = harness({ profile: { delayMs: 20, duplicateRate: 1 }, limits });
        assert.equal(h.scheduler.enqueue(packet(0)), "rejected");
        h.clock.advance(100);
        assert.equal(h.delivered.length, 0);
        assert.equal(h.scheduler.snapshot().pendingDatagrams, 0);
        assert.equal(h.scheduler.snapshot().pendingBytes, 0);
        assert.equal(h.scheduler.snapshot().state, "failed");
        assert.match(h.scheduler.snapshot().error!, /^queue-(count|bytes)$/);
        assert.equal(h.clock.timers.size, 0);
      }
      const h = harness({ profile: { delayMs: 20 }, limits: { maxQueueDatagrams: 1 } });
      assert.equal(h.scheduler.enqueue(packet(0)), "queued");
      assert.equal(h.scheduler.enqueue(packet(1)), "rejected");
      assert.equal(h.scheduler.snapshot().cancelled, 1);
      assert.equal(h.clock.timers.size, 0);
    });

    it("bounds individual packets, total received bytes, and receive count", () => {
      for (const limits of [{ maxDatagramBytes: 4 }, { maxReceivedBytes: 4 }]) {
        const h = harness({ limits });
        assert.equal(h.scheduler.enqueue(packet(0)), "rejected");
        assert.equal(h.scheduler.snapshot().state, "failed");
        assert.equal(h.clock.timers.size, 0);
      }
      const h = harness({ limits: { maxReceivedDatagrams: 1 } });
      h.scheduler.enqueue(packet(0));
      h.clock.advance(0);
      assert.equal(h.scheduler.enqueue(packet(1)), "rejected");
      assert.equal(h.scheduler.snapshot().received, 1);
      assert.equal(h.delivered.length, 1);
    });

    it("expires queued traffic at the lifetime deadline and rejects later ingress without idle timers", () => {
      const h = harness({ profile: { delayMs: 60 }, limits: { maxLifetimeMs: 50 } });
      h.scheduler.enqueue(packet(0));
      h.clock.advance(50);
      assert.equal(h.scheduler.snapshot().state, "expired");
      assert.equal(h.scheduler.snapshot().cancelled, 1);
      assert.equal(h.scheduler.enqueue(packet(1)), "rejected");
      assert.equal(h.clock.timers.size, 0);
      const idle = harness({ limits: { maxLifetimeMs: 50 } });
      idle.clock.advance(51);
      assert.equal(idle.scheduler.enqueue(packet(0)), "rejected");
      assert.equal(idle.scheduler.snapshot().state, "expired");
      assert.equal(idle.clock.timers.size, 0);
    });

    it("cancels every pending delivery idempotently and leaves no timer callback", () => {
      const h = harness({ profile: { delayMs: 30, duplicateRate: 1 } });
      h.scheduler.enqueue(packet(0));
      h.scheduler.enqueue(packet(1));
      h.scheduler.cancel();
      h.scheduler.cancel();
      h.clock.advance(1000);
      assert.equal(h.delivered.length, 0);
      assert.equal(h.scheduler.snapshot().cancelled, 4);
      assert.equal(h.scheduler.snapshot().pendingBytes, 0);
      assert.equal(h.scheduler.enqueue(packet(2)), "rejected");
      assert.equal(h.clock.timers.size, 0);
    });

    it("contains synchronous forwarding failures and cancels remaining work", () => {
      const clock = new FakeClock();
      const scheduler = new DatagramImpairment({ clock, forward: () => { throw new Error("closed socket"); } });
      scheduler.enqueue(packet(0));
      scheduler.enqueue(packet(1));
      assert.doesNotThrow(() => clock.advance(0));
      assert.equal(scheduler.snapshot().state, "failed");
      assert.equal(scheduler.snapshot().error, "forward");
      assert.equal(scheduler.snapshot().forwardFailures, 1);
      assert.equal(scheduler.snapshot().cancelled, 1);
      assert.equal(scheduler.snapshot().pendingBytes, 0);
      assert.equal(clock.timers.size, 0);
    });

    it("fails closed for an accidentally async JS forward callback and observes its rejection", async () => {
      const clock = new FakeClock();
      const callback = (async () => { throw new Error("async socket failure"); }) as unknown as (payload: Uint8Array, delivery: Readonly<Delivery>) => undefined;
      const scheduler = new DatagramImpairment({ clock, forward: callback });
      scheduler.enqueue(packet(0));
      scheduler.enqueue(packet(1));
      clock.advance(0);
      await Promise.resolve();
      assert.equal(scheduler.snapshot().error, "forward");
      assert.equal(scheduler.snapshot().forwardFailures, 1);
      assert.equal(scheduler.snapshot().cancelled, 1);
      assert.equal(clock.timers.size, 0);
    });

    it("contains timer creation errors without retaining queued bytes", () => {
      const clock = new FakeClock();
      clock.setTimer = () => { throw new Error("timer unavailable"); };
      const scheduler = new DatagramImpairment({ clock, forward: () => undefined });
      assert.equal(scheduler.enqueue(packet(0)), "rejected");
      assert.equal(scheduler.snapshot().error, "timer");
      assert.equal(scheduler.snapshot().cancelled, 1);
      assert.equal(scheduler.snapshot().pendingBytes, 0);
      assert.equal(clock.timers.size, 0);
    });

    it("rejects nonfinite/out-of-range profiles and excessive configured limits", () => {
      for (const profile of [{ lossRate: NaN }, { lossRate: -1 }, { duplicateRate: 2 }, { jitterMs: Infinity }, { delayMs: 10_001 }, { lossBurst: { startMs: -1, durationMs: 200 } }])
        assert.throws(() => harness({ profile }), RangeError);
      assert.throws(() => harness({ limits: { maxSamples: 0 } }), RangeError);
      assert.throws(() => harness({ limits: { maxQueueBytes: 9 * 1024 * 1024 } }), RangeError);
      assert.throws(() => seededDatagramRandom(-1), RangeError);
      assert.throws(() => harness({ random: () => 0.5, seed: 3 }), RangeError);
    });

    it("invalid random/retrograde clock fails closed with no timer leak", () => {
      const h = harness({ random: () => 1 });
      assert.equal(h.scheduler.enqueue(packet(0)), "rejected");
      assert.equal(h.scheduler.snapshot().error, "random");
      const backwards = harness({ profile: { delayMs: 20 } });
      backwards.clock.advance(10);
      backwards.scheduler.enqueue(packet(0));
      backwards.clock.time = 5;
      assert.equal(backwards.scheduler.enqueue(packet(1)), "rejected");
      assert.equal(backwards.scheduler.snapshot().error, "clock");
      assert.equal(backwards.clock.timers.size, 0);
    });
  });

  describe("positive cases", () => {
    it("records actual whole-datagram reordering separately from selected holds", () => {
      const h = harness({ profile: { delayMs: 10, reorderRate: 0.5, reorderHoldMs: 100 }, random: samples([0.5, 0.5, 0, 0.5, 0.5, 0.5, 0.9, 0.5]) });
      h.scheduler.enqueue(packet(0), false);
      h.scheduler.enqueue(packet(1));
      h.clock.advance(10);
      assert.deepEqual(h.delivered.map((row) => row.bytes), [[...packet(1)]]);
      assert.equal(h.scheduler.snapshot().reorderedDeliveries, 0);
      h.clock.advance(100);
      assert.deepEqual(h.delivered.map((row) => row.bytes), [[...packet(1)], [...packet(0)]]);
      assert.equal(h.delivered[1]!.meta.binary, false);
      assert.equal(h.scheduler.snapshot().selectedHolds, 1);
      assert.equal(h.scheduler.snapshot().reorderedDeliveries, 1);
      assert.equal(h.scheduler.snapshot().samples.find((row) => row.overtakenBy !== undefined)?.overtakenBy, 1);
      assert.equal(h.clock.timers.size, 0);
      assert.equal(h.clock.peakTimers, 1);
    });

    it("jitter retains FIFO even when later requested delays are shorter", () => {
      const h = harness({ profile: DATAGRAM_IMPAIRMENT_PROFILES.jitter80, random: samples([0.5, 0.5, 0.5, 0.99, 0.5, 0.5, 0.5, 0, 0.5, 0.5, 0.5, 0.5]) });
      h.scheduler.enqueue(packet(0));
      h.clock.advance(1);
      h.scheduler.enqueue(packet(1));
      h.clock.advance(1);
      h.scheduler.enqueue(packet(2));
      h.clock.advance(200);
      assert.deepEqual(h.delivered.map((row) => row.meta.sequence), [0, 1, 2]);
      assert.equal(h.scheduler.snapshot().reorderedDeliveries, 0);
      assert.ok(h.delivered.every((row) => row.meta.scheduledMs - row.meta.receivedMs <= 110));
      assert.equal(h.clock.peakTimers, 1);
      assert.equal(h.clock.timers.size, 0);
    });

    it("copies ingress immediately and gives duplicates independent complete payloads", () => {
      const clock = new FakeClock();
      const seen: number[][] = [];
      const hashes: string[] = [];
      const scheduler = new DatagramImpairment({ clock, profile: { duplicateRate: 1, delayMs: 10 }, forward: (bytes, meta) => {
        seen.push([...bytes]); hashes.push(meta.sha256); bytes.fill(99); return undefined;
      } });
      const backing = new Uint8Array([7, 8, 9, 10, 11]);
      const view = backing.subarray(1, 4);
      const expectedHash = createHash("sha256").update(new Uint8Array([8, 9, 10])).digest("hex");
      scheduler.enqueue(view);
      backing.fill(0);
      clock.advance(10);
      assert.deepEqual(seen, [[8, 9, 10], [8, 9, 10]]);
      assert.deepEqual(hashes, [expectedHash, expectedHash]);
      assert.equal(scheduler.snapshot().duplicatesForwarded, 1);
      assert.equal(scheduler.snapshot().forwardedBytes, 6);
      assert.equal(scheduler.snapshot().pendingBytes, 0);
    });

    it("a 200ms loss burst excludes exactly its half-open interval", () => {
      const h = harness({ profile: DATAGRAM_IMPAIRMENT_PROFILES.burst200 });
      h.clock.advance(999);
      assert.equal(h.scheduler.enqueue(packet(0)), "queued");
      h.clock.advance(1);
      assert.equal(h.scheduler.enqueue(packet(1)), "burst");
      h.clock.advance(199);
      assert.equal(h.scheduler.enqueue(packet(2)), "burst");
      h.clock.advance(1);
      assert.equal(h.scheduler.enqueue(packet(3)), "queued");
      h.clock.advance(0);
      assert.deepEqual(h.delivered.map((row) => row.meta.sequence), [0, 3]);
      assert.equal(h.scheduler.snapshot().burstLost, 2);
      assert.equal(h.clock.timers.size, 0);
    });

    it("the same seed and arrival schedule repeat all decisions, bytes and delivery times", () => {
      function run(seed: number) {
        const h = harness({ seed, profile: { delayMs: 20, jitterMs: 8, lossRate: 0.2, duplicateRate: 0.3, reorderRate: 0.3, reorderHoldMs: 10 } });
        for (let i = 0; i < 40; i++) { h.scheduler.enqueue(packet(i)); h.clock.advance(2); }
        h.scheduler.finish();
        h.clock.advance(1000);
        assert.equal(h.clock.timers.size, 0);
        assert.equal(h.scheduler.snapshot().state, "closed");
        return { delivered: h.delivered, snapshot: h.scheduler.snapshot() };
      }
      assert.deepEqual(run(0), run(0));
      assert.notDeepEqual(run(0), run(1));
      assert.ok(run(0).snapshot.lost > 0);
      assert.ok(run(0).snapshot.duplicatesForwarded > 0);
      assert.ok(run(0).snapshot.reorderedDeliveries > 0);
    });

    it("finish drains at original times, bounds payload-free diagnostics and permits no new input", () => {
      const h = harness({ profile: { delayMs: 10 }, limits: { maxSamples: 2 } });
      for (let i = 0; i < 4; i++) h.scheduler.enqueue(packet(i));
      h.scheduler.finish();
      assert.equal(h.scheduler.snapshot().state, "draining");
      assert.equal(h.scheduler.enqueue(packet(5)), "rejected");
      h.clock.advance(9);
      assert.equal(h.delivered.length, 0);
      h.clock.advance(1);
      assert.equal(h.delivered.length, 4);
      assert.equal(h.scheduler.snapshot().state, "closed");
      assert.equal(h.scheduler.snapshot().samples.length, 2);
      assert.ok(h.scheduler.snapshot().samples.every((sample) => !('payload' in sample)));
      assert.equal(h.scheduler.snapshot().pendingDatagrams, 0);
      assert.equal(h.clock.timers.size, 0);
      const snapshot = h.scheduler.snapshot();
      snapshot.samples[0]!.sha256 = "tamper";
      assert.notEqual(h.scheduler.snapshot().samples[0]!.sha256, "tamper");
    });
  });
});
