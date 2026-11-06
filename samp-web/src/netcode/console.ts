/**
 * Port of Shared/NetCode/console.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, PACKET } from "./ids.js";

export interface PlayerRconCommand { cmd: string; }
export const PlayerRconCommandCodec: NetCodec<PlayerRconCommand> = {
  name: "PlayerRconCommand",
  id: PACKET.PlayerRconCommand,
  kind: NetworkPacketType.Packet,
  channel: OrderingChannel.Unordered,
  decode(bs) {
    const cmd = bs.readDynStr32();
    return cmd === null ? null : { cmd };
  },
  encode(p, bs = new BitStream()) {
    bs.writeDynStr32(p.cmd);
    return bs;
  },
};

export const consoleCodecs: NetCodec<never>[] = [
  PlayerRconCommandCodec,
] as unknown as NetCodec<never>[];
