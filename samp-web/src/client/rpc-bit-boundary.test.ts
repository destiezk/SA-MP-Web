import assert from "node:assert/strict";
import test from "node:test";

import { BitStream } from "../netcode/bitstream.js";
import { CreateObjectCodec, ObjectMaterialType, SetPlayerObjectMaterialCodec } from "../netcode/index.js";
import type { RakNetClient, UserMessageHandler } from "../raknet/client.js";
import { ID_RPC } from "../raknet/protocol.js";
import { RakNetWire } from "./raknet-wire.js";
import { SampSession, type WorldEvent } from "./samp-session.js";

function fixture(): { receive(rpcId: number, body: Uint8Array, bits: number): void; events: WorldEvent[] } {
  let incoming: UserMessageHandler | undefined;
  const raknet = {
    onUserMessage(cb: UserMessageHandler): void { incoming = cb; },
  } as unknown as RakNetClient;
  const session = new SampSession(new RakNetWire(raknet), { name: "bit-boundary", token: 42 });
  const events: WorldEvent[] = [];
  session.onWorldEvent(event => events.push(event));
  return {
    events,
    receive(rpcId, body, bits): void {
      // RakPeer::HandleRPCPacket reads the body with ReadBits(..., false): its
      // final partial byte remains MSB aligned when cast into a BitStream.
      const envelope = new BitStream();
      envelope.writeU8(rpcId);
      envelope.writeCompressedU32(bits);
      envelope.writeBits(body, bits, false);
      incoming!(ID_RPC, envelope.toBytes(), 2);
    },
  };
}

// Real open.mp RPC84 from /objtext: 22 bytes of material fields, a 10-bit
// compressed-u16 length, then 176 Huffman bits. The old RPC parser changed
// the last byte 0x40 into 0x01 and decoded an extra 'p'.
const nativeMaterial = Buffer.from(
  "060002018205417269616c3001ffffffff502010ff01ac2ac5457df79d86beea952558c9a950cd7a92acaf552540",
  "hex",
);

test("real RPC84 material text preserves the native final two Huffman bits", () => {
  const { events, receive } = fixture();
  receive(84, nativeMaterial, 362);
  assert.equal(events.length, 1);
  const material = events[0];
  assert.ok(material.type === "objectMaterial");
  assert.equal(material.data.MaterialData.textOrTXD, "SA-MP\nMATERIAL TEXT");
});

test("initial CreateObject text materials preserve non-byte-aligned RPC tails", () => {
  const { events, receive } = fixture();
  const material = SetPlayerObjectMaterialCodec.decode!(new BitStream(nativeMaterial))!;
  const body = CreateObjectCodec.encode!({
    ObjectID: 6, ModelID: 1502, Position: { x: 1, y: 2, z: 3 }, Rotation: { x: 0, y: 0, z: 0 },
    DrawDistance: 100, CameraCollision: true,
    AttachmentData: { type: 0, id: 0, offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, syncRotation: false },
    MaterialsCount: 1, Materials: [material.MaterialData], isDL: true,
  });
  assert.equal(body.getNumberOfBitsUsed() % 8, 2);
  receive(44, body.toBytes(), body.getNumberOfBitsUsed());
  const object = events[0];
  assert.ok(object?.type === "objectCreate");
  assert.equal(object.data.Materials[0].textOrTXD, "SA-MP\nMATERIAL TEXT");
});

test("RPC text preserves legitimate trailing p, spaces, newlines, and empty values", () => {
  for (const text of ["SA-MP\nMATERIAL TEXTp", "trailing  ", "line\n", "", "p"]) {
    const { events, receive } = fixture();
    const material = SetPlayerObjectMaterialCodec.decode!(new BitStream(nativeMaterial))!;
    material.MaterialData.type = ObjectMaterialType.Text;
    material.MaterialData.textOrTXD = text;
    const body = SetPlayerObjectMaterialCodec.encode!(material);
    receive(84, body.toBytes(), body.getNumberOfBitsUsed());
    const event = events[0];
    assert.ok(event?.type === "objectMaterial");
    assert.equal(event.data.MaterialData.textOrTXD, text);
  }
});
