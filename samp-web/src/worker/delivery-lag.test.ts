import { test } from "node:test";
import assert from "node:assert/strict";

import type { Transport } from "../raknet/transport.js";
import type { MainToWorkerMessage } from "./protocol.js";
import { createWorkerHost, type WorkerHost, type WorkerHostDeps } from "./samp-worker.js";
import { DeliveryLagWindow } from "./delivery-lag.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";

/** Transport that opens itself (the real bridge opens its own WebSocket). */
class ControlledTransport implements Transport {
  readonly mtu = 1500;
  readonly opened = Promise.resolve();

  open(): void {
    /* already open */
  }

  fail(_error: Error): void {
    /* already open */
  }

  close(): void {
    /* no RakNet traffic flows in these tests */
  }

  onReceive(_cb: (bytes: Uint8Array, addr: string) => void): void {
    /* unused */
  }

  send(_bytes: Uint8Array): void {
    /* unused */
  }
}

class PairedWorker implements WorkerLike {
  readonly fromHost: unknown[] = [];
  private listeners: Array<(event: { data: unknown }) => void> = [];
  private host: WorkerHost;

  constructor(deps: WorkerHostDeps = {}) {
    this.host = createWorkerHost((message) => {
      this.fromHost.push(message);
      for (const listener of [...this.listeners]) listener({ data: message });
    }, deps);
  }

  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.push(listener);
  }

  postMessage(message: MainToWorkerMessage): void {
    this.host.handle(message);
  }

  terminate(): void {
    this.listeners = [];
    this.host.dispose();
  }
}

function paired(deps: WorkerHostDeps = {}): { client: SampWorkerClient; worker: PairedWorker } {
  const worker = new PairedWorker({
    ...deps,
    createTransport: () => new ControlledTransport(),
  });
  return { client: new SampWorkerClient({ createWorker: () => worker }), worker };
}

const CONNECT = { url: "ws://127.0.0.1:8765/?target=127.0.0.1:7777", host: "127.0.0.1", port: 7777, name: "tester" };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("lag window refuses non-finite and negative ages", () => {
  const window = new DeliveryLagWindow();
  window.note(Number.NaN, Number.NaN);
  window.note(1000, 2000);
  window.note(Number.POSITIVE_INFINITY, 0);
  assert.deepEqual(window.snapshot(), { lastMs: null, maxMs: null, samples: 0 });
});

test("lag window keeps the last 64 samples and reports the window maximum", () => {
  const window = new DeliveryLagWindow();
  for (let i = 0; i < 70; i += 1) window.note(1000 + i, 1000 + i - (i === 40 ? 90 : 1));
  const snap = window.snapshot();
  assert.equal(snap.samples, 64);
  assert.equal(snap.maxMs, 90);
  assert.equal(snap.lastMs, 1);
  window.reset();
  assert.deepEqual(window.snapshot(), { lastMs: null, maxMs: null, samples: 0 });
});

test("the worker heartbeats dated probes only while a connection exists", async () => {
  const { client, worker } = paired({ heartbeatMs: 5 });
  client.connect({ ...CONNECT });
  await wait(20);
  const before = worker.fromHost.filter((message) => (message as { type?: string }).type === "probe").length;
  assert.ok(before >= 2, "probes flow while online");
  for (const probe of worker.fromHost) {
    if ((probe as { type?: string }).type === "probe") assert.equal(typeof (probe as { sentUtc: number }).sentUtc, "number");
  }
  client.disconnect();
  await wait(30);
  const after = worker.fromHost.filter((message) => (message as { type?: string }).type === "probe").length;
  assert.ok(after - before <= 2, "probes stop around the disconnect");
  client.dispose();
});

test("client deliveryLag reflects real probes and resets on a new connect", async () => {
  const { client, worker } = paired({ heartbeatMs: 5 });
  assert.deepEqual(client.deliveryLag(), { lastMs: null, maxMs: null, samples: 0 });
  client.connect({ ...CONNECT });
  await wait(25);
  const lag = client.deliveryLag();
  assert.ok(lag.samples >= 1, "probes reached the client window");
  assert.ok(lag.lastMs !== null && lag.lastMs >= 0);
  assert.ok(lag.maxMs !== null && lag.maxMs >= (lag.lastMs ?? 0));
  client.disconnect();
  await waitUntil(() => client.status().connection === "closed", 600);
  client.connect({ ...CONNECT });
  assert.deepEqual(client.deliveryLag(), { lastMs: null, maxMs: null, samples: 0 }, "the window resets per connect");
  client.disconnect();
  client.dispose();
});

async function waitUntil(condition: () => boolean, timeout: number): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition(), "condition met before the timeout");
}
