import type { Transport } from '@samp-web/raknet/transport.js';
import type { WorkerConnectOptions } from '@samp-web/worker/protocol.js';

import {
  type ChatMessage,
  type CheckpointEvent,
  type ClassInfo,
  type GangZoneEvent,
  type MapIconEvent,
  type MenuEvent,
  quatFromZAngle,
  type RemoteUpdate,
  type TextdrawEvent,
  type TextdrawSelectEvent,
  type TextLabelEvent,
  type WorldStateEvent,
} from '@samp-web/client/samp-session.js';
import { BitStream, colour } from '@samp-web/netcode/bitstream.js';
import {
  FlashGangZoneCodec,
  GivePlayerMoneyCodec,
  PlayerBeginTextDrawSelectCodec,
  PlayerFootSyncCodec,
  PlayerHideTextDrawCodec,
  PlayerHideTextLabelCodec,
  type PlayerInit,
  PlayerInitCodec,
  PlayerInitMenuCodec,
  PlayerJoinCodec,
  PlayerMarkersSyncCodec,
  PlayerRequestClassResponseCodec,
  PlayerRequestSpawnResponseCodec,
  PlayerShowMenuCodec,
  PlayerShowTextDrawCodec,
  PlayerShowTextLabelCodec,
  PlayerStreamOutCodec,
  PlayerTextDrawSetStringCodec,
  RemovePlayerMapIconCodec,
  SendClientMessageCodec,
  SetCheckpointCodec,
  SetPlayerFightingStyleCodec,
  SetPlayerInteriorCodec,
  SetPlayerMapIconCodec,
  SetPlayerPositionCodec,
  SetPlayerWeatherCodec,
  SetPlayerWorldTimeCodec,
  SetRaceCheckpointCodec,
  ShowGangZoneCodec,
} from '@samp-web/netcode/index.js';
import { PlayerStatsSyncCodec } from '@samp-web/netcode/index.js';
import {
  AckRangeList,
  deobfuscateDatagram,
  encodeDatagram,
  encodeRpcPayload,
  isReliable,
  MessageId,
  parseDatagram,
  parseRpcPayload,
  type RaknetMessage,
  Reliability,
  SAMP_PETARDED,
} from '@samp-web/raknet/protocol.js';
import { SAMP_AUTH_TABLE } from '@samp-web/raknet/tables.js';
import { SampWorkerClient } from '@samp-web/worker/samp-client.js';
import { describe, expect, it, vi } from 'vitest';

import { MpConnection } from './mp-connection';

const SERVER_PORT = 7777;
const OTHER_PLAYER = 3;

/** In-process datagram pipe: client sends land in the fake server, server sends land in the client. */
class LoopbackTransport implements Transport {
  readonly mtu = 1500;

  private receiveCb: ((bytes: Uint8Array, addr: string) => void) | null = null;

  constructor(private readonly deliver: (bytes: Uint8Array) => void) {}

  close(): void {
    /* nothing to close */
  }

  onReceive(cb: (bytes: Uint8Array, addr: string) => void): void {
    this.receiveCb = cb;
  }

  receive(bytes: Uint8Array): void {
    this.receiveCb?.(bytes, '127.0.0.1:7777');
  }

  send(bytes: Uint8Array): void {
    queueMicrotask(() => this.deliver(bytes));
  }
}

/**
 * Minimal open.mp-flavoured server (adapted from samp-web's raknet client
 * tests): offline handshake incl. the connection cookie, the auth-table
 * challenge, ID_CONNECTION_REQUEST_ACCEPTED with a fixed token, and just
 * enough of the SAMP welcome burst (PlayerJoin + PlayerInit + class/spawn
 * responses) to drive the session machine to `spawned`.
 */
class FakeSampServer {
  showNameTags = true;
  private readonly acks = new AckRangeList();
  private client: LoopbackTransport | null = null;
  private cookie = 0xc0de;
  private nextMessageNumber = 0;
  private orderedIndex = 0;
  private pendingAuthRecv = '';
  private sequencedIndex = 0;
  private stage: 'connected' | 'waitAuth' | 'waitConnReq' | 'waitOpen' = 'waitOpen';
  private readonly token = 0x11223344;
  /** Client->server sync packets (id byte included): 207 foot sync, 205 stats sync, ... */
  readonly playerPackets: Uint8Array[] = [];
  /** Menu replies (RPC 132 select row / 140 exit) the client sent: [rpcId, body]. */
  readonly menuReplies: Array<[number, Uint8Array]> = [];
  /** Class ids of every incoming PlayerRequestClass RPC (the manual-selection oracle). */
  readonly requestedClasses: number[] = [];

  attach(transport: LoopbackTransport): void {
    this.client = transport;
  }

  /** Test seam: queue one raw sync packet (id byte included) to the client. */
  queuePacketForTest(bytes: Uint8Array): void {
    this.queue(bytes, Reliability.UNRELIABLE_SEQUENCED, 1);
  }

  /** Test seam: queue one raw RPC to the client as if a script had sent it. */
  queueRpcForTest(rpcId: number, body: Uint8Array): void {
    this.queue(encodeRpcPayload(rpcId, body), Reliability.RELIABLE_ORDERED, 2);
  }

  handle(wire: Uint8Array): void {
    const payload = deobfuscateDatagram(wire, SERVER_PORT);
    if (payload === null) {
      return;
    }
    if (this.stage === 'waitOpen' && payload.length === 3 && payload[0] === MessageId.ID_OPEN_CONNECTION_REQUEST) {
      const sent = payload[1] | (payload[2] << 8);
      if ((sent ^ SAMP_PETARDED) !== this.cookie) {
        this.raw(new Uint8Array([MessageId.ID_OPEN_CONNECTION_COOKIE, this.cookie & 0xff, (this.cookie >> 8) & 0xff]));

        return;
      }
      this.stage = 'waitConnReq';
      this.raw(new Uint8Array([MessageId.ID_OPEN_CONNECTION_REPLY, 0]));

      return;
    }
    let datagram;
    try {
      datagram = parseDatagram(payload);
    } catch {
      return;
    }
    for (const message of datagram.messages) {
      if (isReliable(message.reliability)) {
        this.acks.insert(message.messageNumber);
      }
      this.onMessage(message.data);
    }
  }

  private onMessage(data: Uint8Array): void {
    if (data.length === 0) {
      return;
    }
    switch (data[0]) {
      case 20 /* ID_RPC */: {
        const parsed = parseRpcPayload(data.subarray(1));
        if (parsed !== null) {
          this.onRpc(parsed.rpcId, parsed.body);
        }

        return;
      }
      case MessageId.ID_AUTH_KEY: {
        if (this.stage !== 'waitAuth') {
          return;
        }
        const response = new TextDecoder().decode(data.subarray(2, 2 + data[1]));
        expect(response).toBe(this.pendingAuthRecv);
        this.stage = 'connected';
        const accepted = new Uint8Array(13);
        const view = new DataView(accepted.buffer);
        accepted[0] = MessageId.ID_CONNECTION_REQUEST_ACCEPTED;
        view.setUint32(1, 0x7f000001, true); // client IP (127.0.0.1)
        view.setUint16(5, 50000, true); // client port (unused by the client)
        view.setUint16(7, 1, true); // player index
        view.setUint32(9, this.token, true);
        this.queue(accepted, Reliability.RELIABLE, 0);

        return;
      }
      case MessageId.ID_CONNECTION_REQUEST: {
        const entry = SAMP_AUTH_TABLE[7];
        this.pendingAuthRecv = entry.recv;
        const challenge = new Uint8Array(2 + entry.send.length + 1);
        challenge[0] = MessageId.ID_AUTH_KEY;
        challenge[1] = entry.send.length + 1;
        for (let i = 0; i < entry.send.length; i++) {
          challenge[2 + i] = entry.send.charCodeAt(i);
        }
        this.stage = 'waitAuth';
        this.queue(challenge, Reliability.RELIABLE, 0);

        return;
      }
      case MessageId.ID_NEW_INCOMING_CONNECTION:
        return; // RakNet connected; the SAMP PlayerConnect RPC follows
      default:
        if (data[0] >= 200) {
          this.playerPackets.push(data); // sync packets for the money/stats assertions
        }

        return;
    }
  }

  private onRpc(rpcId: number, body: Uint8Array): void {
    if (rpcId === 132 || rpcId === 140) {
      this.menuReplies.push([rpcId, body]);
    }
    switch (rpcId) {
      case 25: {
        // Welcome burst: an already-connected player + our init.
        this.queue(
          encodeRpcPayload(
            137,
            PlayerJoinCodec.encode!({
              Col: colour(255, 0, 0),
              IsNPC: 0,
              Name: 'otherguy',
              PlayerID: OTHER_PLAYER,
            }).toBytes(),
          ),
          Reliability.RELIABLE_ORDERED,
          2,
        );
        this.queue(
          encodeRpcPayload(139, PlayerInitCodec.encode!({ ...buildInit(), ShowNameTags: this.showNameTags }).toBytes()),
          Reliability.RELIABLE_ORDERED,
          2,
        );

        return;
      }
      case 52: {
        // Spawned: stream one foot-sync packet for the other player + a chat line
        // + a money award (RPC 18) for the money-model assertions.
        this.queue(
          encodeRpcPayload(18, GivePlayerMoneyCodec.encode!({ Money: 1000 }).toBytes()),
          Reliability.RELIABLE_ORDERED,
          2,
        );
        // The textdraw proof set (RPC 134 show + 105 setString): decoded and
        // relayed verbatim on the connection's textdraw bus.
        this.queue(
          encodeRpcPayload(
            134,
            PlayerShowTextDrawCodec.encode!({
              Alignment: 2,
              BackgroundColour: colour(0, 0, 0, 0xff),
              BoxColour: colour(0, 0, 0, 0x80),
              Color1: -1,
              Color2: -1,
              LetterColour: colour(0x9c, 0x16, 0x34, 0xff),
              LetterSize: { x: 0.5, y: 1 },
              Model: 0,
              Outline: 2,
              PlayerTextDraw: false,
              Position: { x: 500, y: 150 },
              Proportional: true,
              Rotation: { x: 0, y: 0, z: 0 },
              Selectable: false,
              Shadow: 1,
              Style: 2,
              Text: 'DERBY PROOF',
              TextDrawID: 12,
              TextSize: { x: 200, y: 20 },
              UseBox: false,
              Zoom: 1,
            }).toBytes(),
          ),
          Reliability.RELIABLE_ORDERED,
          2,
        );
        this.queue(
          encodeRpcPayload(
            105,
            PlayerTextDrawSetStringCodec.encode!({
              PlayerTextDraw: false,
              Text: 'CHANGED 7',
              TextDrawID: 12,
            }).toBytes(),
          ),
          Reliability.RELIABLE_ORDERED,
          2,
        );
        this.queue(
          PlayerFootSyncCodec.encode!({
            AnimationFlags: 0,
            AnimationID: 0,
            HealthArmour: { x: 100, y: 0 },
            Keys: 0,
            LeftRight: 0,
            PlayerID: OTHER_PLAYER,
            Position: { x: 2490, y: -1670, z: 13.3 },
            Rotation: quatFromZAngle(0.5),
            SpecialAction: 0,
            SurfingData: { id: 0, offset: { x: 0, y: 0, z: 0 }, type: 0 },
            UpDown: 0,
            Velocity: { x: 0, y: 0, z: 0 },
            WeaponAdditionalKey: 0,
          }).toBytes(),
          Reliability.UNRELIABLE_SEQUENCED,
          1,
        );
        this.queue(
          encodeRpcPayload(
            93,
            SendClientMessageCodec.encode!({
              Col: colour(255, 220, 0),
              Message: 'Welcome to the fake server',
            }).toBytes(),
          ),
          Reliability.RELIABLE_ORDERED,
          2,
        );

        return;
      }
      case 128: {
        // Class request (u16 classid): record it (the manual-selection test's
        // oracle) and answer with a per-class skin so each reply is identifiable.
        const classId = new BitStream(body).readU16() ?? 0;
        this.requestedClasses.push(classId);
        this.queue(
          encodeRpcPayload(
            128,
            PlayerRequestClassResponseCodec.encode!({
              Ammos: [0, 0, 0],
              CustomModelID: 0,
              IsDL: false,
              ModelID: 100 + classId,
              Selectable: 1,
              Spawn: { x: 2495, y: -1675, z: 13.4 },
              TeamID: 0,
              Unknown1: 0,
              Weapons: [0, 0, 0],
              ZAngle: 1.57,
            }).toBytes(),
          ),
          Reliability.RELIABLE_ORDERED,
          2,
        );

        return;
      }
      case 129: {
        this.queue(
          encodeRpcPayload(129, PlayerRequestSpawnResponseCodec.encode!({ Allow: 1 }).toBytes()),
          Reliability.RELIABLE_ORDERED,
          2,
        );

        return;
      }
      default:
        return;
    }
  }

  private queue(data: Uint8Array, reliability: number, channel: number): void {
    const message: RaknetMessage = {
      data,
      messageNumber: this.nextMessageNumber++ & 0xffff,
      orderingChannel: channel,
      orderingIndex:
        reliability === Reliability.RELIABLE_ORDERED ? this.orderedIndex++ & 0xffff : this.sequencedIndex++ & 0xffff,
      reliability,
    };
    this.raw(encodeDatagram([message], this.acks.size > 0 ? this.acks : null));
  }

  private raw(bytes: Uint8Array): void {
    this.client?.receive(bytes);
  }
}

function buildInit(): PlayerInit {
  return {
    AllowInteriorWeapons: 0,
    DisableInteriorEnterExits: 0,
    DisableNameTagLOS: 0,
    EnableStuntBonus: 0,
    EnableVehicleFriendlyFire: 0,
    EnableZoneNames: 0,
    InCarRate: 40,
    Instagib: 0,
    LagCompensation: 1,
    LanMode: 0,
    LimitGlobalChatRadius: 200,
    ManualVehicleEngineAndLights: 0,
    Multiplier: 10,
    OnFootRate: 40,
    PlayerID: 7,
    ServerName: 'fake',
    SetDeathDropAmount: 500,
    SetGravity: 0.008,
    SetNameTagDrawDistance: 70,
    SetSpawnInfoCount: 6,
    SetWeather: 1,
    SetWorldTime: 12,
    ShowNameTags: 1,
    ShowPlayerMarkers: 1,
    UseLimitGlobalChatRadius: 0,
    UsePlayerPedAnims: 0,
    VehicleModels: new Uint8Array(212),
    WeaponRate: 30,
  } as unknown as PlayerInit;
}

describe('MpConnection', () => {
  describe('negative cases', () => {
    it('reports missing secure randomness before allocating an RTC session', async () => {
      vi.stubGlobal('Worker', class {});
      vi.stubGlobal('crypto', {});
      const connection = new MpConnection();
      try {
        await connection.connect({ connectionType: 'webrtc', host: '127.0.0.1', name: 'tester', port: SERVER_PORT });
        expect(connection.status().connection).toBe('closed');
        expect(connection.status().detail).toContain('supported browser or an HTTPS origin');
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });

    it('refuses RTC without a worker instead of moving session timers onto the main thread', async () => {
      vi.stubGlobal('Worker', undefined);
      const connection = new MpConnection();
      try {
        await connection.connect({ connectionType: 'webrtc', host: '127.0.0.1', name: 'tester', port: SERVER_PORT });
        expect(connection.status()).toMatchObject({
          connection: 'closed',
          detail: 'WebRTC multiplayer requires a dedicated Worker',
        });
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });

    it('rejects invalid bridge schemes without opening any session', async () => {
      const connection = new MpConnection();
      await connection.connect({
        bridgeUrl: 'https://bridge.test/relay',
        host: '127.0.0.1',
        name: 'tester',
        port: SERVER_PORT,
      });
      expect(connection.status()).toMatchObject({
        connection: 'closed',
        detail: 'bridge URL must use ws:// or wss://',
      });
    });

    it('records the failure when the handshake cannot complete', async () => {
      // A transport whose sends go nowhere: the handshake keeps retrying until
      // its 10 s deadline — assert the in-flight state, then tear down (the
      // teardown rejection is caught inside connect()).
      const connection = new MpConnection();
      const connectPromise = connection.connect({
        host: '127.0.0.1',
        name: 'webclient',
        port: SERVER_PORT,
        transport: new LoopbackTransport(() => undefined),
      });
      await Promise.resolve(); // let the first (dropped) open request go out

      expect(connection.status().connection).toBe('connecting');
      connection.disconnect();
      await connectPromise;
      expect(connection.status().connection).toBe('closed');
    });
  });

  describe('positive cases', () => {
    it('keeps unavailable intent neutral across direct connection lifetimes and resumes only fresh input', async () => {
      const connection = new MpConnection();
      connection.setInputAvailable(false);
      const state = { health: 100, keys: 8, leftRight: 128, position: { x: 2453, y: -1655, z: 14 }, upDown: 128 };
      try {
        for (let lifetime = 0; lifetime < 2; lifetime++) {
          const server = new FakeSampServer();
          const transport = new LoopbackTransport((bytes) => server.handle(bytes));
          server.attach(transport);
          await connection.connect({ host: '127.0.0.1', name: 'availability', port: SERVER_PORT, transport });
          await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
          connection.setLocalState(state);
          const lastFoot = (): null | ReturnType<NonNullable<typeof PlayerFootSyncCodec.decode>> => {
            const packet = [...server.playerPackets].reverse().find((bytes) => bytes[0] === 207);

            return packet ? PlayerFootSyncCodec.decode!(new BitStream(packet.subarray(1))) : null;
          };
          await vi.waitFor(() => expect(lastFoot()?.Keys).toBe(0));
          connection.setInputAvailable(true);
          const count = server.playerPackets.length;
          await vi.waitFor(() => expect(server.playerPackets.length).toBeGreaterThan(count));
          expect(lastFoot()?.Keys).toBe(0);
          connection.setLocalState(state);
          await vi.waitFor(() => expect(lastFoot()?.Keys).toBe(8));
          connection.setInputAvailable(false);
          await vi.waitFor(() => expect(lastFoot()?.Keys).toBe(0));
          connection.disconnect();
        }
        expect(state.keys).toBe(8);
      } finally {
        connection.disconnect();
      }
    });

    it('forwards pre-connect unavailable state and later boundaries into each worker facade', async () => {
      vi.stubGlobal('Worker', class {});
      const values: boolean[] = [];
      const connect = vi.spyOn(SampWorkerClient.prototype, 'connect').mockImplementation(() => undefined);
      const availability = vi.spyOn(SampWorkerClient.prototype, 'setInputAvailable').mockImplementation((value) => {
        values.push(value);
      });
      const connection = new MpConnection();
      try {
        connection.setInputAvailable(false);
        const options = {
          bridgeUrl: 'ws://bridge.test/relay',
          host: '127.0.0.1',
          name: 'availability',
          port: SERVER_PORT,
        };
        await connection.connect(options);
        connection.setInputAvailable(true);
        connection.setInputAvailable(false);
        connection.disconnect();
        await connection.connect(options);
        expect(values).toEqual([false, true, false, false]);
      } finally {
        connection.disconnect();
        availability.mockRestore();
        connect.mockRestore();
        vi.unstubAllGlobals();
      }
    });

    it('keeps WS the default and forwards proxy paths/query with unique RTC signal rooms', async () => {
      vi.stubGlobal('Worker', class {});
      const captured: WorkerConnectOptions[] = [];
      const connect = vi.spyOn(SampWorkerClient.prototype, 'connect').mockImplementation((options) => {
        captured.push(options);
      });
      const connection = new MpConnection();
      try {
        const options = {
          bridgeUrl: 'wss://bridge.test/relay?keep=1&signal=old',
          host: '127.0.0.1',
          name: 'tester',
          port: SERVER_PORT,
        };
        await connection.connect(options);
        expect(captured[0].connectionType).toBeUndefined();
        const ws = new URL(captured[0].url);
        expect(ws.pathname).toBe('/relay');
        expect(ws.searchParams.get('keep')).toBe('1');
        expect(ws.searchParams.get('target')).toBe('127.0.0.1:7777');
        expect(ws.searchParams.has('signal')).toBe(false);
        await connection.connect({ ...options, connectionType: 'webrtc' });
        await connection.connect({ ...options, connectionType: 'webrtc' });
        const rtc = new URL(captured[1].url);
        expect(captured[1].connectionType).toBe('webrtc');
        expect(rtc.pathname).toBe('/relay');
        expect(rtc.searchParams.get('keep')).toBe('1');
        expect(rtc.searchParams.has('target')).toBe(false);
        expect(rtc.searchParams.get('signal')).toMatch(/^samp-/);
        expect(captured[1].url).not.toBe(captured[2].url);
      } finally {
        connection.disconnect();
        connect.mockRestore();
        vi.unstubAllGlobals();
      }
    });

    it('continues honoring an injected transport regardless of the selected bridge mode', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const connection = new MpConnection();
      try {
        await connection.connect({
          bridgeUrl: 'unused-invalid',
          connectionType: 'webrtc',
          host: '127.0.0.1',
          name: 'tester',
          port: SERVER_PORT,
          transport,
        });
        await vi.waitFor(() => {
          expect(connection.status().session).toBe('spawned');
        });
        expect(connection.session).not.toBeNull();
      } finally {
        connection.disconnect();
      }
    });

    it('walks the full stack to spawned and fires remote updates + chat', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const updates: RemoteUpdate[] = [];
      const chats: ChatMessage[] = [];
      connection.onRemoteUpdate((update) => updates.push(update));
      connection.onChat((message) => chats.push(message));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      await vi.waitFor(() => {
        expect(updates.length).toBeGreaterThan(0);
      });

      expect(updates[0].type).toBe('foot');
      expect(updates[0].playerId).toBe(OTHER_PLAYER);
      expect(chats[chats.length - 1].text).toBe('Welcome to the fake server');
      expect(connection.status().players).toBe(1); // the other player (ourselves not pooled)

      connection.disconnect();
      expect(connection.status().connection).toBe('closed');
    });

    it('rides the money flow: RPC 18 updates moneyOf/onMoney, pushes a 205 stats sync, exposes the death drop', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const moneyEvents: number[] = [];
      connection.onMoney((total) => moneyEvents.push(total));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      await vi.waitFor(() => {
        expect(connection.moneyOf()).toBe(1000); // RPC 18 arrived (sent on spawn)
      });

      // The seed (0 after the welcome burst) fires first, then the award.
      expect(moneyEvents).toEqual([0, 1000]);
      // SetDeathDropAmount straight from the PlayerInit fixture.
      expect(connection.deathDropAmount()).toBe(500);

      // The client re-pushed its total as packet 205 {Money, DrunkLevel: 0} —
      // byte-verified against the frozen codec's decode (the server's read).
      const statsSync = server.playerPackets.find((body) => body[0] === 205);
      expect(statsSync).toBeDefined();
      expect(PlayerStatsSyncCodec.decode!(new BitStream(statsSync!.subarray(1)))).toEqual({
        DrunkLevel: 0,
        Money: 1000,
      });

      connection.disconnect();
      expect(connection.status().connection).toBe('closed');
    });

    it('relays the textdraw RPCs decoded onto onTextdraw (134 show, 105 setString, 135 hide)', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const events: TextdrawEvent[] = [];
      connection.onTextdraw((event) => events.push(event));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      await vi.waitFor(() => {
        expect(events.length).toBeGreaterThanOrEqual(2); // the spawn burst's 134 + 105
      });

      // The hide the fake server never sent: inject one raw RPC through the server queue.
      server.queueRpcForTest(135, PlayerHideTextDrawCodec.encode!({ PlayerTextDraw: false, TextDrawID: 12 }).toBytes());
      await vi.waitFor(() => {
        expect(events.length).toBe(3);
      });

      expect(events[0].type).toBe('show');
      expect(events[0].data).toEqual({
        Alignment: 2,
        BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
        BoxColour: { a: 0x80, b: 0, g: 0, r: 0 },
        Color1: -1,
        Color2: -1,
        LetterColour: { a: 0xff, b: 0x34, g: 0x16, r: 0x9c },
        LetterSize: { x: 0.5, y: 1 },
        Model: 0,
        Outline: 2,
        PlayerTextDraw: false,
        Position: { x: 500, y: 150 },
        Proportional: true,
        Rotation: { x: 0, y: 0, z: 0 },
        Selectable: false,
        Shadow: 1,
        Style: 2,
        Text: 'DERBY PROOF',
        TextDrawID: 12,
        TextSize: { x: 200, y: 20 },
        UseBox: false,
        Zoom: 1,
      });
      expect(events[1]).toEqual({
        data: { PlayerTextDraw: false, Text: 'CHANGED 7', TextDrawID: 12 },
        type: 'setString',
      });
      expect(events[2]).toEqual({ data: { PlayerTextDraw: false, TextDrawID: 12 }, type: 'hide' });

      connection.disconnect();
      expect(connection.status().connection).toBe('closed');
    });
    it('relays RPC 83 selection begin/end onto onTextdrawSelect and ends it on a local cancel', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const events: TextdrawSelectEvent[] = [];
      connection.onTextdrawSelect((event) => events.push(event));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      expect(connection.textdrawSelectOf()).toBeNull();

      const hover = colour(255, 128, 0, 200);
      server.queueRpcForTest(83, PlayerBeginTextDrawSelectCodec.encode!({ Col: hover, Enable: true }).toBytes());
      await vi.waitFor(() => {
        expect(connection.textdrawSelectOf()).toEqual({ hoverColour: hover });
      });

      connection.cancelTextdrawSelect();
      expect(connection.textdrawSelectOf()).toBeNull();
      expect(events).toEqual([{ hoverColour: hover, type: 'begin' }, { type: 'end' }]);

      connection.disconnect();
    });

    it('relays RPC 76/77 onto onMenu/menuOf and replies 132 / 140 once with the one-byte row', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const events: MenuEvent[] = [];
      connection.onMenu((event) => events.push(event));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      expect(connection.menuOf()).toBeNull();
      connection.selectMenuRow(0, 5); // no menu yet: nothing goes out
      connection.exitMenu(5);

      server.queueRpcForTest(
        76,
        PlayerInitMenuCodec.encode!({
          ColumnHeaders: ['Item', ''],
          ColumnItemCount: [2, 0],
          Col1Width: 120,
          Col2Width: 0,
          HasTwoColumns: false,
          MenuEnabled: true,
          MenuID: 5,
          MenuItems: [['Pistol', 'Armour'], []],
          Position: { x: 100, y: 80 },
          RowEnabled: [true, false, true, true, true, true, true, true, true, true, true, true],
          Title: 'Shop',
        }).toBytes(),
      );
      server.queueRpcForTest(77, PlayerShowMenuCodec.encode!({ MenuID: 5 }).toBytes());
      await vi.waitFor(() => {
        expect(connection.menuOf()?.title).toBe('Shop');
      });
      connection.selectMenuRow(1, 5); // disabled row: no reply
      connection.selectMenuRow(0, 6); // an answer to a menu that is not the active one: no reply
      connection.selectMenuRow(0, 5);
      connection.exitMenu(5); // already closed by the select: no second reply
      expect(connection.menuOf()).toBeNull();
      expect(events.map((event) => event.type)).toEqual(['show', 'hide']);
      await vi.waitFor(() => {
        expect(server.menuReplies.length).toBeGreaterThanOrEqual(1);
      });
      await new Promise((resolve) => setTimeout(resolve, 60)); // a wrongly sent second reply would land by now
      expect(server.menuReplies.map(([id, body]) => [id, [...body]])).toEqual([[132, [0]]]);

      connection.disconnect();
    });

    it('rides the world-state flow: PlayerInit seeds it, RPC 152/94/156/12 drive onWorldState + the accessors', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const events: WorldStateEvent[] = [];
      connection.onWorldState((state) => events.push(state));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      // The welcome burst (buildInit: SetWeather 1, SetWorldTime 12h, gravity 0.008).
      await vi.waitFor(() => {
        expect(events.length).toBeGreaterThanOrEqual(3);
      });
      expect(events[0]).toEqual({ kind: 'weather', weather: 1 });
      expect(events[1]).toEqual({ kind: 'worldTime', minutes: 720 });
      expect(events[2].kind).toBe('gravity'); // f32 on the wire — 0.008 is not exact
      if (events[2].kind === 'gravity') {
        expect(events[2].gravity).toBeCloseTo(0.008, 6);
      }
      expect(connection.weather()).toBe(1);
      expect(connection.worldTime()).toBe(720);

      // The live RPCs, injected through the fake server's queue.
      server.queueRpcForTest(152, SetPlayerWeatherCodec.encode!({ WeatherID: 16 }).toBytes());
      server.queueRpcForTest(94, SetPlayerWorldTimeCodec.encode!({ Time: 6 }).toBytes());
      server.queueRpcForTest(156, SetPlayerInteriorCodec.encode!({ Interior: 5 }).toBytes());
      server.queueRpcForTest(12, SetPlayerPositionCodec.encode!({ Pos: { x: 2495, y: -1675, z: 13.4 } }).toBytes());
      await vi.waitFor(() => {
        expect(events.length).toBe(7);
      });
      expect(events.slice(3)).toEqual([
        { kind: 'weather', weather: 16 },
        { kind: 'worldTime', minutes: 360 },
        { interior: 5, kind: 'interior' },
        { kind: 'position', position: { x: 2495, y: -1675, z: 13.399999618530273 } }, // f32 on the wire
      ]);
      expect(connection.weather()).toBe(16);
      expect(connection.worldTime()).toBe(360);
      expect(connection.interior()).toBe(5);

      connection.disconnect();
      expect(connection.status().connection).toBe('closed');
    });

    it('rides the manual class-selection flow: onClassInfo, requestClass cycle, requestSpawn hides the panel', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const infos: ClassInfo[] = [];
      connection.onClassInfo((info) => infos.push(info));

      await connection.connect({
        classSelection: true,
        host: '127.0.0.1',
        name: 'webclient',
        port: SERVER_PORT,
        transport,
      });
      // The session auto-requested class 0 after PlayerInit; the reply is the
      // first classInfo, the panel is up, and NO spawn has been requested.
      await vi.waitFor(() => {
        expect(connection.classInfoOf()?.classId).toBe(0);
      });
      await vi.waitFor(() => {
        expect(connection.isSelectingClass()).toBe(true);
      });
      expect(infos[0]).toMatchObject({ ModelID: 100, Selectable: 1, TeamID: 0 });
      expect(connection.status().session).toBe('classSelection');
      expect(server.requestedClasses).toEqual([0]);
      expect(connection.classCount()).toBe(6); // PlayerInit.SetSpawnInfoCount

      // The ◀ ▶ cycle: each requestClass pairs with the next classInfo reply.
      connection.requestClass(3);
      await vi.waitFor(() => {
        expect(connection.classInfoOf()?.classId).toBe(3);
      });
      expect(connection.classInfoOf()?.ModelID).toBe(103);
      expect(server.requestedClasses).toEqual([0, 3]);
      expect(connection.isSelectingClass()).toBe(true);

      // ENTER: the spawn completes, foot sync flows, the panel hides.
      connection.requestSpawn();
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      expect(connection.isSelectingClass()).toBe(false);
      await vi.waitFor(() => {
        expect(server.playerPackets.some((body) => body[0] === 207)).toBe(true);
      });

      connection.disconnect();
      expect(connection.status().connection).toBe('closed');
    });

    it('default mode auto-spawns (no class panel) even though classInfo still flows', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const infos: ClassInfo[] = [];
      connection.onClassInfo((info) => infos.push(info));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });
      expect(connection.isSelectingClass()).toBe(false);
      expect(infos[0]?.classId).toBe(0);

      connection.disconnect();
      expect(connection.status().connection).toBe('closed');
    });

    it('rides the world-marker flow: labels, gang zones (flash), checkpoints, map icons', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);

      const connection = new MpConnection();
      const labels: TextLabelEvent[] = [];
      const zones: GangZoneEvent[] = [];
      const checkpoints: CheckpointEvent[] = [];
      const icons: MapIconEvent[] = [];
      connection.onTextLabel((event) => labels.push(event));
      connection.onGangZone((event) => zones.push(event));
      connection.onCheckpoint((event) => checkpoints.push(event));
      connection.onMapIcon((event) => icons.push(event));

      await connection.connect({ host: '127.0.0.1', name: 'webclient', port: SERVER_PORT, transport });
      await vi.waitFor(() => {
        expect(connection.status().session).toBe('spawned');
      });

      // Text labels (36 show + 58 hide, per-player namespace).
      server.queueRpcForTest(
        36,
        PlayerShowTextLabelCodec.encode!({
          Col: colour(0, 255, 0, 0xaa),
          DrawDistance: 200,
          LOS: true,
          PlayerAttachID: 0xffff,
          PlayerTextLabel: true,
          Position: { x: 1, y: 2, z: 3 },
          Text: '{00FF00}hi',
          TextLabelID: 3,
          VehicleAttachID: 0xffff,
        }).toBytes(),
      );
      await vi.waitFor(() => {
        expect(connection.textLabelsOf().size).toBe(1);
      });
      expect(labels[0]).toMatchObject({ type: 'show' });
      expect(connection.textLabelsOf().get(1024 + 3)).toMatchObject({ Text: '{00FF00}hi' });
      server.queueRpcForTest(58, PlayerHideTextLabelCodec.encode!({ PlayerTextLabel: true, TextLabelID: 3 }).toBytes());
      await vi.waitFor(() => {
        expect(connection.textLabelsOf().size).toBe(0);
      });

      // Gang zones (108 show + 121 flash + 120 hide).
      server.queueRpcForTest(
        108,
        ShowGangZoneCodec.encode!({
          Col: colour(255, 0, 0, 0x80),
          ID: 9,
          Max: { x: 40, y: 40 },
          Min: { x: 0, y: 0 },
        }).toBytes(),
      );
      await vi.waitFor(() => {
        expect(connection.gangZonesOf().size).toBe(1);
      });
      server.queueRpcForTest(121, FlashGangZoneCodec.encode!({ Col: colour(0, 0, 255, 0x80), ID: 9 }).toBytes());
      await vi.waitFor(() => {
        expect(connection.gangZonesOf().get(9)?.FlashColor).toMatchObject({ b: 255 });
      });

      // Checkpoints (107 set + 37 disable + 38 race + 39 disable).
      server.queueRpcForTest(107, SetCheckpointCodec.encode!({ position: { x: 1, y: 2, z: 3 }, size: 5 }).toBytes());
      await vi.waitFor(() => {
        expect(connection.checkpointOf()).toMatchObject({ size: 5 });
      });
      server.queueRpcForTest(
        38,
        SetRaceCheckpointCodec.encode!({
          nextPosition: { x: 11, y: 2, z: 3 },
          position: { x: 1, y: 2, z: 3 },
          size: 6,
          type: 0,
        }).toBytes(),
      );
      await vi.waitFor(() => {
        expect(connection.raceCheckpointOf()).toMatchObject({ size: 6 });
      });
      server.queueRpcForTest(37, new Uint8Array(0));
      server.queueRpcForTest(39, new Uint8Array(0));
      await vi.waitFor(() => {
        expect(connection.checkpointOf()).toBeNull();
        expect(connection.raceCheckpointOf()).toBeNull();
      });

      // Map icons (56 set + 144 remove).
      server.queueRpcForTest(
        56,
        SetPlayerMapIconCodec.encode!({
          Col: colour(255, 0, 0),
          IconID: 1,
          Pos: { x: 9, y: 9, z: 3 },
          Style: 0,
          Type: 12,
        }).toBytes(),
      );
      await vi.waitFor(() => {
        expect(connection.mapIconsOf().size).toBe(1);
      });
      server.queueRpcForTest(144, RemovePlayerMapIconCodec.encode!({ IconID: 1 }).toBytes());
      await vi.waitFor(() => {
        expect(connection.mapIconsOf().size).toBe(0);
      });

      expect(zones.map((event) => event.type)).toEqual(['show', 'flash']);
      expect(checkpoints.map((event) => event.type)).toEqual(['set', 'setRace', 'disable', 'disableRace']);
      expect(icons.map((event) => event.type)).toEqual(['set', 'remove']);

      connection.disconnect();
      expect(connection.status().connection).toBe('closed');
    });
  });
});

describe('MpConnection fighting style state', () => {
  describe('negative cases', () => {
    it('has no style before connection and clears the disconnected lifetime', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const connection = new MpConnection();
      expect(connection.fightingStyleOf(7)).toBeNull();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'styles', port: SERVER_PORT, transport });
        await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
        server.queueRpcForTest(89, SetPlayerFightingStyleCodec.encode!({ PlayerID: 7, Style: 255 }).toBytes());
        await vi.waitFor(() => expect(connection.fightingStyleOf(7)).toBe(255));
      } finally {
        connection.disconnect();
      }
      expect(connection.fightingStyleOf(7)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('forwards direct session RPC89 with state ready inside callbacks and retires streamed ids', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const connection = new MpConnection();
      const seen: (null | number)[] = [];
      const off = connection.onPlayerEffect((effect) => {
        if (effect.kind === 'fightingStyle') {
          expect(connection.fightingStyleOf(effect.playerId)).toBe(effect.style);
          seen.push(effect.style);
        }
      });
      try {
        await connection.connect({ host: '127.0.0.1', name: 'styles', port: SERVER_PORT, transport });
        await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
        expect(connection.fightingStyleOf(7)).toBe(4);
        server.queueRpcForTest(
          89,
          SetPlayerFightingStyleCodec.encode!({ PlayerID: OTHER_PLAYER, Style: 255 }).toBytes(),
        );
        await vi.waitFor(() => expect(connection.fightingStyleOf(OTHER_PLAYER)).toBe(255));
        server.queueRpcForTest(163, PlayerStreamOutCodec.encode!({ PlayerID: OTHER_PLAYER }).toBytes());
        await vi.waitFor(() => expect(connection.fightingStyleOf(OTHER_PLAYER)).toBeNull());
        expect(seen).toEqual([255, null]);
        expect(server.playerPackets.every((packet) => packet[0] !== 206)).toBe(true);
      } finally {
        off();
        connection.disconnect();
      }
    });

    it('reads the actual worker facade mirror through the same public accessor', async () => {
      let push: (data: unknown) => void = () => {
        /* listener is installed by connect */
      };
      vi.stubGlobal(
        'Worker',
        class {
          addEventListener(_type: string, listener: (event: { data: unknown }) => void): void {
            push = (data): void => listener({ data });
          }
          postMessage(): void {
            /* no network */
          }
          terminate(): void {
            /* no network */
          }
        },
      );
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'styles', port: SERVER_PORT });
        push({ name: 'playerEffect', payload: { kind: 'fightingStyle', playerId: 3, style: 0 }, type: 'event' });
        expect(connection.fightingStyleOf(3)).toBe(0);
        push({ name: 'playerEffect', payload: { kind: 'fightingStyle', playerId: 3, style: null }, type: 'event' });
        expect(connection.fightingStyleOf(3)).toBeNull();
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('MpConnection global nametags', () => {
  describe('negative cases', () => {
    it('retains an actual disabled PlayerInit through the direct session and resets on disconnect', async () => {
      const server = new FakeSampServer();
      server.showNameTags = false;
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const connection = new MpConnection();
      expect(connection.nameTagsEnabled()).toBe(true);
      try {
        await connection.connect({ host: '127.0.0.1', name: 'hidden-tags', port: SERVER_PORT, transport });
        await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
        expect(connection.nameTagsEnabled()).toBe(false);
      } finally {
        connection.disconnect();
      }
      expect(connection.nameTagsEnabled()).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('retains an actual enabled PlayerInit through the direct session', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'visible-tags', port: SERVER_PORT, transport });
        await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
        expect(connection.nameTagsEnabled()).toBe(true);
      } finally {
        connection.disconnect();
      }
    });

    it('reads each worker welcome and discards it on disconnect', async () => {
      let push: (data: unknown) => void = () => {
        /* the worker listener is attached by connect */
      };
      vi.stubGlobal(
        'Worker',
        class {
          addEventListener(_type: string, listener: (event: { data: unknown }) => void): void {
            push = (data): void => listener({ data });
          }
          postMessage(): void {
            /* no transport */
          }
          terminate(): void {
            /* no transport */
          }
        },
      );
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'tags', port: SERVER_PORT });
        expect(connection.nameTagsEnabled()).toBe(true);
        push({ name: 'init', payload: { PlayerID: 7, ShowNameTags: false }, type: 'event' });
        expect(connection.nameTagsEnabled()).toBe(false);
        connection.disconnect();
        expect(connection.nameTagsEnabled()).toBe(true);
        await connection.connect({ host: '127.0.0.1', name: 'tags-again', port: SERVER_PORT });
        push({ name: 'init', payload: { PlayerID: 7, ShowNameTags: true }, type: 'event' });
        expect(connection.nameTagsEnabled()).toBe(true);
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('MpConnection nametag draw radius and LOS rule (samp-web/docs/NATIVE_EVIDENCE.md#nametag-native-2026-10-29 R1/R2)', () => {
  const workerWithInit = (): { push: (data: unknown) => void } => {
    let push: (data: unknown) => void = () => {
      /* the worker listener is attached by connect */
    };
    vi.stubGlobal(
      'Worker',
      class {
        addEventListener(_type: string, listener: (event: { data: unknown }) => void): void {
          push = (data): void => listener({ data });
        }
        postMessage(): void {
          /* no transport */
        }
        terminate(): void {
          /* no transport */
        }
      },
    );

    return { push: (data) => push(data) };
  };

  describe('negative cases', () => {
    it('reads the vanilla radius 70 and LOS on before any welcome, and again after disconnect', async () => {
      const worker = workerWithInit();
      const connection = new MpConnection();
      try {
        expect(connection.nameTagDrawDistance()).toBe(70);
        expect(connection.nameTagLosEnabled()).toBe(true);
        await connection.connect({ host: '127.0.0.1', name: 'tags', port: SERVER_PORT });
        worker.push({ name: 'init', payload: { DisableNameTagLOS: true, PlayerID: 7, SetNameTagDrawDistance: 25 }, type: 'event' });
        expect(connection.nameTagDrawDistance()).toBe(25);
        connection.disconnect();
        expect(connection.nameTagDrawDistance()).toBe(70);
        expect(connection.nameTagLosEnabled()).toBe(true);
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });
  });

  describe('positive cases', () => {
    it('reads the received radius and inverts DisableNameTagLOS', async () => {
      const worker = workerWithInit();
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'tags', port: SERVER_PORT });
        worker.push({ name: 'init', payload: { DisableNameTagLOS: false, PlayerID: 7, SetNameTagDrawDistance: 120 }, type: 'event' });
        expect(connection.nameTagDrawDistance()).toBe(120);
        expect(connection.nameTagLosEnabled()).toBe(true);
        worker.push({ name: 'init', payload: { DisableNameTagLOS: true, PlayerID: 7, SetNameTagDrawDistance: 70 }, type: 'event' });
        expect(connection.nameTagLosEnabled()).toBe(false);
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('MpConnection packet 208 markers, marker mode and server name', () => {
  const noopWorker = (): { push: (data: unknown) => void } => {
    let push: (data: unknown) => void = () => {
      /* the worker listener is attached by connect */
    };
    vi.stubGlobal(
      'Worker',
      class {
        addEventListener(_type: string, listener: (event: { data: unknown }) => void): void {
          push = (data): void => listener({ data });
        }
        postMessage(): void {
          /* no transport */
        }
        terminate(): void {
          /* no transport */
        }
      },
    );

    return { push: (data): void => push(data) };
  };

  describe('negative cases', () => {
    it('reports no mode, no markers and an empty server name before and after a connection', () => {
      const connection = new MpConnection();
      expect(connection.playerMarkerMode()).toBeNull();
      expect(connection.playerMarkersOf().size).toBe(0);
      expect(connection.serverName()).toBe('');
    });

    it('reads no markers on the direct path until the server sends packet 208, then drops them on disconnect', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'markers-direct', port: SERVER_PORT, transport });
        await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
        expect(connection.playerMarkersOf().size).toBe(0);
        server.queuePacketForTest(
          PlayerMarkersSyncCodec.encode!({
            Players: [{ id: OTHER_PLAYER, streamMarker: false, x: 0, y: 0, z: 0 }],
          }).toBytes(),
        );
        await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
        expect(connection.playerMarkersOf().size).toBe(0);
      } finally {
        connection.disconnect();
      }
      expect(connection.playerMarkersOf().size).toBe(0);
      expect(connection.playerMarkerMode()).toBeNull();
      expect(connection.serverName()).toBe('');
    });

    it('clears the worker-path markers, mode and name on disconnect', async () => {
      const { push } = noopWorker();
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'markers-worker', port: SERVER_PORT });
        push({ name: 'init', payload: { PlayerID: 7, ServerName: 'Some RP', ShowPlayerMarkers: 0 }, type: 'event' });
        push({
          name: 'playerMarkers',
          payload: { data: { Players: [{ id: 3, streamMarker: true, x: 1, y: 2, z: 3 }] }, type: 'sync' },
          type: 'event',
        });
        connection.disconnect();
        expect(connection.playerMarkersOf().size).toBe(0);
        expect(connection.playerMarkerMode()).toBeNull();
        expect(connection.serverName()).toBe('');
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });
  });

  describe('positive cases', () => {
    it('exposes the direct-session mode, server name and a real packet 208 marker', async () => {
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'markers-direct', port: SERVER_PORT, transport });
        await vi.waitFor(() => expect(connection.status().session).toBe('spawned'));
        expect(connection.playerMarkerMode()).toBe(1);
        expect(connection.serverName()).toBe('fake');
        server.queuePacketForTest(
          PlayerMarkersSyncCodec.encode!({
            Players: [{ id: OTHER_PLAYER, streamMarker: true, x: 100, y: -200, z: 30 }],
          }).toBytes(),
        );
        await vi.waitFor(() =>
          expect(connection.playerMarkersOf().get(OTHER_PLAYER)).toEqual({ x: 100, y: -200, z: 30 }),
        );
      } finally {
        connection.disconnect();
      }
    });

    it('mirrors the worker welcome, packet 208 syncs and a PlayerQuit removal', async () => {
      const { push } = noopWorker();
      const connection = new MpConnection();
      try {
        await connection.connect({ host: '127.0.0.1', name: 'markers-worker', port: SERVER_PORT });
        push({ name: 'init', payload: { PlayerID: 7, ServerName: 'Some RP', ShowPlayerMarkers: 2 }, type: 'event' });
        expect(connection.playerMarkerMode()).toBe(2);
        expect(connection.serverName()).toBe('Some RP');
        push({
          name: 'playerMarkers',
          payload: {
            data: {
              Players: [
                { id: 3, streamMarker: true, x: 10, y: 20, z: 30 },
                { id: 4, streamMarker: true, x: 1, y: 2, z: 3 },
              ],
            },
            type: 'sync',
          },
          type: 'event',
        });
        expect([...connection.playerMarkersOf().keys()]).toEqual([3, 4]);
        push({ name: 'playerMarkers', payload: { playerId: 3, type: 'remove' }, type: 'event' });
        expect([...connection.playerMarkersOf().keys()]).toEqual([4]);
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('MpConnection ordered session teardown', () => {
  it('ends a connection attempt rejected before a worker exists', async () => {
    const connection = new MpConnection();
    const ended = vi.fn();
    connection.onSessionEnd(ended);
    await connection.connect({ bridgeUrl: 'https://invalid.test/', host: '127.0.0.1', name: 'tester', port: SERVER_PORT });
    expect(connection.status().connection).toBe('closed');
    expect(ended).toHaveBeenCalledOnce();
  });

  it('ends a failed connecting worker and delivers a later successful spawn effect', async () => {
    const listeners: ((data: unknown) => void)[] = [];
    vi.stubGlobal('Worker', class {
      addEventListener(_type: string, listener: (event: { data: unknown }) => void): void {
        listeners.push((data): void => listener({ data }));
      }
      postMessage(): void { /* no real transport */ }
      terminate(): void { /* no real transport */ }
    });
    const connection = new MpConnection();
    const ended = vi.fn();
    const spawned = vi.fn();
    connection.onSessionEnd(ended);
    connection.onPlayerEffect((effect) => { if (effect.kind === 'spawn') spawned(effect); });
    try {
      await connection.connect({ host: '127.0.0.1', name: 'tester', port: SERVER_PORT });
      expect(connection.status().connection).toBe('connecting');
      listeners[0]({ state: { connection: 'closed', detail: 'bridge unreachable', players: 0, session: '' }, type: 'state' });
      expect(ended).toHaveBeenCalledOnce();
      expect(connection.status().connection).toBe('closed');
      await connection.connect({ host: '127.0.0.1', name: 'tester', port: SERVER_PORT });
      const current = listeners[listeners.length - 1];
      current({ state: { connection: 'online', detail: '', players: 1, session: 'spawned' }, type: 'state' });
      current({ name: 'playerEffect', payload: { kind: 'spawn', life: 1 }, type: 'event' });
      expect(spawned).toHaveBeenCalledOnce();
      expect(ended).toHaveBeenCalledOnce();
    } finally {
      connection.disconnect();
      vi.unstubAllGlobals();
    }
  });

  describe('negative cases', () => {
    it('does not retire the active session when a duplicate connect is refused', async () => {
      const connection = new MpConnection();
      const server = new FakeSampServer();
      const transport = new LoopbackTransport((bytes) => server.handle(bytes));
      server.attach(transport);
      const ended = vi.fn();
      connection.onSessionEnd(ended);
      try {
        await connection.connect({ host: '127.0.0.1', name: 'first', port: SERVER_PORT, transport });
        await connection.connect({ host: '127.0.0.1', name: 'ignored', port: SERVER_PORT, transport });
        expect(ended).not.toHaveBeenCalled();
      } finally {
        connection.disconnect();
      }
    });
  });

  describe('positive cases', () => {
    it('runs teardown once per worker boundary without polling and before new events', async () => {
      const listeners: ((data: unknown) => void)[] = [];
      vi.stubGlobal(
        'Worker',
        class {
          addEventListener(_type: string, listener: (event: { data: unknown }) => void): void {
            listeners.push((data): void => listener({ data }));
          }
          postMessage(): void {
            /* no transport */
          }
          terminate(): void {
            /* no transport */
          }
        },
      );
      const connection = new MpConnection();
      const events: string[] = [];
      let retained = 'old';
      const off = connection.onSessionEnd(() => {
        retained = '';
        events.push('end');
      });
      connection.onMoney(() => events.push('money:' + retained));
      try {
        await connection.connect({ host: '127.0.0.1', name: 'old', port: SERVER_PORT });
        const old = listeners[0];
        connection.disconnect();
        await connection.connect({ host: '127.0.0.1', name: 'new', port: SERVER_PORT });
        old({ name: 'money', payload: 999, type: 'event' });
        old({ state: { connection: 'closed', detail: '', players: 0, session: '' }, type: 'state' });
        const current = listeners[listeners.length - 1];
        current({ name: 'money', payload: 1, type: 'event' });
        expect(events).toEqual(['end', 'money:']);
        current({ state: { connection: 'closed', detail: 'lost', players: 0, session: '' }, type: 'state' });
        expect(events).toEqual(['end', 'money:', 'end']);
        connection.disconnect();
        expect(events.length).toBe(3);
        off();
      } finally {
        connection.disconnect();
        vi.unstubAllGlobals();
      }
    });
  });
});
