/**
 * SampWire adapter over RakNetClient.
 *
 * RPCs ride as RakNet user messages with id ID_RPC (20).  Their payload is
 * the RakNet RPC envelope `[ID_RPC][rpcId u8][compressed-u32 bitCount][body
 * bits]` (RakPeer.cpp HandleRPCPacket) — NOT `[rpcId][body]`.  Sync packets
 * ride as user messages with the packet id itself. Reliability follows the
 * open.mp conventions: RPCs reliable-ordered on SyncRPC (2), sync packets
 * unreliable-sequenced on SyncPacket (1).
 */
import { OrderingChannel } from "../netcode/ids.js";
import type { RakNetClient } from "../raknet/client.js";
import { ID_RPC, encodeRpcPayload, parseRpcPayload } from "../raknet/protocol.js";

export class RakNetWire {
  private rpcCb: ((rpcId: number, body: Uint8Array) => void) | null = null;
  private packetCb: ((packetId: number, body: Uint8Array) => void) | null = null;

  constructor(private readonly raknet: RakNetClient) {
    // ONE subscription on the client (its userCb is a single slot) that fans
    // out to the RPC and packet subscribers below.
    this.raknet.onUserMessage((id, payload) => {
      if (id === ID_RPC) {
        if (this.rpcCb) {
          const parsed = parseRpcPayload(payload);
          if (parsed) this.rpcCb(parsed.rpcId, parsed.body);
        }
        return;
      }
      if (id >= 200 && this.packetCb) this.packetCb(id, payload);
    });
  }

  sendRpc(rpcId: number, body: Uint8Array, reliability: "reliable" | "reliableOrdered" = "reliableOrdered"): void {
    // sendUserMessage prepends the id byte, so hand it the envelope minus its
    // leading ID_RPC byte
    this.raknet.sendUserMessage(
      ID_RPC,
      encodeRpcPayload(rpcId, body).subarray(1),
      reliability,
      reliability === "reliable" ? 0 : OrderingChannel.SyncRPC,
    );
  }

  sendPacket(packetId: number, body: Uint8Array): void {
    this.raknet.sendUserMessage(
      packetId,
      body,
      "unreliableSequenced",
      OrderingChannel.SyncPacket,
    );
  }

  onRpc(cb: (rpcId: number, body: Uint8Array) => void): void {
    this.rpcCb = cb;
  }

  onPacket(cb: (packetId: number, body: Uint8Array) => void): void {
    this.packetCb = cb;
  }
}
