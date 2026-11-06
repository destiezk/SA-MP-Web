/**
 * Worker-host coalescing of the script-actor RPC flood (SetActorPos 176 /
 * SetActorFacingAngle 175).
 *
 * Only `position` and `facingAngle` are coalescable: the main thread only ever
 * needs the latest value per actor, and the two commute with each other.  Every
 * other actor event (show, hide, animation, clearAnimations, health, anything
 * unknown) first flushes all pending values, then passes through alone, so the
 * per-actor order against them is exactly the arrival order.
 *
 * `ActorCoalescer` is pure (time is an argument, nothing is scheduled);
 * `ScheduledActorCoalescer` adds an injectable timer around it.
 */

import type { ActorEvent } from "../client/session-events.js";

type Vec3 = { x: number; y: number; z: number };

/** Latest coalescable values of one actor; a field is absent when no such event arrived in the window. */
export type ActorBatchRecord = {
  readonly actorId: number;
  readonly position?: Vec3;
  readonly angle?: number;
};
export type ActorBatch = readonly ActorBatchRecord[];

/** What to post: one verbatim event, or one batch of coalesced records. */
export type ActorOutput =
  | { readonly kind: "event"; readonly event: ActorEvent }
  | { readonly kind: "batch"; readonly records: ActorBatch };

export type ActorCoalescerOptions = {
  /** Flush window in ms; 0 (or less) disables coalescing: every event passes through verbatim. Default 16. */
  readonly intervalMs?: number;
  /**
   * Distinct actors held before a forced flush. Wire ids are u16, so memory is
   * O(distinct actors) <= 65,536 regardless of the event rate; this cap also
   * bounds one posted message (about 60 bytes cloned per record). Default 2048.
   */
  readonly maxPendingActors?: number;
};

export const DEFAULT_ACTOR_FLUSH_MS = 16;
export const DEFAULT_MAX_PENDING_ACTORS = 2048;

type MutableRecord = { actorId: number; position?: Vec3; angle?: number };

export class ActorCoalescer {
  private readonly intervalMs: number;
  private readonly maxPending: number;
  private pending = new Map<number, MutableRecord>();
  private dueAt: number | null = null;

  constructor(options: ActorCoalescerOptions = {}) {
    this.intervalMs = options.intervalMs ?? DEFAULT_ACTOR_FLUSH_MS;
    this.maxPending = Math.max(1, options.maxPendingActors ?? DEFAULT_MAX_PENDING_ACTORS);
  }

  /** Distinct actors waiting for the next flush. */
  get pendingCount(): number {
    return this.pending.size;
  }

  /** Time (same clock as `now`) at which the pending values are due; null when nothing is pending. */
  get nextFlushAt(): number | null {
    return this.dueAt;
  }

  /** Feed one event; returns what to post now, in order (usually nothing). */
  push(event: ActorEvent, now: number): readonly ActorOutput[] {
    if (!isCoalescable(event, this.intervalMs)) return [...this.flush(), { kind: "event", event }];
    let record = this.pending.get(event.data.ActorID);
    if (record === undefined) {
      record = { actorId: event.data.ActorID };
      this.pending.set(event.data.ActorID, record);
    }
    if (event.type === "position") record.position = { x: event.data.Pos.x, y: event.data.Pos.y, z: event.data.Pos.z };
    else record.angle = event.data.Angle;
    if (this.dueAt === null) this.dueAt = now + this.intervalMs;
    // Also flushes by time when the timer is starved: bounded age without a timer.
    return this.pending.size >= this.maxPending || now >= this.dueAt ? this.flush() : [];
  }

  /** Post the pending values when due (the timer callback); nothing otherwise. */
  flushIfDue(now: number): readonly ActorOutput[] {
    return this.dueAt !== null && now >= this.dueAt ? this.flush() : [];
  }

  /** Unconditional flush (before another actor event, on shutdown); [] when empty. */
  flush(): readonly ActorOutput[] {
    if (this.pending.size === 0) return [];
    const records: ActorBatch = [...this.pending.values()];
    this.pending = new Map();
    this.dueAt = null;
    return [{ kind: "batch", records }];
  }

  /** Drop everything pending (hard teardown); returns how many actors were dropped. */
  discard(): number {
    const dropped = this.pending.size;
    this.pending = new Map();
    this.dueAt = null;
    return dropped;
  }
}

function isCoalescable(event: ActorEvent, intervalMs: number): event is Extract<ActorEvent, { type: "position" | "facingAngle" }> {
  return intervalMs > 0 && (event.type === "position" || event.type === "facingAngle");
}

/** Injectable timer (default: the global one; tests drive a manual one). */
export type ActorScheduler = {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
};

const GLOBAL_SCHEDULER: ActorScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** `ActorCoalescer` + one trailing timer; `emit` receives the outputs in post order. */
export class ScheduledActorCoalescer {
  private readonly core: ActorCoalescer;
  private timer: unknown = null;

  constructor(
    private readonly emit: (output: ActorOutput) => void,
    options: ActorCoalescerOptions = {},
    private readonly now: () => number = () => performance.now(),
    private readonly scheduler: ActorScheduler = GLOBAL_SCHEDULER,
  ) {
    this.core = new ActorCoalescer(options);
  }

  get pendingCount(): number {
    return this.core.pendingCount;
  }

  push(event: ActorEvent): void {
    const now = this.now();
    this.deliver(this.core.push(event, now));
    this.arm(now);
  }

  /** Shutdown/teardown flush: emits everything pending and cancels the timer (call BEFORE posting a closed state). */
  flush(): void {
    this.deliver(this.core.flush());
    this.cancel();
  }

  /** Hard teardown: forget pending values and cancel the timer; returns the dropped actor count. */
  discard(): number {
    this.cancel();
    return this.core.discard();
  }

  private arm(now: number): void {
    const due = this.core.nextFlushAt;
    if (due === null) {
      this.cancel();
    } else if (this.timer === null) {
      this.timer = this.scheduler.setTimeout(() => {
        this.timer = null;
        this.deliver(this.core.flush());
      }, Math.max(0, due - now));
    }
  }

  private cancel(): void {
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private deliver(outputs: readonly ActorOutput[]): void {
    for (const output of outputs) this.emit(output);
  }
}

/**
 * Main-thread inverse of a batch: the per-actor events the session would have
 * emitted (facing then position, the stream-in order). Tolerates empty and
 * malformed payloads by skipping what it cannot read.
 */
export function expandActorBatch(batch: unknown): ActorEvent[] {
  const events: ActorEvent[] = [];
  if (!Array.isArray(batch)) return events;
  for (const raw of batch) {
    if (typeof raw !== "object" || raw === null) continue;
    const { actorId, position, angle } = raw as { actorId?: unknown; position?: Partial<Vec3> | null; angle?: unknown };
    if (typeof actorId !== "number") continue;
    if (typeof angle === "number") events.push({ type: "facingAngle", data: { ActorID: actorId, Angle: angle } });
    if (
      typeof position === "object" && position !== null &&
      typeof position.x === "number" && typeof position.y === "number" && typeof position.z === "number"
    ) {
      events.push({ type: "position", data: { ActorID: actorId, Pos: { x: position.x, y: position.y, z: position.z } } });
    }
  }
  return events;
}
