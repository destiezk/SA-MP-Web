import { createHash } from "node:crypto";

export type ImpairmentClock = {
  now(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
};

export type ImpairmentProfile = {
  delayMs?: number;
  jitterMs?: number;
  lossRate?: number;
  duplicateRate?: number;
  reorderRate?: number;
  reorderHoldMs?: number;
  lossBurst?: { startMs: number; durationMs: number };
};

export type ImpairmentLimits = {
  maxDatagramBytes: number;
  maxQueueBytes: number;
  maxQueueDatagrams: number;
  maxReceivedDatagrams: number;
  maxReceivedBytes: number;
  maxLifetimeMs: number;
  maxDelayMs: number;
  maxSamples: number;
};

export type Delivery = {
  sequence: number;
  copy: 0 | 1;
  binary: boolean;
  bytes: number;
  sha256: string;
  receivedMs: number;
  scheduledMs: number;
  requestedDelayMs: number;
  reorderHeld: boolean;
  deliveredMs: number;
};

type Sample = Omit<Delivery, "deliveredMs"> & {
  kind: "scheduled" | "loss" | "burst" | "forwarded";
  deliveredMs?: number;
  overtakenBy?: number;
};

type Queued = Omit<Delivery, "deliveredMs"> & { payload: Uint8Array; order: number };

const DEFAULT_LIMITS: Readonly<ImpairmentLimits> = Object.freeze({
  maxDatagramBytes: 1024 * 1024,
  maxQueueBytes: 8 * 1024 * 1024,
  maxQueueDatagrams: 4096,
  maxReceivedDatagrams: 100_000,
  maxReceivedBytes: 128 * 1024 * 1024,
  maxLifetimeMs: 240_000,
  maxDelayMs: 10_000,
  maxSamples: 256,
});

export const DATAGRAM_IMPAIRMENT_PROFILES = Object.freeze({
  direct: Object.freeze({}),
  loss1: Object.freeze({ lossRate: 0.01 }),
  reorder2: Object.freeze({ reorderRate: 0.02, reorderHoldMs: 100 }),
  jitter80: Object.freeze({ delayMs: 80, jitterMs: 30 }),
  burst200: Object.freeze({ lossBurst: Object.freeze({ startMs: 1000, durationMs: 200 }) }),
  duplicate1: Object.freeze({ duplicateRate: 0.01 }),
});

/** A fixed uint32 seed, including zero, produces the same [0,1) stream. */
export function seededDatagramRandom(seed: number): () => number {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new RangeError("Invalid uint32 seed");
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

/** Proof-only complete-datagram scheduler. No sockets, packet parsing, or production policy.
 * Timers must invoke callbacks asynchronously. Forward is synchronous and must return undefined.
 * Jitter retains FIFO; explicit selected holds may let later whole datagrams overtake.
 */
export class DatagramImpairment {
  private readonly clock: ImpairmentClock;
  private readonly forward: (payload: Uint8Array, delivery: Readonly<Delivery>) => undefined;
  private readonly random: () => number;
  private readonly seed: number | null;
  private readonly profile: Required<Omit<ImpairmentProfile, "lossBurst">> & { lossBurst?: Readonly<{ startMs: number; durationMs: number }> };
  private readonly limits: Readonly<ImpairmentLimits>;
  private readonly startedMs: number;
  private lastNow: number;
  private lastBaseDue = -Infinity;
  private timer: { handle: unknown } | null = null;
  private queue: Queued[] = [];
  private samples: Sample[] = [];
  private pendingBytes = 0;
  private nextOrder = 0;
  private highestForwarded = -1;
  private state: "running" | "draining" | "closed" | "failed" | "expired" = "running";
  private error: string | null = null;
  private readonly counts = {
    received: 0, receivedBytes: 0, scheduled: 0, scheduledBytes: 0,
    lost: 0, burstLost: 0, selectedHolds: 0, selectedDuplicates: 0,
    forwarded: 0, forwardedBytes: 0, duplicatesForwarded: 0, reorderedDeliveries: 0,
    cancelled: 0, rejected: 0, forwardFailures: 0, peakQueueBytes: 0, peakQueueDatagrams: 0,
  };

  constructor(options: {
    clock: ImpairmentClock;
    forward: (payload: Uint8Array, delivery: Readonly<Delivery>) => undefined;
    profile?: Readonly<ImpairmentProfile>;
    limits?: Partial<ImpairmentLimits>;
    seed?: number;
    random?: () => number;
  }) {
    this.clock = options.clock;
    this.forward = options.forward;
    if (options.random && options.seed !== undefined) throw new RangeError("Choose seed or injected random");
    this.seed = options.random ? null : (options.seed ?? 1);
    this.random = options.random ?? seededDatagramRandom(this.seed!);
    this.limits = Object.freeze({ ...DEFAULT_LIMITS, ...options.limits });
    for (const [key, value] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(value) || value <= 0 || value > DEFAULT_LIMITS[key as keyof ImpairmentLimits])
        throw new RangeError(`Invalid or excessive ${key}`);
    }
    const p = options.profile ?? {};
    this.profile = {
      delayMs: p.delayMs ?? 0, jitterMs: p.jitterMs ?? 0, lossRate: p.lossRate ?? 0,
      duplicateRate: p.duplicateRate ?? 0, reorderRate: p.reorderRate ?? 0,
      reorderHoldMs: p.reorderHoldMs ?? 100,
      ...(p.lossBurst ? { lossBurst: Object.freeze({ ...p.lossBurst }) } : {}),
    };
    for (const key of ["lossRate", "duplicateRate", "reorderRate"] as const) {
      if (!Number.isFinite(this.profile[key]) || this.profile[key] < 0 || this.profile[key] > 1)
        throw new RangeError(`Invalid ${key}`);
    }
    for (const key of ["delayMs", "jitterMs", "reorderHoldMs"] as const) {
      if (!Number.isFinite(this.profile[key]) || this.profile[key] < 0)
        throw new RangeError(`Invalid ${key}`);
    }
    if (this.profile.delayMs + this.profile.jitterMs + (this.profile.reorderRate > 0 ? this.profile.reorderHoldMs : 0) > this.limits.maxDelayMs)
      throw new RangeError("Profile exceeds delay limit");
    const burst = this.profile.lossBurst;
    if (burst && (![burst.startMs, burst.durationMs].every(Number.isFinite) || burst.startMs < 0 || burst.durationMs <= 0 || burst.startMs + burst.durationMs > this.limits.maxLifetimeMs))
      throw new RangeError("Invalid loss burst");
    this.startedMs = this.clock.now();
    if (!Number.isFinite(this.startedMs)) throw new RangeError("Invalid initial clock");
    this.lastNow = this.startedMs;
  }

  enqueue(payload: Uint8Array, binary = true): "queued" | "loss" | "burst" | "rejected" {
    if (this.state !== "running") return this.reject();
    const now = this.readNow();
    if (now === null) return this.reject();
    if (now - this.startedMs >= this.limits.maxLifetimeMs) {
      this.stop("expired", "lifetime");
      return this.reject();
    }
    if (payload.byteLength > this.limits.maxDatagramBytes || this.counts.received >= this.limits.maxReceivedDatagrams) {
      this.stop("failed", payload.byteLength > this.limits.maxDatagramBytes ? "datagram-bytes" : "received-count");
      return this.reject();
    }
    if (this.counts.receivedBytes + payload.byteLength > this.limits.maxReceivedBytes) {
      this.stop("failed", "received-bytes");
      return this.reject();
    }
    const sequence = this.counts.received++;
    this.counts.receivedBytes += payload.byteLength;
    const copy = new Uint8Array(payload);
    const sha256 = createHash("sha256").update(copy).digest("hex");
    const base = { sequence, copy: 0 as const, binary, bytes: copy.length, sha256, receivedMs: now, scheduledMs: now, requestedDelayMs: 0, reorderHeld: false };
    const burst = this.profile.lossBurst;
    if (burst && now - this.startedMs >= burst.startMs && now - this.startedMs < burst.startMs + burst.durationMs) {
      this.counts.burstLost++;
      this.sample({ ...base, kind: "burst" });
      return "burst";
    }
    let loss: boolean, duplicate: boolean, hold: boolean, jitter: number;
    try {
      loss = this.draw() < this.profile.lossRate;
      duplicate = this.draw() < this.profile.duplicateRate;
      hold = this.draw() < this.profile.reorderRate;
      jitter = (this.draw() * 2 - 1) * this.profile.jitterMs;
    } catch {
      this.stop("failed", "random");
      return this.reject();
    }
    if (loss) {
      this.counts.lost++;
      this.sample({ ...base, kind: "loss" });
      return "loss";
    }
    const requestedDelayMs = Math.max(0, this.profile.delayMs + jitter);
    const baseDue = Math.max(now + requestedDelayMs, this.lastBaseDue);
    const scheduledMs = baseDue + (hold ? this.profile.reorderHoldMs : 0);
    if (scheduledMs - now > this.limits.maxDelayMs) {
      this.stop("failed", "scheduled-delay");
      return this.reject();
    }
    const copies = duplicate ? 2 : 1;
    if (this.queue.length + copies > this.limits.maxQueueDatagrams || this.pendingBytes + copies * copy.length > this.limits.maxQueueBytes) {
      this.stop("failed", this.queue.length + copies > this.limits.maxQueueDatagrams ? "queue-count" : "queue-bytes");
      return this.reject();
    }
    this.lastBaseDue = baseDue;
    if (hold) this.counts.selectedHolds++;
    if (duplicate) this.counts.selectedDuplicates++;
    for (let i = 0; i < copies; i++) {
      const item: Queued = { ...base, copy: i as 0 | 1, payload: i === 0 ? copy : new Uint8Array(copy), scheduledMs, requestedDelayMs, reorderHeld: hold, order: this.nextOrder++ };
      this.queue.push(item);
      this.pendingBytes += copy.length;
      this.counts.scheduled++;
      this.counts.scheduledBytes += copy.length;
      this.sample({ ...base, copy: item.copy, scheduledMs, requestedDelayMs, reorderHeld: hold, kind: "scheduled" });
    }
    this.queue.sort((a, b) => a.scheduledMs - b.scheduledMs || a.order - b.order);
    this.counts.peakQueueBytes = Math.max(this.counts.peakQueueBytes, this.pendingBytes);
    this.counts.peakQueueDatagrams = Math.max(this.counts.peakQueueDatagrams, this.queue.length);
    this.arm();
    return this.error !== null ? this.reject() : "queued";
  }

  /** Stop accepting input; drain already scheduled datagrams using their original deadlines. */
  finish(): void {
    if (this.state !== "running") return;
    this.state = this.queue.length > 0 ? "draining" : "closed";
    this.arm();
  }

  /** Idempotently discard pending deliveries and cancel the owned timer. */
  cancel(): void {
    if (this.state === "closed" || this.state === "failed" || this.state === "expired") return;
    this.stop("closed", null);
  }

  snapshot() {
    return {
      state: this.state, error: this.error, seed: this.seed,
      profile: { ...this.profile, ...(this.profile.lossBurst ? { lossBurst: { ...this.profile.lossBurst } } : {}) },
      ...this.counts,
      pendingDatagrams: this.queue.length, pendingBytes: this.pendingBytes,
      timerActive: this.timer !== null, limits: { ...this.limits },
      samples: this.samples.map((row) => ({ ...row })),
    };
  }

  private draw(): number {
    const value = this.random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError("Invalid random sample");
    return value;
  }

  private readNow(): number | null {
    const now = this.clock.now();
    if (!Number.isFinite(now) || now < this.lastNow) {
      this.stop("failed", "clock");
      return null;
    }
    this.lastNow = now;
    return now;
  }

  private reject(): "rejected" {
    this.counts.rejected++;
    return "rejected";
  }

  private sample(row: Sample): void {
    if (this.samples.length === this.limits.maxSamples) this.samples.shift();
    this.samples.push(row);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.clock.clearTimer(this.timer.handle);
    this.timer = null;
  }

  private stop(state: "closed" | "failed" | "expired", error: string | null): void {
    this.clearTimer();
    this.counts.cancelled += this.queue.length;
    this.queue = [];
    this.pendingBytes = 0;
    this.state = state;
    this.error = error;
  }

  private arm(): void {
    this.clearTimer();
    if (this.queue.length === 0) {
      if (this.state === "draining") this.state = "closed";
      return;
    }
    const now = this.readNow();
    if (now === null) return;
    const due = Math.min(this.queue[0]!.scheduledMs, this.startedMs + this.limits.maxLifetimeMs);
    try {
      this.timer = { handle: this.clock.setTimer(() => {
        this.timer = null;
        this.pump();
      }, Math.max(0, due - now)) };
    } catch {
      this.stop("failed", "timer");
    }
  }

  private pump(): void {
    const now = this.readNow();
    if (now === null) return;
    if (now - this.startedMs >= this.limits.maxLifetimeMs) {
      this.stop("expired", "lifetime");
      return;
    }
    while (this.queue.length > 0 && this.queue[0]!.scheduledMs <= now) {
      const item = this.queue.shift()!;
      this.pendingBytes -= item.bytes;
      const { payload, order: _order, ...metadata } = item;
      const delivery: Delivery = { ...metadata, deliveredMs: now };
      try {
        const returned: unknown = this.forward(payload, Object.freeze(delivery));
        if (returned !== undefined) {
          // Invalid JS callers may supply async callbacks despite the strict type.
          // Observe rejection before failing closed; never leave a detached promise.
          if (returned !== null && typeof (returned as { then?: unknown }).then === "function")
            void Promise.resolve(returned).catch(() => undefined);
          throw new TypeError("Forward must return undefined synchronously");
        }
      } catch {
        this.counts.forwardFailures++;
        this.stop("failed", "forward");
        return;
      }
      const reordered = item.sequence < this.highestForwarded;
      if (reordered) this.counts.reorderedDeliveries++;
      this.sample({ ...delivery, kind: "forwarded", ...(reordered ? { overtakenBy: this.highestForwarded } : {}) });
      this.highestForwarded = Math.max(this.highestForwarded, item.sequence);
      this.counts.forwarded++;
      this.counts.forwardedBytes += item.bytes;
      if (item.copy === 1) this.counts.duplicatesForwarded++;
      if (this.state === "closed" || this.state === "failed" || this.state === "expired") return;
    }
    this.arm();
  }
}
