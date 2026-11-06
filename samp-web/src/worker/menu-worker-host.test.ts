/**
 * Server menus across the real worker host: RPC 76/77/78 bytes -> session -> `menu` message ->
 * SampWorkerClient mirror, and menuSelect / menuExit -> `samp-worker.ts` dispatch -> session ->
 * RPC 132 / 140 on the wire (captured at RakNetClient.sendUserMessage). Only the RakNet handshake
 * is replaced (same approach as vehicle-colour.test.ts).
 */
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";

import type { MenuEvent } from "../client/samp-session.js";
import { PlayerHideMenuCodec, PlayerInitMenuCodec, PlayerShowMenuCodec } from "../netcode/index.js";
import { RakNetClient, type UserMessageHandler } from "../raknet/client.js";
import { encodeRpcPayload, ID_RPC, parseRpcPayload } from "../raknet/protocol.js";
import type { Transport } from "../raknet/transport.js";
import { isMainToWorkerMessage, type WorkerToMainMessage } from "./protocol.js";
import { SampWorkerClient, type WorkerLike } from "./samp-client.js";
import { createWorkerHost, type WorkerHost } from "./samp-worker.js";

const CONNECT = { url: "ws://127.0.0.1:8765/?target=127.0.0.1:7777", host: "127.0.0.1", port: 7777, name: "tester" };

class OpenTransport implements Transport {
  readonly mtu = 1500;
  readonly opened = Promise.resolve();
  close(): void {}
  onReceive(): void {}
  send(): void {}
}

class PairedWorker implements WorkerLike {
  readonly fromHost: WorkerToMainMessage[] = [];
  private listeners: Array<(event: { data: unknown }) => void> = [];
  private readonly host: WorkerHost;
  constructor() {
    this.host = createWorkerHost(
      (message) => {
        this.fromHost.push(message);
        for (const listener of [...this.listeners]) listener({ data: message });
      },
      { createTransport: () => new OpenTransport(), statusIntervalMs: 5 },
    );
  }
  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.push(listener);
  }
  postMessage(message: unknown): void {
    if (isMainToWorkerMessage(message)) this.host.handle(message);
  }
  terminate(): void {
    this.listeners = [];
    this.host.dispose();
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function onlineClient(context: TestContext): Promise<{
  client: SampWorkerClient;
  rpc: (id: number, body: Uint8Array) => void;
  sent: Array<{ rpcId: number; body: Uint8Array }>;
}> {
  const sent: Array<{ rpcId: number; body: Uint8Array }> = [];
  context.mock.method(RakNetClient.prototype, "sendUserMessage", (id: number, payload: Uint8Array) => {
    const parsed = id === ID_RPC ? parseRpcPayload(payload) : null;
    if (parsed !== null) sent.push({ rpcId: parsed.rpcId, body: parsed.body });
  });
  context.mock.method(RakNetClient.prototype, "connect", async () => ({ playerIndex: 7, token: 42, externalIp: 0, externalPort: 7777 }));
  let incoming: UserMessageHandler = () => assert.fail("session did not subscribe");
  context.mock.method(RakNetClient.prototype, "onUserMessage", (cb: UserMessageHandler) => { incoming = cb; });
  const client = new SampWorkerClient({ createWorker: () => new PairedWorker() });
  context.after(() => client.dispose());
  client.connect({ ...CONNECT });
  await wait(5);
  return { client, rpc: (id, body) => incoming(ID_RPC, encodeRpcPayload(id, body).subarray(1), 2), sent };
}

const menuBody = (id: number, title: string): Uint8Array =>
  PlayerInitMenuCodec.encode!({
    MenuID: id,
    HasTwoColumns: false,
    Title: title,
    Position: { x: 100, y: 80 },
    Col1Width: 120,
    Col2Width: 0,
    MenuEnabled: true,
    RowEnabled: [true, false, true, true, true, true, true, true, true, true, true, true],
    ColumnHeaders: ["Item", ""],
    ColumnItemCount: [3, 0],
    MenuItems: [["Pistol", "Shotgun", "Armour"], []],
  }).toBytes();

const menuReplies = (sent: Array<{ rpcId: number; body: Uint8Array }>): Array<[number, number[]]> =>
  sent.filter((entry) => entry.rpcId === 132 || entry.rpcId === 140).map((entry) => [entry.rpcId, [...entry.body]]);

describe("worker transport of menus (RPC 76/77/78, replies 132/140)", () => {
  describe("negative cases", () => {
    it("sends nothing for a select or exit while no menu is shown", async (context) => {
      const { client, sent } = await onlineClient(context);
      client.selectMenuRow(0, 3);
      client.exitMenu(3);
      await wait(20);

      assert.deepEqual(menuReplies(sent), []);
    });

    it("drops a select and an exit that name a menu the server replaced, and a disabled row", async (context) => {
      const { client, rpc, sent } = await onlineClient(context);
      rpc(76, menuBody(3, "A"));
      rpc(76, menuBody(4, "B"));
      rpc(77, PlayerShowMenuCodec.encode!({ MenuID: 3 }).toBytes());
      rpc(77, PlayerShowMenuCodec.encode!({ MenuID: 4 }).toBytes());
      await wait(20);
      assert.equal(client.menuOf()?.title, "B");

      client.selectMenuRow(0, 3); // answer to A
      client.exitMenu(3);
      client.selectMenuRow(1, 4); // disabled row of B
      await wait(20);

      assert.deepEqual(menuReplies(sent), []);
      assert.equal(client.menuOf()?.title, "B");
    });
  });

  describe("positive cases", () => {
    it("mirrors the menu to the client and dispatches select to RPC 132 with the row byte", async (context) => {
      const { client, rpc, sent } = await onlineClient(context);
      const events: MenuEvent[] = [];
      client.onMenu((event) => events.push(event));
      rpc(76, menuBody(3, "Gun shop"));
      rpc(77, PlayerShowMenuCodec.encode!({ MenuID: 3 }).toBytes());
      await wait(20);
      assert.equal(client.menuOf()?.title, "Gun shop");

      client.selectMenuRow(2, 3);
      await wait(20);

      assert.deepEqual(menuReplies(sent), [[132, [2]]]);
      assert.equal(client.menuOf(), null);
      assert.deepEqual(events.map((event) => event.type), ["show", "hide"]);
    });

    it("dispatches exit to RPC 140 once and closes on the server's RPC 78", async (context) => {
      const { client, rpc, sent } = await onlineClient(context);
      rpc(76, menuBody(3, "Gun shop"));
      rpc(77, PlayerShowMenuCodec.encode!({ MenuID: 3 }).toBytes());
      await wait(20);
      client.exitMenu(3);
      client.exitMenu(3);
      await wait(20);
      assert.deepEqual(menuReplies(sent), [[140, []]]);

      rpc(77, PlayerShowMenuCodec.encode!({ MenuID: 3 }).toBytes());
      await wait(20);
      assert.equal(client.menuOf()?.title, "Gun shop");
      rpc(78, PlayerHideMenuCodec.encode!({ MenuID: 3 }).toBytes());
      await wait(20);
      assert.equal(client.menuOf(), null);
      assert.deepEqual(menuReplies(sent), [[140, []]]);
    });
  });
});
