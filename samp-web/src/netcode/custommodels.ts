/**
 * Port of Shared/NetCode/custommodels.hpp (open.mp).
 */
import { BitStream } from "./bitstream.js";
import type { NetCodec } from "./common.js";
import { NetworkPacketType, OrderingChannel, RPC } from "./ids.js";

const RPC_KIND = NetworkPacketType.RPC;

export interface ModelRequest {
  poolID: number;
  type: number;
  virtualWorld: number;
  baseId: number;
  newId: number;
  dffChecksum: number;
  txdChecksum: number;
  dffSize: number;
  txdSize: number;
  timeOn: number;
  timeOff: number;
  Count: number;
}
export const ModelRequestCodec: NetCodec<ModelRequest> = {
  name: "ModelRequest",
  id: RPC.ModelRequest,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const poolID = bs.readU32();
    const Count = bs.readI32();
    const type = bs.readU8();
    const virtualWorld = bs.readI32();
    const baseId = bs.readI32();
    const newId = bs.readI32();
    const dffChecksum = bs.readU32();
    const txdChecksum = bs.readU32();
    const dffSize = bs.readU32();
    const txdSize = bs.readU32();
    const timeOn = bs.readU8();
    const timeOff = bs.readU8();
    if (poolID === null || Count === null || type === null || virtualWorld === null || baseId === null ||
      newId === null || dffChecksum === null || txdChecksum === null || dffSize === null || txdSize === null ||
      timeOn === null || timeOff === null) {
      return null;
    }
    return { poolID, type, virtualWorld, baseId, newId, dffChecksum, txdChecksum, dffSize, txdSize, timeOn, timeOff, Count };
  },
  encode(p, bs = new BitStream()) {
    // NOTE: poolID (u32) comes FIRST, then Count (i32) — matches the header.
    bs.writeU32(p.poolID);
    bs.writeI32(p.Count);
    bs.writeU8(p.type);
    bs.writeI32(p.virtualWorld);
    bs.writeI32(p.baseId);
    bs.writeI32(p.newId);
    bs.writeU32(p.dffChecksum);
    bs.writeU32(p.txdChecksum);
    bs.writeU32(p.dffSize);
    bs.writeU32(p.txdSize);
    bs.writeU8(p.timeOn);
    bs.writeU8(p.timeOff);
    return bs;
  },
};

export interface ModelUrl {
  downloadLink: string;
  fileType: number;
  fileChecksum: number;
}
export const ModelUrlCodec: NetCodec<ModelUrl> = {
  name: "ModelUrl",
  id: RPC.ModelUrl,
  kind: RPC_KIND,
  channel: OrderingChannel.DownloadRequest,
  decode(bs) {
    const magic = bs.readU8();
    const fileType = bs.readU8();
    const fileChecksum = bs.readU32();
    const downloadLink = bs.readDynStr8();
    if (magic !== 6 || fileType === null || fileChecksum === null || downloadLink === null) return null;
    return { downloadLink, fileType, fileChecksum };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU8(6); // fixed marker byte
    bs.writeU8(p.fileType);
    bs.writeU32(p.fileChecksum);
    bs.writeDynStr8(p.downloadLink);
    return bs;
  },
};

export interface DownloadCompleted {}
export const DownloadCompletedCodec: NetCodec<DownloadCompleted> = {
  name: "DownloadCompleted",
  id: RPC.DownloadCompleted,
  kind: RPC_KIND,
  channel: OrderingChannel.DownloadRequest,
  decode() {
    return {};
  },
  encode(_p, bs = new BitStream()) {
    return bs;
  },
};

export interface FinishDownload {}
export const FinishDownloadCodec: NetCodec<FinishDownload> = {
  name: "FinishDownload",
  id: RPC.FinishDownload,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode() {
    return {};
  },
};

export interface RequestTXD { checksum: number; }
export const RequestTXDCodec: NetCodec<RequestTXD> = {
  name: "RequestTXD",
  id: RPC.RequestTXD,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const checksum = bs.readU32();
    return checksum === null ? null : { checksum };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.checksum);
    return bs;
  },
};

export interface RequestDFF { checksum: number; }
export const RequestDFFCodec: NetCodec<RequestDFF> = {
  name: "RequestDFF",
  id: RPC.RequestDFF,
  kind: RPC_KIND,
  channel: OrderingChannel.SyncRPC,
  decode(bs) {
    const checksum = bs.readU32();
    return checksum === null ? null : { checksum };
  },
  encode(p, bs = new BitStream()) {
    bs.writeU32(p.checksum);
    return bs;
  },
};

export const custommodelsCodecs: NetCodec<never>[] = [
  ModelRequestCodec,
  ModelUrlCodec,
  DownloadCompletedCodec,
  FinishDownloadCodec,
  RequestTXDCodec,
  RequestDFFCodec,
] as unknown as NetCodec<never>[];
