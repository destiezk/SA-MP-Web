# RakNet (SA-MP 0.3.7 / open.mp variant) wire notes

Everything below was extracted from the **authoritative fork**
[openmultiplayer/RakNet](https://github.com/openmultiplayer/RakNet) (cloned to
`/tmp/omp-raknet`), which open.mp servers build **with `-DRAKNET_LEGACY`**
(`CMakeLists.txt:44`) so they speak exactly the SA-MP 0.3.7 wire protocol, plus
the open.mp server query implementation
(`open.mp-master/Server/Components/LegacyNetwork/Query/query.cpp`) and the
open.mp SDK ordering-channel enum (`open.mp-sdk/include/network.hpp`).
Where vanilla RakNet documentation disagrees, the fork wins.

Implementation: `src/raknet/` in this repo (`protocol.ts` wire codec,
`client.ts` reliability layer + handshake, `udp-transport.ts` dgram transport,
`query.ts` SA-MP query, `tables.ts` generated constant tables).

---

## 1. The single most important fact

SA-MP 0.3.7 does **not** use RakNet 4.  It uses an old RakNet 3.x lineage with
`RAKNET_LEGACY` enabled.  Consequences (all verified in fork source):

| Feature | RakNet 4 / "modern RakNet" docs | SA-MP 0.3.7 reality (fork) |
| --- | --- | --- |
| Offline handshake | `ID_OPEN_CONNECTION_REQUEST_1/2` (0x05/0x07), magic bytes, MTU negotiation, protocol version byte | 3 raw bytes `24 00 00` (`ID_OPEN_CONNECTION_REQUEST`), no magic, no MTU negotiation, no protocol byte |
| GUIDs | 64-bit GUIDs exchanged in handshake | **No GUIDs at all.** Addresses are `binaryAddress` (u32 `inet_addr` value) + `port` (u16 host order) |
| Reliability enum | `UNRELIABLE=0 … RELIABLE_SEQUENCED=4` | **Shifted by +6**: `UNRELIABLE=6, UNRELIABLE_SEQUENCED=7, RELIABLE=8, RELIABLE_ORDERED=9, RELIABLE_SEQUENCED=10` (`PacketPriority.h:37`) |
| Reliability header field | 3 bits | **4 bits** (`ReliabilityLayer.cpp:1746`) |
| Datagram header | byte-aligned: flags byte + u24 sequence number | **Bit-packed, no per-datagram sequence number at all** — just `[1-bit hasAcks][ack stream?]` then messages back-to-back |
| NAKs | datagram-level NAKs on loss | **No NAK mechanism exists**; retransmission is purely RTO-timer based on both sides |
| Message framing | byte-aligned headers | **Bit-packed** with mirrored sub-byte placement (see §4a); byte-aligned only the payload |
| SplitPacketIndex/Count | u16 (RakNet 4) | **u32, `WriteCompressed`** (`SplitPacketIndexType = unsigned int`, `InternalPacket.h:32`) |
| Security | none in core | Connection **cookie**, **ID_AUTH_KEY challenge/response table**, and a **datagram obfuscation layer** (below) |

The message-ID numbering is the *legacy* one (`PacketEnumerations.h` under
`#if RAKNET_LEGACY`), e.g. `ID_CONNECTION_REQUEST=11`, `ID_AUTH_KEY=12`,
`ID_OPEN_CONNECTION_REQUEST=24`, `ID_OPEN_CONNECTION_REPLY=25`,
`ID_NEW_INCOMING_CONNECTION=30`, `ID_CONNECTION_REQUEST_ACCEPTED=34`,
`ID_TIMESTAMP=40`, `ID_USER_PACKET_ENUM=94`.  SA-MP app packet IDs (200+) sit
above 94, and SA-MP RPCs ride as messages whose first byte is `ID_RPC (20)`
followed by the one-byte RPC id (`RakPeer.cpp:1260`, legacy `RPCID` =
`unsigned char`).

## 2. Client→server datagram obfuscation (SA-MP 0.3.7-R4+)

`SocketLayer.cpp:361-390`: **every** datagram a client sends to the server is
first intercepted (unless it starts with `"SAMP"` — that's the query channel)
and pushed through `SAMPRakNet::Decrypt` (`SAMPRakNet.cpp:45`).  If the
checksum does not verify, the datagram is dropped.  So the client must wrap
**all** game datagrams (offline handshake *and* reliability-layer frames) as:

```
wire[0]     = XOR of (plain[j] & 0xAA) over j = 0..len-1        // checksum
wire[j+1]   = KEY_INV[ plain[j] ] ^ (j odd ? (serverPort ^ 0xCC) : 0)
```

where `KEY` is the fork's fixed 256-byte substitution table
(`SAMPRakNet.cpp`, copied into `src/raknet/tables.ts`) and `KEY_INV` is its
inverse (the table is bijective but **not** an involution).  The mask uses the
**server's listening port**.  Server→client datagrams are sent **plaintext**
(the `SocketLayer::SendTo` path only applies an extra *open.mp-only* layer when
`network.use_omp_encryption` is on, which SA-MP clients never negotiate —
`SAMPRakNet.cpp:656-671`).

## 3. Handshake, byte for byte

```
 C → S  UDP payload (obfuscated, 3 bytes):  18 00 00
         0x18 = ID_OPEN_CONNECTION_REQUEST; bytes 1..2 = cookie ^ 0x6969 (LE u16),
         cookie = 0 on the first attempt.  Retried every 1000 ms, max 6 tries
         (RakPeer.cpp:4404-4454; SAMP_PETARDED = 0x6969 "it's from default SAMP").

 S → C  3 bytes, PLAINTEXT:  1A cc cc          (only if the cookie doesn't match)
         0x1A = ID_OPEN_CONNECTION_COOKIE, u16 cookie LE (SAMPRakNet.cpp:730-735).
         Client retries the request above with bytes[1..2] = cookie ^ 0x6969.
         (open.mp clients use ^ 0x6D70 instead; the server tells the two apart
          this way — OMP_PETARDED, SAMPRakNet.hpp:52-53.)

 S → C  2 bytes, PLAINTEXT:  19 00
         0x19 = ID_OPEN_CONNECTION_REPLY, 0 pad ("some routers block 1 byte
         packets") (RakPeer.cpp:4118-4122).
         (2-byte 0x1D/0x1F/0x24/0x25 replies = attempt failed / full / banned /
          bad password; all handled by the client.)

 C → S  reliability-layer datagram carrying ONE reliable message, channel 0:
         [0B]                     ID_CONNECTION_REQUEST (11)
         [.. password bytes]      optional; empty for passwordless servers
         (RakPeer.cpp:3967-3972; server checks password in
          ParseConnectionRequestPacket, RakPeer.cpp:2682-2686)

 S → C  reliable message:  [0C len str 00]     ID_AUTH_KEY (12)
         len = strlen(str)+1 (includes the NUL); str = hex challenge string
         from the 256-entry table in SAMPRakNet.cpp (RakPeer.cpp:2770-2777).
         This is the 0.3.7-R4+ anti-bot handshake.  During this phase the
         server only accepts ID_CONNECTION_REQUEST / ID_AUTH_KEY / ≤5 ID_RPC
         messages from us (RakPeer.cpp:4657-4694).

 C → S  reliable message:  [0C 28 <40 ASCII hex chars>]
         response = table entry for the challenge; length byte is exactly 40,
         no NUL (ParseConnectionAuthPacket reads len then compares
         StringView(auth, len) == AuthTable[index].recv).

 S → C  reliable message, 13 bytes:
         [22 ip(4) port(2) playerIndex(2) token(4)]   all little-endian
         0x22 = ID_CONNECTION_REQUEST_ACCEPTED (34); ip/port = OUR address as
         the server sees it; playerIndex = our slot; token = server random
         (RakPeer.cpp:2721-2732).

 C → S  reliable message, 7 bytes:  [1E ip(4) port(2)]  LE
         0x1E = ID_NEW_INCOMING_CONNECTION (30); ip/port = the SERVER's
         address exactly as we reached it (RakPeer.cpp:5000-5008).
         ---- CONNECTED ----
```

Timeouts (fork defaults): 10 s connection timeout, `ID_DETECT_LOST_CONNECTIONS`
(23) sent as a 1-byte reliable keepalive when nothing reliable is outstanding
for 5 s (RakPeer.cpp:4491-4500) — the ACK of that message *is* the keepalive
reply.

open.mp server rate limits that can get a client banned (SAMPRakNet.cpp:17-25):
`messageslimit` 500 messages/s, `ackslimit` 3000 acks/s, `messageholelimit`
3000.  A normal SA-MP client (~30 sync packets/s) is far below these.

## 4. Datagram framing (ReliabilityLayer.cpp)

One UDP datagram (obfuscated as above, client→server) contains:

```
[1 bit: hasAcks]
  if hasAcks:  compressed-u16 rangeCount
               for each range: 1 bit (min==max), u16 min LE, u16 max LE if !single
[message 1 header bits][message 1 payload (byte-aligned)]
[message 2 header bits][message 2 payload]
...   (messages are parsed until fewer than 16 bits remain; no separators)
```

When there are no ACKs to send the leading bit is simply `0` (this is the
"writeFalseToHeader" bit in `GenerateDatagram`, RakNet-era 3.x style).

Message header fields, in bit order:

| field | width | encoding |
| --- | --- | --- |
| messageNumber | 16 | raw u16; **one shared counter for ALL messages**, reliable or not; only reliable ones are ACKed |
| reliability | 4 | raw (values 6..10, see §1) |
| orderingChannel | 5 | only for UNRELIABLE_SEQUENCED / RELIABLE_ORDERED / RELIABLE_SEQUENCED |
| orderingIndex | 16 | raw u16, same condition |
| isSplit | 1 | flag |
| splitPacketId | 16 | raw u16, when isSplit |
| splitPacketIndex | 32 | `WriteCompressed` u32, when isSplit |
| splitPacketCount | 32 | `WriteCompressed` u32, when isSplit |
| dataBitLength | 16 | `WriteCompressed` u16, value = payload BITS (NOT always a byte multiple — e.g. RPC bodies arrive as 60/2155-bit counts; the fork rounds UP with BITS_TO_BYTES and zero-pads) |
| payload | 8·n | **byte-aligned** in the stream (zero-pad bits precede it) |

### 4a. Bit placement rules — the fork's BitStream is NOT a plain LSB-first queue

This is the single most subtle part of the wire format and was the cause of
the original "server never replies" bug.  Verified empirically against the
live open.mp 1.5.8 server AND by driving the fork's own `ReliabilityLayer`
against it (C++ harness + logging relay):

* **Single bits (`Write(bool)`/`Write0`/`Write1`)** land at PHYSICAL bit
  `7 - (pos & 7)` of the current byte (`data[b] |= 0x80 >> (pos&7)`).  A run
  of bools fills each byte from its TOP (MSB-first), the opposite of a bit
  queue.  The reader (`ReadBit`) tests the same mirrored position.
* **Sub-byte value fields (`WriteBits(v, n<8, rightAligned=true)` — the
  4-bit reliability, 5-bit ordering channel, WriteCompressed's low nibble)**
  place the n value bits LSB-first as a block that ENDS at the mirrored bool
  position `7-(pos&7)`, i.e. block start physical bit `8-n-(pos&7)`, spilling
  into the next byte when negative.
* **Whole-byte fields (`Write(u16/u32)`, WriteCompressed's multi-byte
  remainder)** are a normal little-endian bit queue continuing across byte
  boundaries.
* **ACK ranges** are serialized into a SEPARATE temp bitstream (starting at
  bit 0) whose bits are copied one-by-one into the datagram
  (`BitStream::Write(BitStream*, bits)`) — preserving the logical sequence
  but landing at different physical positions than writing the fields
  directly would.
* **RPC bodies** (`RakPeer::RPC` / `HandleRPCPacket`) are a raw bit field:
  `[ID_RPC=20 u8][rpcId u8][WriteCompressed u32 bitCount][body bits]` —
  bitCount is a BIT count, not a byte count.

Golden bytes (regression-tested in `src/raknet/protocol.test.ts`):

```
msg#0 RELIABLE [0B]                     ->  00 00 43 80 0B   (fork-generated, server-accepted)
ACK of msg#0 (range [0,0])              ->  E3 00 00         (captured from live server)
msg#0 RELIABLE_ORDERED ch2 idx7 len7    ->  00 00 48 81 C0 11 C0 + payload
server ID_AUTH_KEY challenge datagram   ->  00 00 42 90 0C 10 <challenge> 00
```

`WriteCompressed` for unsigned N-bit values (`BitStream.cpp:411`): scan the
value's bytes from the most significant down; each zero high byte emits a `1`
bit; the first non-zero byte emits `0` followed by that byte and everything
below it, raw; if only the low byte remains, `1` + 4 bits when the high nibble
is zero, else `0` + 8 bits.

MTU: the fork uses `DEFAULT_MTU_SIZE = 1500` and `UDP_HEADER_SIZE = 28`, so a
datagram carries at most 1472 bytes (`MTUSize.h`, `ReliabilityLayer.h:44`).
There is no negotiation — both sides just assume the same default.  Our client
budgets 1472 bytes and splits sends with a conservative 18-byte header
allowance (fork's own `GetBitStreamHeaderLength` over-estimates similarly).

## 5. Reliability, ordering, splits

* ACKs: receivers ACK every RELIABLE / RELIABLE_ORDERED / RELIABLE_SEQUENCED
  message **by message number**, coalesced into ranges (the `DS_RangeList`
  format in §4).  The fork sends acks piggybacked on the next outgoing
  datagram or standalone; our client flushes them immediately (well under
  `ackslimit`).
* Retransmission: RTO = `max(3 × ping, 30 ms)` (`PING_MULTIPLIER_TO_RESEND`,
  `MIN_PING_TO_RESEND`), **no doubling**; a connection dies when a reliable
  message stays unACKed for the 10 s timeout.  **There are no NAKs** — nothing
  to "handle NAK → resend"; peers infer loss purely from missing ACKs.
* Ordering (`RELIABLE_ORDERED`): per-channel u16 `orderingIndex`; out-of-order
  messages are held until the expected index arrives; old ones are dropped.
  Sequenced variants deliver only the newest index and drop superseded ones.
* Split packets (`SplitPacket`, ReliabilityLayer.cpp:2146): payload is cut into
  `budget − 18`-ish byte parts; **part 0 keeps the original message number,
  parts 1..n get fresh ones**; all parts share splitPacketId, reliability and
  ordering fields; the last part carries the remainder.  All parts of a split
  are implicitly reliable.
  *Fork quirk:* the open.mp **server silently drops split packets received
  from clients** (anti-DDoS, `ReliabilityLayer.cpp:1910-1954`) — SA-MP clients
  never legitimately send them.  Our client can still split on send (tested)
  and fully reassembles server-originated splits (tested).

## 6. Ordering channels (open.mp SDK `include/network.hpp`)

```
OrderingChannel_Internal = 0        (RakNet system traffic, e.g. disconnect)
OrderingChannel_SyncPacket = 1      (unreliable sequenced sync: 200-212 packets)
OrderingChannel_SyncRPC = 2         (most RPCs)
OrderingChannel_Unordered = 3       (→ RELIABLE or UNRELIABLE per sendRPC/sendPacket)
OrderingChannel_Reliable = 4        (→ RELIABLE)
OrderingChannel_DownloadRequest = 5 (custom model downloads)
```

`legacy_network_impl.hpp` maps channels to reliability when sending:
packets: `Reliable→RELIABLE, Unordered→UNRELIABLE, else→UNRELIABLE_SEQUENCED`;
RPCs: `Unordered→RELIABLE, else→RELIABLE_ORDERED`.

## 7. SA-MP query protocol (same UDP port)

`SocketLayer.cpp:373` intercepts datagrams starting with `"SAMP"` before any
RakNet/obfuscation processing.  Format (query.cpp, `BASE_QUERY_SIZE = 11`):

```
request  = "SAMP" ip[4] portLE[2] opcode[1]
response = "SAMP" ip[4] portLE[2] opcode[1] <payload>       (echoes the header)
```

The IP is the server's dotted quad, one octet per byte; the **port is written
once** as a little-endian u16 (the "port is written twice" folklore does not
match the authoritative server source).  Opcodes: `i` info, `p` ping
(+4-byte nonce echoed verbatim), `c` players, `r` rules, `o` open.mp extra
info, `x` RCON.  Info payload: `passworded u8, players u16, maxPlayers u16,
len u32 + hostname, len u32 + gamemode, len u32 + language` (all LE, lengths
in bytes; the third string is *language* since 0.3.7).

## 8. What our client implements / deliberately omits

Implemented: full legacy handshake incl. cookie + auth table, obfuscation
layer, bit-exact datagram/message codec, ACK ranges (with range coalescing and
the min≤max wire constraint — note the fork itself can emit a wrapping
`[65535,0]` range after exactly 65536 messages, which its own receiver then
rejects; we avoid creating those), timer-based retransmission with EWMA RTT,
per-channel ordering + sequenced drop, split send/receive, keepalive probe,
graceful disconnect, timestamped (`ID_TIMESTAMP`) user-message unwrapping,
server query.

Omitted (unused by the SA-MP 0.3.7 server path, present in the fork for other
configurations): RSA secured connections, AES (`SetEncryptionKey`), the
open.mp-only symmetric encryption layer (`network.use_omp_encryption`), RPC
name mapping (`RPCID_STRING`), Huffman compression of static data, static
data exchange (`ID_REQUEST_STATIC_DATA` — SA-MP never uses it), master
server / NAT punchthrough / replica messages.
