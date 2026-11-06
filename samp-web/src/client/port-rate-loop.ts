/**
 * Timer-throttle-immune self-scheduling loop on a MessageChannel port
 * ping-pong (the sync/aim/scores send loops of {@link SampSession}).
 *
 * WHY: the two-client browser gate (samp-web/docs/NATIVE_EVIDENCE.md#melee-victim-native-2026-10-27/
 * GATE.md) proved that when the OWNING PAGE hides, the worker's outgoing sync
 * stream stops entirely — Chrome throttles/freezes setInterval inside workers
 * of hidden pages, and the server then drops the "silent peer" with zero
 * resumption. MessageChannel message tasks are NOT timer-throttled, so the
 * loop schedules itself by re-posting to its own port after every fire and
 * gates the actual send pass on a drift-corrected deadline
 * (`now >= due - epsilon`, next due += rate). The re-post NEVER uses
 * setTimeout/setInterval.
 *
 * The deadline math keeps the old setInterval cadence exactly: the first pass
 * comes one full rate after start, restarts re-base the deadline, and a late
 * fire collapses into one send per elapsed deadline (the pump harness can
 * catch up several, like a mock-timer tick). Cost: the chain spins between
 * sends (one cheap task per fire) — the accepted trade for a stream the
 * server never loses.
 */

/** Structural slice of a MessageChannel pair the loop drives. */
export interface PortLoopChannel {
  /** Register (or unregister with null) the fire handler on the listen port. */
  onFire(handler: (() => void) | null): void;
  /** Schedule one fire (the loop's re-post — a real channel posts from port2 to port1). */
  post(): void;
  /** Node only: a spinning port must not keep a test process alive. Browsers have no ref counting. */
  unref?(): void;
}

/** Slack under one rate so float noise never skips a due deadline. */
const RATE_EPSILON_MS = 0.5;

/** The real channel (browser worker and Node both provide MessageChannel). */
export function defaultLoopChannel(): PortLoopChannel {
  const channel = new MessageChannel();
  return {
    onFire: (handler) => {
      channel.port1.onmessage = handler === null ? null : () => handler();
      if (handler !== null) {
        // Node ports hold the test process alive; the DOM type carries no unref.
        (channel.port1 as unknown as { unref?: () => void }).unref?.();
        (channel.port2 as unknown as { unref?: () => void }).unref?.();
      }
    },
    post: () => channel.port2.postMessage(null),
  };
}

export interface PortRateLoopOptions {
  /** Wall clock (default performance.now); tests inject a fake for deterministic pumping. */
  now?: () => number;
}

/** One throttle-immune rate loop: start/stop like the old setInterval, plus the gate's diagnostic counters. */
export class PortRateLoop {
  private readonly channel: PortLoopChannel;
  private readonly onPass: () => boolean;
  private readonly now: () => number;
  private rate = 0;
  private dueAt = 0;
  /** Bumped on every stop so an in-flight fire from a superseded arming cannot re-post. */
  private epoch = 0;
  private runningState = false;
  private ticksState = 0;
  private lastTickAtState: number | null = null;
  private lastSendAtState: number | null = null;

  constructor(
    channel: PortLoopChannel,
    /** One send pass; return true when it actually put a packet on the wire. */
    onPass: () => boolean,
    options: PortRateLoopOptions = {},
  ) {
    this.channel = channel;
    this.onPass = onPass;
    this.now = options.now ?? (() => performance.now());
  }

  /** The loop is armed (a live chain of port fires exists). */
  get running(): boolean {
    return this.runningState;
  }

  /** Port fires since the last {@link resetCounters}. */
  get ticks(): number {
    return this.ticksState;
  }

  /** Clock value of the last port fire (null before the first). */
  get lastTickAtMs(): number | null {
    return this.lastTickAtState;
  }

  /** Clock value of the last pass that actually sent a packet (null before the first). */
  get lastSendAtMs(): number | null {
    return this.lastSendAtState;
  }

  /** Arm (or re-arm at a new rate): the first pass comes one full rate later. */
  start(rateMs: number): void {
    this.stop();
    this.runningState = true;
    this.rate = Math.max(1, rateMs); // the catch-up loop below must always advance its deadline
    this.dueAt = this.now() + rateMs;
    this.channel.onFire(() => this.fire());
    this.channel.unref?.();
    this.post();
  }

  /** Stop the chain: the in-flight fire (if any) observes this and does not re-post. */
  stop(): void {
    this.runningState = false;
    this.epoch += 1;
  }

  /** Zero the diagnostic counters (a torn-down session reports a fresh, stopped loop). */
  resetCounters(): void {
    this.ticksState = 0;
    this.lastTickAtState = null;
    this.lastSendAtState = null;
  }

  private post(): void {
    this.channel.post();
  }

  private fire(): void {
    if (!this.runningState) return;
    const epoch = this.epoch;
    const now = this.now();
    this.ticksState += 1;
    this.lastTickAtState = now;
    while (now >= this.dueAt - RATE_EPSILON_MS) {
      this.dueAt += this.rate;
      if (this.onPass()) this.lastSendAtState = now;
    }
    if (!this.runningState || epoch !== this.epoch) return;
    this.post();
  }
}

/**
 * Deterministic harness channel: `post` counts pends, {@link pump} delivers
 * them (a running loop re-posts every fire, so pump with a generous limit).
 * No real timers — pair with a fake clock (`PumpLoopHarness`).
 */
export class PumpLoopChannel implements PortLoopChannel {
  pending = 0;
  private handler: (() => void) | null = null;

  onFire(handler: (() => void) | null): void {
    this.handler = handler;
  }

  post(): void {
    this.pending += 1;
  }

  /** Deliver up to `limit` queued fires. */
  pump(limit = 1024): void {
    for (let delivered = 0; delivered < limit && this.pending > 0; delivered += 1) {
      this.pending -= 1;
      this.handler?.();
    }
  }
}

/**
 * Deterministic harness for the session's three loops (sync/aim/scores): the
 * exact `SampSessionConfig`/`WorkerHostDeps` seams plus a fake clock.
 * `advance(ms)` moves time forward and drains every due fire — no real timers.
 */
export class PumpLoopHarness {
  private clock = 0;
  private readonly channels: PumpLoopChannel[] = [];

  /** SampSessionConfig.makeLoopChannel / WorkerHostDeps.loopSeams.makeLoopChannel. */
  readonly makeLoopChannel = (): PumpLoopChannel => {
    const channel = new PumpLoopChannel();
    this.channels.push(channel);
    return channel;
  };

  /** SampSessionConfig.loopClock / WorkerHostDeps.loopSeams.loopClock. */
  readonly loopClock = (): number => this.clock;

  /** Advance the fake clock and deliver every due fire. */
  advance(ms: number): void {
    this.clock += ms;
    for (const channel of this.channels) channel.pump();
  }
}
