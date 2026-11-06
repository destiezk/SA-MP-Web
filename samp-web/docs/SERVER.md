> Reference, checked 2026-11-05: describes the original open.mp 1.5.8 launch with the `simpletdm` gamemode. The `derby` gamemode is active now (fixture v6, SHA in [RUNNING.md](RUNNING.md)); the `main_scripts` configuration and the launch commands below apply only to the original variant. The rest (Docker, ports, INFO query) is current.

# Local open.mp Dev Server

A local **open.mp 1.5.8.3079** server (SA-MP-compatible) runs in Docker on this
Mac, listening on **UDP 7777** (game + query) and **TCP 7777** (artwork HTTP).

| Item | Value |
| ---- | ----- |
| Hostname | `dev` |
| Port | `7777` (UDP game/query, TCP artwork) |
| Max players | `32` |
| RCON password | `dev123` (RCON enabled) |
| Server password | none |
| Gamemode | `simpletdm` (ships precompiled as `gamemodes/simpletdm.amx`) |
| Container | `omp-server` (`--restart unless-stopped`, survives reboot/Docker restarts) |
| Server home (volume) | `/Users/roman/Downloads/SA webasm/omp-server` |
| Image | `omp/run:ubuntu-22.04` (linux/amd64; server binary is 32-bit i386 running under QEMU emulation on Apple Silicon) |

---

## 1. Route chosen (and why)

The repo at `/Users/roman/Downloads/SA webasm/open.mp-master` came from a ZIP
download: **all git submodules are empty** (`lib/pawn`, `lib/RakNet`, `SDK`,
`Shared/Network`, ... — see `.gitmodules`) and there is no `.git`, so a
from-source build (docker `build.sh` route, or native per `BUILD.md` § macOS)
would first require a fresh `git clone --recursive` of 9 submodules plus a full
CMake + Conan build (~20+ min).

Instead the **repo's own docker run asset** was used:
`open.mp-master/docker/run_ubuntu-22.04/Dockerfile` (ubuntu:22.04 + i386
runtime libs, `CMD /opt/open.mp/omp-server`) combined with the **official
prebuilt release** `open.mp-linux-x86.tar.gz` from
<https://github.com/openmultiplayer/open.mp/releases/tag/v1.5.8.3079>. The
release version (1.5.8.3079, commit `c6759bd8`) exactly matches the local repo
copy (CMakeLists project version 1.5.8), and ships precompiled gamemodes
(`simpletdm`, `derby`, `gungame`), so no Pawn compilation is needed.

Notes on this route:

- The binary is **32-bit i386 ELF**. On this Apple Silicon Mac it runs inside
  a `--platform linux/amd64` container via **QEMU user emulation** (Rosetta
  does not translate 32-bit x86). Performance is fine for a dev server
  (query round-trip ~3-6 ms).
- Because of QEMU, the server **segfaults during SIGTERM shutdown** — this is
  cosmetic. Use `docker restart omp-server` (or `docker kill`), and ignore the
  `qemu: uncaught target signal 11` line that appears on stop.

## 2. Every command used (reproduce from scratch)

```bash
# 1) Fetch the official Linux server release
mkdir -p /tmp/omp-release && cd /tmp/omp-release
curl -sL -o open.mp-linux-x86.tar.gz \
  https://github.com/openmultiplayer/open.mp/releases/download/v1.5.8.3079/open.mp-linux-x86.tar.gz
tar xzf open.mp-linux-x86.tar.gz          # -> Server/

# 2) Persistent server home (outside /tmp so it survives reboots)
mkdir -p "/Users/roman/Downloads/SA webasm/omp-server"
cp -R /tmp/omp-release/Server/. "/Users/roman/Downloads/SA webasm/omp-server/"

# 3) Edit config.json (see §3) — python one-liner or any editor

# 4) Build the run image from the repo's own docker/run_ubuntu-22.04 asset,
#    plus a small entrypoint wrapper (console FIFO, see §5)
mkdir -p /tmp/omp-run-context
cp "/Users/roman/Downloads/SA webasm/open.mp-master/docker/run_ubuntu-22.04/Dockerfile" \
   /tmp/omp-run-context/Dockerfile        # then append COPY lines, see below
cp -R /tmp/omp-release/Server /tmp/omp-run-context/open.mp
#    (entrypoint-omp.sh = the wrapper shown in §5)
docker build --platform linux/amd64 -t omp/run:ubuntu-22.04 /tmp/omp-run-context

# 5) Run persistently
docker run -d \
  --name omp-server \
  --restart unless-stopped \
  --platform linux/amd64 \
  --user 501:20 \
  -v "/Users/roman/Downloads/SA webasm/omp-server":/opt/open.mp \
  -p 7777:7777/udp \
  -p 7777:7777/tcp \
  omp/run:ubuntu-22.04
```

The image's Dockerfile is the repo's `docker/run_ubuntu-22.04/Dockerfile`
(ubuntu:22.04, `dpkg --add-architecture i386`, installs `libstdc++6:i386`,
`libatomic1:i386`, `libssl3:i386`, ...) plus:

```dockerfile
COPY open.mp /opt/open.mp
COPY entrypoint-omp.sh /entrypoint-omp.sh
ENTRYPOINT ["/entrypoint-omp.sh"]
```

`--user 501:20` matches the host uid so the bind-mounted volume stays writable
(the server writes `log.txt`, `bans.json` there).

## 3. Configuration

File: `/Users/roman/Downloads/SA webasm/omp-server/config.json`
(edits require `docker restart omp-server`). Differences from the shipped
default:

```json
{
    "announce": false,                 // don't list on the open.mp master server
    "enable_query": true,              // (default) UDP query enabled
    "max_players": 32,
    "name": "dev",
    "rcon": {
        "allow_teleport": false,
        "enable": true,
        "password": "dev123"
    },
    "logging": {
        "log_queries": true            // was false; logs every query: "[query:<op>] from <ip>"
    },
    "network": {
        "port": 7777,
        "allow_037_clients": true,     // (default) 0.3.7 and 0.3.DL both accepted
        "use_omp_encryption": false    // (default)
    },
    "pawn": {
        "main_scripts": [ "simpletdm 1" ]   // was "gungame 1"
    }
}
```

Everything else is stock. Alternate precompiled gamemodes in `gamemodes/`:
`derby`, `gungame`, `simpletdm` (all with `.pwn` sources; `qawno/pawncc` also
ships in the release if you want to compile custom scripts).

## 4. Start / stop / restart / logs

```bash
docker ps --filter name=omp-server            # status
docker logs -f omp-server                     # console output (startup, queries, joins)
docker restart omp-server                     # restart (use this, NOT docker stop)
docker kill omp-server                        # hard stop (SIGKILL; avoids the qemu SIGTERM segfault)
docker start omp-server                       # start again after a kill/stop
docker rm -f omp-server                       # remove container (volume/config survive)
```

- Persistence: `--restart unless-stopped` means Docker auto-starts the
  container whenever the Docker daemon starts (Docker Desktop launches at
  login by default). If Docker isn't running: `open -a Docker`.
- Log files: host-side `/Users/roman/Downloads/SA webasm/omp-server/log.txt`
  (same content as `docker logs`, appended across restarts) and
  `docker logs omp-server` (current run).
- Console access (server stdin FIFO):

  ```bash
  docker exec omp-server sh -c 'echo "cmdlist" > /tmp/omp-console.in'
  docker exec omp-server sh -c 'echo "varlist" > /tmp/omp-console.in'
  docker exec omp-server sh -c 'echo "players" > /tmp/omp-console.in'
  # output appears in: docker logs omp-server
  ```

  Available console commands include `cmdlist`, `varlist`, `config`, `echo`,
  `players`, `kick`, `ban`, `banip`, `unbanip`, `reloadbans`, `password`,
  `gravity`, `weather`, `worldtime`, `say`, `sleep`, `gmx`, `changemode`,
  `loadfs`, `unloadfs`, `reloadfs`, `loadscript`, `unloadscript`,
  `reloadscript`, `exec <file.cfg>`, `exit`.

The entrypoint wrapper (`/entrypoint-omp.sh` in the image) simply starts the
server with a FIFO on stdin and holds it open:

```sh
#!/bin/sh
cd /opt/open.mp || exit 1
rm -f /tmp/omp-console.in
mkfifo /tmp/omp-console.in
/opt/open.mp/omp-server < /tmp/omp-console.in &
PID=$!
exec 9>/tmp/omp-console.in   # hold write end open forever
wait $PID
```

## 5. UDP query protocol — verified transcript

**CRITICAL protocol difference vs classic SA-MP 0.3.7:** the open.mp server's
query request header carries the port **once**, not twice:

```
open.mp request (works):    'SAMP' + ip(4) + port(2 LE) + opcode(1)            = 11 bytes
classic 0.3.7 request:      'SAMP' + ip(4) + port(2 LE) + port(2 LE) + opcode  = 13 bytes  -> NO RESPONSE from open.mp
```

This comes from the server source (`Server/Components/LegacyNetwork/Query/query.hpp`:
`BASE_QUERY_SIZE = 11`, `QUERY_TYPE_INDEX = 10`) and
`RakNet/Source/SocketLayer.cpp` (any UDP packet `len > 10` starting with
`"SAMP"` is passed to the query handler unmodified — the handler then requires
`len == 11` for `i`/`o`/`c`/`r`). Responses use the same 11-byte header
(port once), which matches the classic *response* format.

### INFO query (opcode 'i')

```
query  (11 B): 53 41 4d 50 7f 00 00 01 61 1e 69
               'S  A  M  P'  127.0.0.1   7777LE  'i'

reply  (43 B): 53414d507f000001611e69 00 0000 0020 03000000 646576 0a000000 53696d706c652054444d 02000000 454e
               header                  pw players max  "dev"    "Simple TDM"               "EN"
parsed: {"password":false,"players":0,"maxPlayers":32,"hostname":"dev","gamemode":"Simple TDM","language":"EN"}
```

Node one-liner that produced the above:

```bash
node -e '
const dgram=require("dgram");const s=dgram.createSocket("udp4");
const t=setTimeout(()=>{console.log("TIMEOUT");process.exit(1);},3000);
s.on("message",m=>{clearTimeout(t);console.log(m.length+"B hex="+m.toString("hex"));s.close();process.exit(0)});
s.send(Buffer.concat([Buffer.from("SAMP"),Buffer.from([127,0,0,1]),
  (()=>{const b=Buffer.alloc(2);b.writeUInt16LE(7777);return b;})(),
  Buffer.from("i")]),7777,"127.0.0.1");'
```

### Other opcodes (all verified)

- `'p'` ping — request `SAMP ip port 'p' + 4 arbitrary bytes` (15 B), reply echoes the same 15 B.
- `'r'` rules (150 B reply), parsed:

  ```json
  {"allowed_clients":"0.3.7, 0.3.DL","artwork":"Yes","lagcomp":"On",
   "mapname":"San Andreas","version":"omp 1.5.8.3079","weather":"0",
   "weburl":"open.mp","worldtime":"12:00"}
  ```

- `'c'` players — 13 B reply, player count 0. (Count is 16-bit, then per player:
  u8 name length, name, i32 score.)
- `'o'` open.mp detection ("This is how we detect open.mp, but also let's send
  some extra data") — 27 B reply: four u32-length-prefixed strings (discord
  invite, light banner, dark banner, logo), all empty here.
- `'x'` RCON — request `SAMP ip port 'x' + u16 passLen + password + u16 cmdLen + command`.
  **The two u16 lengths must each directly precede their string**, and
  `cmdLen` must exactly equal the remaining bytes, otherwise the server
  **silently drops** the packet (no reply at all). Verified working from a
  cold boot with password `dev123`:

  ```
  query:  53414d50 7f000001 611e 78 0600 646576313233 1300 "echo cold_boot_rcon"   (cmdLen 19 = 0x13)
  reply:  header + u16 len + "cold_boot_rcon"
  wrong password -> header + u16 22 + "Invalid RCON password."
  ```

  RCON responses are sent as one UDP packet per console output line
  (u16 length + line, after the 11-byte header).

### Classic-format probe (documented failure)

```
query  (13 B): 53 41 4d 50 7f 00 00 01 61 1e 61 1e 69   (port twice)
result: TIMEOUT — no response from open.mp 1.5.8.3079
```

The client must therefore send the **11-byte single-port form** against this
server. (When the handler receives the 13-byte form it reads byte 10 — the
low byte of the duplicated port, 0x61 = 'a' — as the opcode and drops the
packet; with `logging.log_queries: true` this shows up in logs as `[query:a]`.)

## 6. Join/handshake notes for the client developer

From `Server/Components/LegacyNetwork/legacy_network_impl.cpp` and the open.mp
RakNet fork (`SAMPRakNet.cpp/.hpp`), all confirmed against release 1.5.8.3079:

- **RakNet legacy packet IDs** (`Include/raknet/PacketEnumerations.h`,
  `RAKNET_LEGACY` enum): `ID_OPEN_CONNECTION_REQUEST = 24 (0x18)`,
  `ID_OPEN_CONNECTION_REPLY = 25 (0x19)`,
  `ID_OPEN_CONNECTION_COOKIE = 26 (0x1A)`,
  `ID_NEW_INCOMING_CONNECTION = 30 (0x1E)`, `ID_RPC = 20 (0x14)`.
- **Connection cookie challenge** (anti-flood): the first
  `ID_OPEN_CONNECTION_REQUEST` carries two bytes at offset 1 XORed with a
  magic constant. If `(xord ^ 0x6969)` (`SAMP_PETARDED`) — or
  `(xord ^ 0x6D70)` (`OMP_PETARDED`, 'mp') — does not match the server's
  per-IP cookie, the server replies `0x1A + u16 cookie` (3 bytes) and drops
  the request; the client must resend the connection request with
  `cookie ^ 0x6969` in those bytes. Cookies reseed every
  `network.cookie_reseed_time` ms (default 300000). `network.use_lan_mode:
  false` here, so cookies are active.
- **Client version check**: the PlayerConnect RPC must carry version
  `4057` (0.3.7) or `4062` (0.3.DL) and a `challenge` equal to
  `serverToken ^ version`. With `artwork.enable: true` (default) and
  `network.allow_037_clients: true` (default) both versions are accepted;
  mismatched versions get denial RPC **130** with a reason byte and are
  disconnected.
- **Denial RPC**: `RakNetLegacyNetwork::OnPeerConnect` sends RPC 130
  (unreliable) with `uint8(reason)` on version mismatch / denial.
- **NPC vs player**: the remote system's `authType` must be
  `AuthType_Player` for player joins (NPC path is separate, RPC different).
- **open.mp client detection**: RPC with `OmpVersion` field —
  `IsPlayerUsingOmp` / `SetPlayerOmpVersion` — lets the server know the peer
  is an open.mp client rather than stock 0.3.7. Not required for 0.3.7-style
  joins.
- **`network.use_omp_encryption: false`** (default here): the optional omp
  packet encryption (keyed XOR per player) is disabled.
- **Flood limits** (defaults, all active): `messages_limit 500`,
  `message_hole_limit 3000`, `acks_limit 3000`,
  `minimum_send_bits_per_second 96000`, `player_timeout 10000` ms,
  `grace_period 5000` ms, `minimum_connection_time 0`. Exceeding message/ack
  limits bans the source IP for `limits_ban_time` (60000 ms) — relevant when
  hand-rolling a client.
- **MTU**: `network.mtu = 576` (0.3.7 limit; 0.3.DL allows 1500).
- **Artwork/artifacts HTTP server**: `artwork.enable: true` runs a web server
  on **TCP 7777** serving custom models (`/models`); 0.3.7-style clients that
  don't request artwork can ignore it.
- **Join visibility**: `logging.log_connection_messages: true` (default), so
  connect/disconnect attempts appear in `docker logs` / `log.txt`;
  `log_queries: true` additionally logs every query as
  `[query:<opcode>] from <ip>` — handy while building the client.
- The server announced itself in the rules as `version = "omp 1.5.8.3079"`
  and `allowed_clients = "0.3.7, 0.3.DL"` — i.e. it presents as an open.mp
  server that still speaks the legacy 0.3.7 RakNet protocol on the wire.

## 7. Extra tooling on this machine

- `/tmp/omp-release/` — downloaded release tarball + extracted `Server/`.
- `/tmp/omp-run-context/` — docker build context (Dockerfile, entrypoint, server copy).
- `/tmp/sqvenv/` — python venv with the `samp-query` package (known-good
  reference client for queries and RCON):

  ```bash
  echo "echo hi" | /tmp/sqvenv/bin/python /tmp/sqvenv/sq_rcon.py 127.0.0.1 7777 dev123
  ```

  (`sq_rcon.py` was copied from the samp-query repo's `samp_query/rcon.py` CLI.)
