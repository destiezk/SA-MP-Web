import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ActorEvent } from "../client/session-events.js";
import {
  ActorCoalescer,
  ScheduledActorCoalescer,
  expandActorBatch,
  type ActorBatchRecord,
  type ActorOutput,
  type ActorScheduler,
} from "./actor-coalescer.js";

const pos = (id: number, x: number, y = 0, z = 0): ActorEvent => ({ type: "position", data: { ActorID: id, Pos: { x, y, z } } });
const face = (id: number, angle: number): ActorEvent => ({ type: "facingAngle", data: { ActorID: id, Angle: angle } });
const hide = (id: number): ActorEvent => ({ type: "hide", data: { ActorID: id } });
const health = (id: number, value: number): ActorEvent => ({ type: "health", data: { ActorID: id, Health: value } });
const clearAnim = (id: number): ActorEvent => ({ type: "clearAnimations", data: { ActorID: id } });
const animation = (id: number): ActorEvent => ({
  type: "animation",
  data: { ActorID: id, Anim: { lib: "PED", name: "WALK_civi", delta: 4.1, loop: true, lockX: false, lockY: false, freeze: false, time: 0 } },
});
const show = (id: number): ActorEvent => ({
  type: "show",
  data: { ActorID: id, SkinID: 101, CustomSkin: 0, Position: { x: 1, y: 2, z: 3 }, Angle: 90, Health: 100, Invulnerable: true, isDL: false },
});

function batchOf(output: ActorOutput | undefined): readonly ActorBatchRecord[] {
  assert.ok(output !== undefined && output.kind === "batch", "expected a batch output");
  return output.records;
}

/** Manual clock + timer: advance() fires due timers in order, like a worker event loop. */
function manualTime() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const scheduler: ActorScheduler = {
    setTimeout(callback, delayMs) {
      const id = nextId++;
      timers.set(id, { at: now + delayMs, callback });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
  };
  return {
    scheduler,
    now: () => now,
    activeTimers: () => timers.size,
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].callback();
      }
      now = target;
    },
  };
}

function scheduledFixture(options: ConstructorParameters<typeof ScheduledActorCoalescer>[1] = {}) {
  const time = manualTime();
  const out: ActorOutput[] = [];
  const coalescer = new ScheduledActorCoalescer((o) => out.push(o), options, time.now, time.scheduler);
  return { time, out, coalescer };
}

describe("ActorCoalescer", () => {
  describe("negative cases", () => {
    test("positions of different actors never merge", () => {
      const c = new ActorCoalescer();
      assert.deepEqual(c.push(pos(1, 10), 0), []);
      assert.deepEqual(c.push(pos(2, 20), 1), []);
      const records = batchOf(c.flush()[0]);
      assert.deepEqual(records, [
        { actorId: 1, position: { x: 10, y: 0, z: 0 } },
        { actorId: 2, position: { x: 20, y: 0, z: 0 } },
      ]);
    });

    test("facing of one actor does not touch the position of another", () => {
      const c = new ActorCoalescer();
      c.push(pos(1, 10), 0);
      c.push(face(2, 45), 0);
      assert.deepEqual(batchOf(c.flush()[0]), [
        { actorId: 1, position: { x: 10, y: 0, z: 0 } },
        { actorId: 2, angle: 45 },
      ]);
    });

    for (const [name, other] of [
      ["show", show(1)],
      ["hide", hide(1)],
      ["animation", animation(1)],
      ["clearAnimations", clearAnim(1)],
      ["health", health(1, 50)],
    ] as const) {
      test(`${name} flushes the pending position first and keeps arrival order`, () => {
        const c = new ActorCoalescer();
        assert.deepEqual(c.push(pos(1, 10), 0), []);
        const outputs = c.push(other, 1);
        assert.equal(outputs.length, 2);
        assert.deepEqual(batchOf(outputs[0]), [{ actorId: 1, position: { x: 10, y: 0, z: 0 } }]);
        assert.deepEqual(outputs[1], { kind: "event", event: other });
        assert.equal(c.pendingCount, 0);
        assert.equal(c.nextFlushAt, null);
      });
    }

    test("position, hide, position stays pos | hide | pos and the first value is not overwritten", () => {
      const c = new ActorCoalescer();
      const emitted: ActorOutput[] = [];
      for (const e of [pos(1, 1), hide(1), pos(1, 2)]) emitted.push(...c.push(e, 0));
      emitted.push(...c.flush());
      assert.equal(emitted.length, 3);
      assert.deepEqual(batchOf(emitted[0]), [{ actorId: 1, position: { x: 1, y: 0, z: 0 } }]);
      assert.deepEqual(emitted[1], { kind: "event", event: hide(1) });
      assert.deepEqual(batchOf(emitted[2]), [{ actorId: 1, position: { x: 2, y: 0, z: 0 } }]);
    });

    test("an unknown actor event type passes through verbatim after a flush", () => {
      const c = new ActorCoalescer();
      c.push(pos(1, 1), 0);
      const unknown = { type: "future", data: { ActorID: 1 } } as unknown as ActorEvent;
      const outputs = c.push(unknown, 0);
      assert.equal(outputs.length, 2);
      assert.equal(outputs[0]!.kind, "batch");
      assert.deepEqual(outputs[1], { kind: "event", event: unknown });
    });

    test("an event with nothing pending passes through alone (no empty batch)", () => {
      const c = new ActorCoalescer();
      assert.deepEqual(c.push(hide(7), 0), [{ kind: "event", event: hide(7) }]);
    });

    test("empty coalescer: flush, flushIfDue and discard produce nothing", () => {
      const c = new ActorCoalescer();
      assert.deepEqual(c.flush(), []);
      assert.deepEqual(c.flushIfDue(1e9), []);
      assert.equal(c.discard(), 0);
      assert.equal(c.nextFlushAt, null);
    });

    test("flushIfDue before the deadline keeps everything pending", () => {
      const c = new ActorCoalescer({ intervalMs: 16 });
      c.push(pos(1, 1), 100);
      assert.deepEqual(c.flushIfDue(115), []);
      assert.equal(c.pendingCount, 1);
      assert.equal(c.flushIfDue(116).length, 1);
    });

    test("intervalMs 0 disables coalescing: every position passes through verbatim", () => {
      const c = new ActorCoalescer({ intervalMs: 0 });
      assert.deepEqual(c.push(pos(1, 1), 0), [{ kind: "event", event: pos(1, 1) }]);
      assert.deepEqual(c.push(pos(1, 2), 0), [{ kind: "event", event: pos(1, 2) }]);
      assert.equal(c.pendingCount, 0);
    });

    test("discard drops pending values and the deadline", () => {
      const c = new ActorCoalescer();
      c.push(pos(1, 1), 0);
      c.push(pos(2, 1), 0);
      assert.equal(c.discard(), 2);
      assert.deepEqual(c.flush(), []);
      assert.equal(c.nextFlushAt, null);
    });

    test("a stored position is a copy: mutating the source event afterwards changes nothing", () => {
      const c = new ActorCoalescer();
      const event = pos(1, 5);
      c.push(event, 0);
      if (event.type === "position") event.data.Pos.x = 999;
      assert.deepEqual(batchOf(c.flush()[0]), [{ actorId: 1, position: { x: 5, y: 0, z: 0 } }]);
    });

    test("large backlog with a starved timer (clock frozen) stays bounded by maxPendingActors and loses nothing", () => {
      const c = new ActorCoalescer({ maxPendingActors: 100 });
      const last = new Map<number, number>();
      let maxPending = 0;
      let maxBatch = 0;
      const seen = new Map<number, number>();
      for (let i = 0; i < 50_000; i++) {
        const id = i % 3000;
        last.set(id, i);
        for (const o of c.push(pos(id, i), 0)) {
          const records = batchOf(o);
          maxBatch = Math.max(maxBatch, records.length);
          for (const r of records) seen.set(r.actorId, r.position!.x);
        }
        maxPending = Math.max(maxPending, c.pendingCount);
      }
      for (const o of c.flush()) for (const r of batchOf(o).slice()) seen.set(r.actorId, r.position!.x);
      assert.ok(maxPending <= 100, `pending ${maxPending}`);
      assert.ok(maxBatch <= 100, `batch ${maxBatch}`);
      assert.deepEqual(seen, last);
    });

    test("a starved timer cannot delay a value past its deadline: the next push flushes by time", () => {
      const c = new ActorCoalescer({ intervalMs: 16 });
      c.push(pos(1, 1), 0);
      const outputs = c.push(pos(2, 2), 500); // timer never fired; clock jumped
      assert.deepEqual(batchOf(outputs[0]).map((r) => r.actorId), [1, 2]);
      assert.equal(c.pendingCount, 0);
    });
  });

  describe("positive cases", () => {
    test("a position followed by a facing of the same actor merge into one record with both", () => {
      const c = new ActorCoalescer();
      c.push(pos(3, 1, 2, 3), 0);
      c.push(face(3, 270), 1);
      assert.deepEqual(batchOf(c.flush()[0]), [{ actorId: 3, position: { x: 1, y: 2, z: 3 }, angle: 270 }]);
    });

    test("a facing followed by a position merges the same way", () => {
      const c = new ActorCoalescer();
      c.push(face(3, 270), 0);
      c.push(pos(3, 1, 2, 3), 1);
      assert.deepEqual(batchOf(c.flush()[0]), [{ actorId: 3, position: { x: 1, y: 2, z: 3 }, angle: 270 }]);
    });

    test("the latest value wins per field", () => {
      const c = new ActorCoalescer();
      for (let i = 1; i <= 5; i++) c.push(pos(1, i), 0);
      c.push(face(1, 10), 0);
      c.push(face(1, 20), 0);
      assert.deepEqual(batchOf(c.flush()[0]), [{ actorId: 1, position: { x: 5, y: 0, z: 0 }, angle: 20 }]);
    });

    test("the deadline is first-event time + interval and later events do not extend it", () => {
      const c = new ActorCoalescer({ intervalMs: 16 });
      c.push(pos(1, 1), 100);
      assert.equal(c.nextFlushAt, 116);
      c.push(pos(1, 2), 110);
      assert.equal(c.nextFlushAt, 116);
      const outputs = c.flushIfDue(116);
      assert.deepEqual(batchOf(outputs[0]), [{ actorId: 1, position: { x: 2, y: 0, z: 0 } }]);
      assert.equal(c.nextFlushAt, null);
    });

    test("a flush hands over ownership: later events start a fresh record", () => {
      const c = new ActorCoalescer();
      c.push(pos(1, 1), 0);
      const first = batchOf(c.flush()[0]);
      c.push(face(1, 5), 0);
      assert.deepEqual(first, [{ actorId: 1, position: { x: 1, y: 0, z: 0 } }]);
      assert.deepEqual(batchOf(c.flush()[0]), [{ actorId: 1, angle: 5 }]);
    });
  });
});

describe("ScheduledActorCoalescer", () => {
  describe("negative cases", () => {
    test("nothing is emitted before the interval elapses", () => {
      const { time, out, coalescer } = scheduledFixture();
      coalescer.push(pos(1, 1));
      time.advance(15);
      assert.deepEqual(out, []);
      assert.equal(coalescer.pendingCount, 1);
    });

    test("one timer is armed for any number of events in the window", () => {
      const { time, coalescer } = scheduledFixture();
      for (let i = 0; i < 100; i++) coalescer.push(pos(i % 5, i));
      assert.equal(time.activeTimers(), 1);
    });

    test("a flushed-by-other-event window leaves no timer behind and no empty batch later", () => {
      const { time, out, coalescer } = scheduledFixture();
      coalescer.push(pos(1, 1));
      coalescer.push(hide(1));
      assert.equal(out.length, 2);
      assert.equal(time.activeTimers(), 0);
      time.advance(100);
      assert.equal(out.length, 2);
    });

    test("discard cancels the timer: nothing posts afterwards", () => {
      const { time, out, coalescer } = scheduledFixture();
      coalescer.push(pos(1, 1));
      assert.equal(coalescer.discard(), 1);
      assert.equal(time.activeTimers(), 0);
      time.advance(1000);
      assert.deepEqual(out, []);
    });

    test("flush with nothing pending emits nothing", () => {
      const { out, coalescer } = scheduledFixture();
      coalescer.flush();
      assert.deepEqual(out, []);
    });
  });

  describe("positive cases", () => {
    test("the timer posts one batch at the interval with the latest values", () => {
      const { time, out, coalescer } = scheduledFixture();
      coalescer.push(pos(1, 1));
      time.advance(5);
      coalescer.push(pos(1, 2));
      coalescer.push(pos(2, 9));
      time.advance(11);
      assert.equal(out.length, 1);
      assert.deepEqual(batchOf(out[0]), [
        { actorId: 1, position: { x: 2, y: 0, z: 0 } },
        { actorId: 2, position: { x: 9, y: 0, z: 0 } },
      ]);
      assert.equal(time.activeTimers(), 0);
    });

    test("the next event after a flush arms a new window", () => {
      const { time, out, coalescer } = scheduledFixture();
      coalescer.push(pos(1, 1));
      time.advance(16);
      coalescer.push(pos(1, 2));
      time.advance(16);
      assert.equal(out.length, 2);
    });

    test("shutdown flush loses no event: pending values are emitted and the timer is cancelled", () => {
      const { time, out, coalescer } = scheduledFixture();
      coalescer.push(pos(1, 1));
      coalescer.push(face(2, 30));
      coalescer.flush();
      assert.equal(out.length, 1);
      assert.deepEqual(batchOf(out[0]), [
        { actorId: 1, position: { x: 1, y: 0, z: 0 } },
        { actorId: 2, angle: 30 },
      ]);
      assert.equal(time.activeTimers(), 0);
      time.advance(100);
      assert.equal(out.length, 1);
    });

    test("show, position flood, animation keeps show | batch(last) | animation", () => {
      const { out, coalescer } = scheduledFixture();
      coalescer.push(show(1));
      for (let i = 0; i < 10; i++) coalescer.push(pos(1, i));
      coalescer.push(animation(1));
      assert.deepEqual(out.map((o) => o.kind), ["event", "batch", "event"]);
      assert.deepEqual(batchOf(out[1]), [{ actorId: 1, position: { x: 9, y: 0, z: 0 } }]);
    });
  });
});

describe("expandActorBatch", () => {
  describe("negative cases", () => {
    test("non-array payloads expand to nothing", () => {
      for (const bad of [undefined, null, 5, "x", {}, { actorId: 1 }]) assert.deepEqual(expandActorBatch(bad), []);
    });

    test("an empty batch expands to nothing", () => {
      assert.deepEqual(expandActorBatch([]), []);
    });

    test("malformed records are skipped and valid neighbours survive", () => {
      const events = expandActorBatch([
        null,
        7,
        { actorId: "1", angle: 1 },
        { actorId: 2 },
        { actorId: 3, position: { x: 1, y: 2 } },
        { actorId: 4, position: null, angle: 5 },
        { actorId: 5, angle: 9 },
      ]);
      assert.deepEqual(events, [face(4, 5), face(5, 9)]);
    });
  });

  describe("positive cases", () => {
    test("a record with both fields expands to the identical per-actor events (facing, then position)", () => {
      assert.deepEqual(expandActorBatch([{ actorId: 3, position: { x: 1, y: 2, z: 3 }, angle: 270 }]), [face(3, 270), pos(3, 1, 2, 3)]);
    });

    test("round trip: coalesced then expanded equals the last write per actor and field", () => {
      const c = new ActorCoalescer();
      for (const e of [pos(1, 1), pos(2, 2), pos(1, 3), face(2, 8), face(2, 9)]) c.push(e, 0);
      const events = expandActorBatch(batchOf(c.flush()[0]));
      assert.deepEqual(events, [pos(1, 3), face(2, 9), pos(2, 2)]);
    });
  });
});

describe("SetActorPos flood simulation", () => {
  describe("positive cases", () => {
    test("1,700 events/s over 51 actors for 2 s: at most ceil(2000/16)+small messages, final positions equal the last writes", () => {
      const { time, out, coalescer } = scheduledFixture();
      const ACTORS = 51;
      const DURATION_MS = 2000;
      const TOTAL = 3400;
      const lastWrite = new Map<number, { x: number; y: number; z: number }>();
      for (let i = 0; i < TOTAL; i++) {
        if (i > 0) time.advance(DURATION_MS / TOTAL); // evenly spread, first event at t=0
        const id = 1000 + (i % ACTORS);
        const p = { x: i, y: i * 2, z: i * 3 };
        lastWrite.set(id, p);
        coalescer.push(pos(id, p.x, p.y, p.z));
      }
      coalescer.flush();

      const messages = out.length;
      assert.ok(messages <= Math.ceil(DURATION_MS / 16) + 4, `messages ${messages}`);
      assert.ok(messages < TOTAL / 10, `batching must beat 1 message per event by >10x, got ${messages}`);

      const finalPos = new Map<number, { x: number; y: number; z: number }>();
      let records = 0;
      for (const o of out) {
        for (const r of batchOf(o)) {
          records++;
          finalPos.set(r.actorId, r.position!);
        }
      }
      assert.deepEqual(finalPos, lastWrite);
      assert.ok(records <= TOTAL);
      assert.ok(records >= ACTORS);
    });
  });
});
