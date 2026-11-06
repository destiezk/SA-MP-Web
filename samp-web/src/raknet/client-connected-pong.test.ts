/**
 * Offline reproduction of the 2026-10-23 "own ping 65535" scoreboard defect
 * (RevolutionX). The server measures our ping from ID_CONNECTED_PONG replies to
 * its ID_INTERNAL_PING; RakNet 3.x only accepts the pong as
 * [id, u32 sendPingTime, u32 sendPongTime] (9 bytes) and otherwise leaves the
 * per-player ping at its initial 65535. Fake transport + fake clock, no network.
 */
import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import { RakNetClient } from './client.js';
import {
  MessageId, Reliability, SAMP_PETARDED, deobfuscateDatagram, encodeAckDatagram, encodeDatagram,
  isReliable, parseDatagram, AckRangeList,
} from './protocol.js';
import { SAMP_AUTH_TABLE } from './tables.js';
import type { Transport } from './transport.js';

const PORT = 7777;
const PING_TIME = 0x11223344;

class Clock {
  nowMs = 100_000;
  private next = 0;
  readonly timers = new Map<unknown, { due: number; interval: number | null; run: () => void }>();
  schedule(run: () => void, delay = 0, interval: number | null = null): unknown {
    const handle = { id: ++this.next };
    this.timers.set(handle, { due: this.nowMs + Math.max(0, delay), interval, run });
    return handle;
  }
  advance(ms: number): void {
    const end = this.nowMs + ms;
    for (;;) {
      let pick: [unknown, { due: number; interval: number | null; run: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].due <= end && (!pick || entry[1].due < pick[1].due)) pick = entry;
      if (!pick) break;
      this.nowMs = pick[1].due;
      if (pick[1].interval === null) this.timers.delete(pick[0]); else pick[1].due += pick[1].interval;
      pick[1].run();
    }
    this.nowMs = end;
  }
  install(context: TestContext): void {
    context.mock.method(Date, 'now', () => this.nowMs);
    context.mock.method(globalThis, 'setTimeout', ((cb: (...a: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => cb(...args), delay)) as unknown as typeof setTimeout);
    context.mock.method(globalThis, 'setInterval', ((cb: (...a: unknown[]) => void, delay = 0, ...args: unknown[]) => this.schedule(() => cb(...args), Math.max(1, delay), Math.max(1, delay))) as unknown as typeof setInterval);
    context.mock.method(globalThis, 'clearTimeout', ((h: unknown) => this.timers.delete(h)) as typeof clearTimeout);
    context.mock.method(globalThis, 'clearInterval', ((h: unknown) => this.timers.delete(h)) as typeof clearInterval);
  }
}

/** Handshaking fake server that records every client message with id ID_CONNECTED_PONG. */
class PongServer implements Transport {
  readonly mtu = 1500;
  readonly pongs: Uint8Array[] = [];
  private receive: (bytes: Uint8Array, addr: string) => void = () => {};
  private done = false;
  constructor(readonly clock: Clock) {}
  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void { this.receive = cb; }
  close(): void {}
  private reply(bytes: Uint8Array): void { this.clock.schedule(() => this.receive(Uint8Array.from(bytes), 'fake:7777'), 1); }

  send(wire: Uint8Array): void {
    const plain = deobfuscateDatagram(wire, PORT); assert.ok(plain);
    if (plain.length === 3 && plain[0] === MessageId.ID_OPEN_CONNECTION_REQUEST) {
      const cookie = (plain[1]! | (plain[2]! << 8)) ^ SAMP_PETARDED;
      this.reply(cookie === 0xc0de ? Uint8Array.of(MessageId.ID_OPEN_CONNECTION_REPLY, 0) : Uint8Array.of(MessageId.ID_OPEN_CONNECTION_COOKIE, 0xde, 0xc0));
      return;
    }
    const decoded = parseDatagram(plain);
    const acks = new AckRangeList();
    for (const m of decoded.messages) {
      if (isReliable(m.reliability)) acks.insert(m.messageNumber);
      const id = m.data[0]!;
      if (id === MessageId.ID_CONNECTED_PONG) this.pongs.push(Uint8Array.from(m.data));
      if (this.done) continue;
      if (id === MessageId.ID_CONNECTION_REQUEST) {
        const challenge = SAMP_AUTH_TABLE[0]!.send;
        this.reply(encodeDatagram([{ messageNumber: 0, reliability: Reliability.RELIABLE, data: Uint8Array.from([MessageId.ID_AUTH_KEY, challenge.length + 1, ...Buffer.from(challenge), 0]) }]));
      } else if (id === MessageId.ID_AUTH_KEY) {
        const accepted = new Uint8Array(13), view = new DataView(accepted.buffer);
        accepted[0] = MessageId.ID_CONNECTION_REQUEST_ACCEPTED;
        view.setUint32(1, 0x0100007f, true); view.setUint16(5, PORT, true); view.setUint16(7, 7, true); view.setUint32(9, 42, true);
        this.reply(encodeDatagram([{ messageNumber: 1, reliability: Reliability.RELIABLE, data: accepted }]));
      } else if (id === MessageId.ID_NEW_INCOMING_CONNECTION) this.done = true;
    }
    if (acks.size) this.reply(encodeAckDatagram(acks));
  }

  /** open.mp/RakNet 3.x PingInternal: [ID_INTERNAL_PING, u32 sendPingTime], unreliable. */
  ping(): void {
    const data = new Uint8Array(5), view = new DataView(data.buffer);
    data[0] = MessageId.ID_INTERNAL_PING;
    view.setUint32(1, PING_TIME, true);
    this.reply(encodeDatagram([{ messageNumber: 3, reliability: Reliability.UNRELIABLE, data }]));
  }
}

async function connected(context: TestContext) {
  const clock = new Clock(); clock.install(context);
  const server = new PongServer(clock);
  const client = new RakNetClient(server, { timeoutMs: 12_000 });
  const connecting = client.connect('127.0.0.1', PORT, { timeoutMs: 12_000 });
  await Promise.resolve(); clock.advance(30); await connecting;
  context.after(() => { client.close('fixture cleanup'); clock.advance(100); });
  return { clock, server };
}

describe('ID_CONNECTED_PONG reply to the server ID_INTERNAL_PING (own ping 65535)', () => {
  describe('negative regressions (fail on the pre-fix client)', () => {
    test('the pong is the full 9-byte RakNet form: id, echoed sendPingTime, our sendPongTime', async (context) => {
      const { clock, server } = await connected(context);
      server.ping();
      clock.advance(50);
      assert.equal(server.pongs.length, 1, 'exactly one pong per ping');
      assert.equal(server.pongs[0]!.length, 9, 'RakNet 3.x drops any ID_CONNECTED_PONG that is not 1 + 2*4 bytes');
    });

    test('sendPingTime is echoed unchanged and sendPongTime is our u32 millisecond clock', async (context) => {
      const { clock, server } = await connected(context);
      server.ping();
      clock.advance(50);
      const view = new DataView(server.pongs[0]!.buffer);
      assert.equal(view.getUint32(1, true), PING_TIME);
      assert.equal(view.getUint32(5, true), (clock.nowMs - 49) >>> 0, 'stamped when the ping was processed (+1 ms transport delay)');
    });
  });

  describe('positive', () => {
    test('every ping is answered, so the server keeps getting samples', async (context) => {
      const { clock, server } = await connected(context);
      server.ping(); clock.advance(50);
      server.ping(); clock.advance(50);
      assert.equal(server.pongs.length, 2);
    });
  });
});
