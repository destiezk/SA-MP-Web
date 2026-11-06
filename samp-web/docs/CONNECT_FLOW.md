# SA-MP 0.3.7 / open.mp client connect flow

Derived from the open.mp server sources
(`open.mp-master/Server/Source/*`, `Server/Components/LegacyNetwork/*`,
`Shared/NetCode/*.hpp`) and the open.mp RakNet fork
(`openmultiplayer/RakNet`, `SAMPRakNet.{hpp,cpp}`, `Source/RakPeer.cpp`).
All IDs are the wire IDs used by SA-MP 0.3.7; open.mp keeps them identical.

The TypeScript codecs in `src/netcode/` mirror these headers 1:1:
`decode` = C++ `read` (what a **client sends**), `encode` = C++ `write`
(what the **server sends to a client**).

---

## 0. Layers

```
+---------------------------------------------+
| SAMP layer:  RPCs + user packets             |  <- src/netcode (this port)
+---------------------------------------------+
| RakNet 3.x (SA-MP modified): reliability,    |  <- src/raknet (other agent)
| ordering, RPC envelopes, SAMPRakNet auth     |
+---------------------------------------------+
| UDP                                          |
+---------------------------------------------+
```

* RPCs travel inside RakNet RPC envelopes (RakNet `ID_RPC` = 20).  The full
  envelope is `[ID_RPC u8][rpcId u8][WriteCompressed u32 bitCount][body bits]`
  (`RakPeer.cpp` `RPC`/`HandleRPCPacket`) — the bit count is a BIT count and
  may not be a byte multiple (PlayerInit arrives as 2155 bits).  The RPC id
  is in the envelope, **not** in the codec body.  Ordering channel for almost
  everything is `OrderingChannel_SyncRPC = 2`; custom-model download RPCs use
  `OrderingChannel_DownloadRequest = 5`; the RCON packet is unordered.
* User packets are `[u8 packetId][body...]` delivered as RakNet packets.
  The server strips the first byte (`bs.SetReadOffset(8)` in
  `legacy_network_impl.cpp:961`) before calling the struct's `read`.
* Server->client sync packets carry `packetId + u16 PlayerID` prefixes written
  by the struct's `write`; client->server sync packets carry neither (the
  sender is implicit).

## 1. RakNet handshake + challenge (before any SAMP traffic)

Verified in `RakPeer.cpp` (`ParseConnectionRequestPacket`,
`OnConnectionRequest`, `ParseConnectionAuthPacket`, `AcceptConnectionRequest`)
and `SAMPRakNet.cpp`:

1. **C -> S: `ID_CONNECTION_REQUEST` (11)** — just the id byte (plus server
   password bytes if set; SA-MP servers normally have none).
2. **S -> C: `ID_AUTH_KEY` (12)** — the auth challenge:
   `[12][u8 len][len bytes]` where the payload is one of 256 fixed ASCII
   hex-string challenges from `SAMPRakNet::AuthTable` (`send` column), length
   byte = strlen + 1 so the NUL is included.
3. **C -> S: `ID_AUTH_KEY` (12)** — `[12][u8 len][response]`.  The response is
   the matching `recv` table entry (40 hex chars) which the 0.3.7 client
   computes from the challenge with its closed-source algorithm.  NPCs send
   `"NPC\0"` (len 4).  Wrong response => silent disconnect.  *(The response
   algorithm lives in the RakNet layer, not in this netcode port.)*
4. **S -> C: `ID_CONNECTION_REQUEST_ACCEPTED` (34)** —
   `[34][u32 clientBinaryAddress][u16 clientPort][u8 playerIndex][u32 token]`.
   `token` is `SAMPRakNet::GetToken()` (per-server random, reseeded every
   `cookie_reseed_time` = 300 s).  **The client remembers this token.**
5. **C -> S: `ID_NEW_INCOMING_CONNECTION` (30)** —
   `[30][u32 binaryAddress][u16 port]`.  RakNet is now CONNECTED
   (`remoteSystem->isLogon` is still false until step 6 succeeds).

Rejections: `ID_NO_FREE_INCOMING_CONNECTIONS` (31), `ID_INVALID_PASSWORD`
(37), `ID_CONNECTION_BANNED` (36), or SAMP "connection denied" **RPC 130**
whose body is a single `u8` reason (`NewConnectionResult`, sent by
`OnPeerConnect` on version mismatch / name in use / etc.).

## 2. SAMP PlayerConnect (RPC 25)

Sent by the client on channel 2 as soon as RakNet connects
(`LegacyNetwork::OnPlayerConnect`):

| field | type | value for a 0.3.7-R5 client |
|---|---|---|
| `VersionNumber` | u32 | **4057** (`0x0FD9`; 0.3.DL = 4062) |
| `Modded` | u8 | 0 |
| `Name` | dynStr8 (u8 len + bytes) | player nickname (max 24) |
| `ChallengeResponse` | u32 | **token ^ 4057** (server checks `GetToken() == challenge ^ 4057`) |
| `Key` | dynStr8 | GPCI/serial string; server parses it as a hex bignum and requires it to be **divisible by 1001**; the quotient (1..49 chars) is the serial |
| `VersionString` | dynStr8 | `"0.3.7-R5"` (must be ≤ 24 chars) |
| *(OMP ext.)* `OmpVersion` | u32 | only appended by open.mp's own client: the raw version (`OMP_VERSION`).  A 0.3.7-R5 client **stops after VersionString** — do not append anything. |

Quirk: the server reads the trailing u32 "if it exists" and stores it whole as
`OmpVersion`; `IsUsingOfficialClient` is just the read-success flag.  Whether
a peer is an open.mp client is determined in the RakNet layer
(`SAMPRakNet::IsPlayerUsingOmp`), not by this field.

NPCs connect with **RPC 54 NPCConnect**: `u32 VersionNumber, u8 Modded,
dynStr8 Name, u32 ChallengeResponse` (same challenge math).

Server-side gating (`OnPeerConnect`): `version == 4057 && token ==
challenge ^ 4057` (plus `artwork.enable`/`network.allow_037_clients` config)
or the 0.3.DL variant.  Bad serial/version string => kick + 15 s ban.

## 3. Server welcome burst

On success (`PlayerPool::onPeerConnect` then `Core::playerInit`):

1. **RPC 137 PlayerJoin** broadcast to everyone except the new player:
   `u16 PlayerID, u32 Colour.RGBA, u8 IsNPC, dynStr8 Name`.  The new player
   also receives one PlayerJoin per already-connected player.
2. **RPC 60 SendGameTimeUpdate**: `i32 Time` (ms since epoch, truncated).
3. **RPC 139 PlayerInit** to the new player — the big one:
   `bit EnableZoneNames, bit UsePlayerPedAnims, bit AllowInteriorWeapons,
   bit UseLimitGlobalChatRadius, f32 LimitGlobalChatRadius,
   bit EnableStuntBonus, f32 SetNameTagDrawDistance,
   bit DisableInteriorEnterExits, bit DisableNameTagLOS,
   bit ManualVehicleEngineAndLights, u32 SetSpawnInfoCount (class count),
   u16 PlayerID (your own pool id), bit ShowNameTags, u32 ShowPlayerMarkers,
   u8 SetWorldTime (hour), u8 SetWeather, f32 SetGravity, bit LanMode,
   u32 SetDeathDropAmount, bit Instagib, u32 OnFootRate, u32 InCarRate,
   u32 WeaponRate, u32 Multiplier, u32 LagCompensation, dynStr8 ServerName,
   212 raw bytes VehicleModels (1 = model spawnable), u32
   EnableVehicleFriendlyFire`.  Note the interleaving of single **bits** and
   full-size fields — the leading 4 bits + f32 etc. make byte offsets
   shift (bit-level access is mandatory).
4. **RPC 72 SetPlayerColor**: `u16 PlayerID, u32 RGBA`.

Streaming follows (RPC 32 PlayerStreamIn per nearby player, RPC 164
StreamInVehicle per nearby vehicle, objects via RPC 44 CreateObject, ...).

## 4. Class selection

1. **C -> S: RPC 128 PlayerRequestClass** `{ u16 Classid }` — the client
   starts with class 0 and re-sends whenever the player scrolls.
2. **S -> C: RPC 128 PlayerRequestClassResponse**:
   `u8 Selectable, u8 TeamID, u32 ModelID, [u32 CustomModelID if 0.3DL server],
   u8 Unknown1 (=0), vec3 Spawn, f32 ZAngle, 3 x u32 Weapons, 3 x u32 Ammos`.
3. **C -> S: RPC 129 PlayerRequestSpawn** (empty body).
4. **S -> C: RPC 129 PlayerRequestSpawnResponse** `{ u32 Allow }` —
   `1` = allowed (the server may also force-spawn with `u32 2`
   `ImmediatelySpawnPlayer`).
5. **C -> S: RPC 52 PlayerSpawn** (empty body).  Server may also send
   **RPC 68 SetSpawnInfo** (same layout as the class response without
   `Selectable`) and **RPC 74 ForcePlayerClassSelection** (empty) to push the
   player back to class selection.

## 5. Sync loop (post-spawn)

Rates come from PlayerInit and throttle the client (defaults from
`core_impl.hpp`): `OnFootRate`/`InCarRate`/`WeaponRate`(aim) = **30 ms**,
`player_marker_sync_rate` = 2500 ms, `network.multiplier` = 10.

| Packet | ID | When the client sends it |
|---|---|---|
| PlayerFootSync | **207** | every OnFootRate ms while on foot (u16 LR, u16 UD, u16 keys, raw vec3 pos, **raw w,x,y,z quat** (glm `GLM_FORCE_QUAT_DATA_WXYZ` memory order — fixed 2026-10-16, was documented as x,y,z,w), health u8 + armour u8, weapon/addkey u8, special action u8, raw vec3 velocity, raw vec3 surf offset, u16 surf id, u16 anim id, u16 anim flags) |
| PlayerVehicleSync | **200** | every InCarRate ms while driving (vehicle health is a **f32** here) |
| PlayerAimSync | **203** | every WeaponRate ms while aiming (u8 camMode, vec3 camFront, vec3 camPos, f32 aimZ, u8 zoom/wep, u8 aspect) |
| PlayerBulletSync | **206** | per shot (u8 hitType, u16 hitId, vec3 origin, vec3 hitPos, vec3 offset, u8 weapon) |
| PlayerPassengerSync | **211** | while a passenger |
| PlayerUnoccupiedSync | **209** | for unoccupied vehicles you are responsible for |
| PlayerTrailerSync | **210** | while towing a trailer |
| PlayerSpectatorSync | **212** | while spectating |
| PlayerStatsSync | **205** | on money / drunk-level change (2 x i32) |
| PlayerWeaponsUpdate | **204** | on weapon/target change (u16 targetPlayer, u16 targetActor, then `{u8 slot, u8 weapon, u16 ammo}` triples until EOF) |
| PlayerRconCommand (packet) | **201** | when the console sends /rcon (dynStr32), **unordered** channel |
| OnPlayerRequestScoresAndPings RPC | **155** | every ~3 s; reply is a stream of `{u16 id, i32 score, u32 ping}` with **no count prefix** |

Server->client the same IDs are used per remote player, prefixed with
`u8 packetId + u16 PlayerID`, and several fields change shape (see quirks).

Death: **C -> S RPC 53 OnPlayerDeath** `{u8 reason, u16 killerId}`;
**S -> C RPC 166 PlayerDeath** `{u16 playerId}` + **RPC 55 SendDeathMessage**
`{u16 killerId|0xFFFF, u16 playerId, u8 reason}`.
Disconnect: RakNet `ID_DISCONNECTION_NOTIFICATION` (32) / `ID_CONNECTION_LOST`
(33); server notifies others with **RPC 138 PlayerQuit**
`{u16 PlayerID, u8 Reason}`.

---

## Appendix A — Wire-format quirks that matter for integration

1. **Directional asymmetry of the sync packets** (the single most important
   thing to know):
   * health/armour in 207/200/211: client->server = **two raw bytes**;
     server->client 207/200 = **one nibble byte** (`v>=100 ? 0xF :
     ceildiv((int)v,7)` per component); server->client 211 = two raw bytes.
   * rotation quat in 207/200: client->server = **4 raw f32 (w,x,y,z)** — glm::quat memory order under
     the SDK's `GLM_FORCE_QUAT_DATA_WXYZ` (`readGTAQuat` is a raw memcpy); the 210 trailer `Vector4` is
     (w,x,y,z) too (`glm::quat(Quat[0..3])` = the w-first constructor). Was wrongly x,y,z,w until 2026-10-16;
     server->client = **compressed norm quat** (4 sign bits + 3 x u16).
   * velocity in 207/200: client->server = raw vec3; server->client =
     compressed vec3 (f32 magnitude + 3 x compressed f32 (u16), omitted when
     magnitude <= 0.00001).
   * vehicle health in 200: client->server **f32**; server->client **u16**.
   * 207/212 LR/UD keys and 200 trailer/hydra-thrust are conditional
     (flag bit + optional payload) server->client but unconditional
     client->server; foot-sync surfing offset/id swap order between the two
     directions, and anim id/flags are conditional only server->client.
2. **Bit-level encoding**: bits are MSB-first within a byte; multi-byte
   scalars are little-endian; `readBIT/writeBIT` = 1 bit (not a byte) — e.g.
   PlayerInit's ten booleans are single bits interleaved with f32/u32 fields.
3. **Compressed integers** (RakNet `WriteCompressed`): leading zero bytes
   collapse to single 1 bits, final byte may collapse to its low nibble —
   used for the u16 bit-length prefix of huffman strings.
4. **Huffman strings** (`WriteCompressedStr`): RakNet StringCompressor with
   the fixed 256-entry English frequency table; prefix = compressed u16
   *encoded bit length*; no NUL on the wire (the encoder writes exactly
   `strlen` bytes, padded to byte alignment with the first longer code's
   prefix bits).  Used by dialog bodies (61), text labels (36), object text
   materials (84/44).  This port is byte-verified against the C++
   implementation (see `bitstream.test.ts` golden vectors).
5. **PlayerConnect OMP extension** — see table above; 0.3.7-R5 clients omit it.
6. **ID collisions by design** (request vs response vs broadcast share an id):
   26, 27, 50, 83, 101, 116, 117, 128, 129, 154, 155.  The
   registry (`byRpcId`) keeps all variants; direction disambiguates.
7. **Field-order traps** ported verbatim:
   * `AttachTrailer` (148) writes **TrailerID before VehicleID**.
   * `SetVehicleDamageStatus` (106) writes PanelStatus before DoorStatus
     (both directions).
   * `SCMEvent` (96): read = vehicleId,arg1,arg2,eventType (no PlayerId);
     write = playerId,eventType,vehicleId,arg1,arg2.
   * `CreateExplosion` (79): position, type, radius.
   * `StreamInVehicle` (164): mods are sent as `u8 (componentId - 999)`, 0 =
     none; colours 1/2 come AFTER paintjob.
   * `SetPlayerSkin` (153) non-DL branch writes PlayerID as **u32**.
   * `SendGameText` (73): Style **then** Time, then dynStr32.
   * `TogglePlayerSpectating` (124): the bool is a full **u32**.
   * `PlayerInitMenu` (76): row-enabled flags are **u32 each**, all strings
     are fixed 32-byte arrays, column count u8 after the 32-byte header.
   * `ModelUrl` (183) starts with a literal `u8 6`.
8. **Colour byte orders differ per RPC**: RGBA (`PlayerJoin`, chat bubble,
   client messages, map icons), ABGR (gang zones, textdraws, object
   materials), ARGB (object text fonts, attached-object edits).  Each codec
   encodes exactly what its C++ counterpart uses.

## Appendix B — Port coverage

All **178** structs from the 14 `Shared/NetCode/*.hpp` headers are ported
(core 92, vehicle 24, object 16, actor 8, class 6, custommodels 6, checkpoint
4, gangzone 4, menu 5, textdraw 5, pickup 3, dialog 2, textlabel 2, console 1).
Verified by name-diff against the headers; the test suite asserts the count.

Deviations / notes (everything else is a 1:1 port):

* `Invalid` (RPC 0) has `assert(false)` read/write in C++; ported as a
  registry stub with no codec bodies.
* Structs whose C++ `read` returns false unconditionally (server-only
  sends) have no `decode` here; structs whose C++ `write` is empty
  (client-only requests such as `PlayerRequestChatMessage` 101,
  `OnPlayerDialogResponse` 62, `OnPlayerDeath` 53, sync packets 207/200/203/
  206/209/210/211/212/204, `PlayerRconCommand` 201...) have no `encode`.
  A browser client composes client->server bodies with the `BitStream`
  directly or by inverting the documented layouts.
* `SendPlayerScoresAndPings` (155) is write-only in C++ (server builds a
  cached stream).  This port adds a `decode` that reads `{u16,i32,u32}`
  triples until the packet ends — the format the 0.3.7 client parses.
* `PlayerMarkersSync` (208) C++ write consults the whole player pool; the
  port takes a precomputed entry list (`{id, streamMarker, x, y, z}`) and
  writes `count = entries.length` (the C++ writes `players.size() - 1`,
  i.e. everyone but the recipient — keep that semantics when building
  entries).  Marker positions are i16 truncations server->client.
* `PlayerFootSync.decode`/`PlayerVehicleSync.decode` validate positions and
  velocities exactly like the server (`readPosVEC3`: |x|,|y| < 20000,
  -1000 < z < 200000; `readVelVEC3`: |v| <= 100) and reject non-finite
  floats (`readFLOAT` semantics).
* `SetPlayerShopName`/menu fixed strings are sent as zero-padded 32-byte
  arrays (StaticString<0x20>); `decode` truncates at the first NUL.

## Appendix C — Reference setup used for verification

`/tmp/omp-network` (open.mp-network master) and `/tmp/omp-sdk` were cloned
and the real C++ `bitstream.cpp` + `Encoding/{str_compress,huffman_tree}.cpp`
were compiled against small `types.hpp`/`gtaquat.hpp` shims.  The harness
output (huffman strings, compressed ints, scalars, quats, compressed vec3,
percent pairs, unaligned bit writes, dynStr8) is embedded as golden vectors
in `src/netcode/bitstream.test.ts`; the TypeScript port reproduces every
byte, including the float32/truncation semantics of
`WriteCompressed<float>` (`trunc_f32((v+1)*32767.5)`).
