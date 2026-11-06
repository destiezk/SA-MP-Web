# The browser bridge (WebSocket ⇄ UDP)

Browsers cannot send raw UDP, and every SA-MP / open.mp server speaks only UDP
(port 7777 by default: game traffic AND the `"SAMP"` query channel). The
bridge is a tiny relay that gives a browser tab the same datagram pipe the
Node client gets from `node:dgram`:

```
browser tab ── WebSocket ── bridge (Node) ── UDP ── open.mp server
   WebSocketTransport        server.ts        127.0.0.1:7777
   (src/raknet/)             (src/bridge/)
```

Everything above the transport is byte-identical between the UDP path
(`npm run connect`) and the browser path (`npm run connect:ws`): the RakNet
handshake, obfuscation, ACKs — the server cannot tell which transport a
client used.

---

## 1. Running it

```sh
# terminal 1 — the bridge (must run where it can UDP-reach the game server)
npm run bridge
# env overrides:
#   BRIDGE_PORT   listen port          (default 8765)
#   BRIDGE_HOST   listen address       (default 127.0.0.1 — not exposed)
# every other BRIDGE_* variable is an opt-in access restriction for a PUBLIC
# gateway — see §6; a personal/local gateway needs none of them

# terminal 2 — the full client stack over the bridge
npm run connect:ws                                    # ws://127.0.0.1:8765/?target=127.0.0.1:7777
npm run connect:ws -- ws://127.0.0.1:8765/?target=127.0.0.1:7777 MyNick
```

The `target` in the URL is the real SA-MP server; the client stack needs the
same host/port for the RakNet obfuscation mask (server port `^ 0xCC`) and the
`ID_NEW_INCOMING_CONNECTION` echo, so it is parsed out of the bridge URL.

In-process use (what the tests do):

```ts
import { startBridge } from '../bridge/server.js';
const bridge = await startBridge({ port: 0 });
// bridge.wsUrl('127.0.0.1:7777') -> ws://127.0.0.1:<ephemeral>/?target=127.0.0.1:7777
// bridge.sessions() -> live per-session counters (wsIn/wsOut/udpIn/udpOut)
await bridge.close();
```

## 2. The WebSocket protocol

One connection = one relay session = one dedicated UDP socket:

- **Connect** to `ws://HOST:PORT/?target=HOST:PORT`.
- **Client → server:** every *binary* WS message becomes exactly **one** UDP
  datagram to the target. No coalescing, no reordering (TCP carries the WS
  leg; the bridge forwards in arrival order).
- **Server → client:** every UDP datagram from the target becomes exactly
  *one* binary WS message.
- Text frames are ignored (the relay protocol is binary-only). Zero-length
  messages are valid and become zero-length datagrams.
- Message size is capped at the maximum UDP payload (65 507 B); in practice
  the RakNet client sends ≤ 1472 B (its MTU budget) and the server drops
  anything larger anyway.
- The session's UDP socket is `connect()`ed to the target: only datagrams
  from the target itself are relayed back (no source spoofing into the
  browser's stream).

Datagram semantics are preserved exactly because the RakNet layer on top
depends on them: 1 message = 1 datagram, boundaries intact (verified by unit
test incl. zero bytes and 1500 B payloads).

### Target selection

By default the relay accepts any syntactically valid IPv4/hostname and port target —
loopback, LAN and public servers alike (so `127.0.0.1:7777` and LAN servers just work).
It binds to loopback by default. If you expose it to other people, this relay can send
UDP datagrams to anything reachable from its host: restrict it with the **opt-in**
controls in §6 (`BRIDGE_ALLOW_TARGETS`, `BRIDGE_BLOCK_PRIVATE_TARGETS`, ...).

### Lifecycle / close codes

| Code | Meaning |
|---|---|
| 1000/1001 | normal close (client went away / bridge shutting down) |
| 1011 | internal error (e.g. target host unresolvable) |
| 4400 | missing or malformed `?target=` (expected `host:port`) |
| 4403 | target refused by `BRIDGE_ALLOW_TARGETS` / `BRIDGE_BLOCK_PRIVATE_TARGETS` (text frame `{"bridge":"error","code":4403,...}` first; for a signal-room `join`: `{"type":"error","code":4403,...}`) |
| 4408 | idle timeout |
| 4409 | signal room full (see §4) |

Access refusals that happen **before** the WebSocket exists (only when the matching
option is configured) are plain HTTP statuses on the upgrade request: `401` wrong/missing
token, `403` Origin not allowed, `429` per-IP cap or rate limit, `503` total cap. A browser
shows these as a generic failed connection (it cannot read the status).

**Idle timeout:** a session with no traffic in either direction for 60 s
(configurable via `startBridge({ idleTimeoutMs })`) is closed on both sides —
the WS client and the dedicated UDP socket. Any datagram resets the timer.
Browser tabs should still close the WebSocket when leaving a server; the
timeout is the safety net for crashed tabs.

## 3. The client side

`src/raknet/websocket-transport.ts` implements the existing `Transport`
interface over the **global** `WebSocket` (all browsers; Node ≥ 22) in binary
`arraybuffer` mode — no dependencies:

- `send()` = one binary message. Datagrams sent before the socket opens are
  queued (bounded) and flushed in order, so first-attempt timing matches UDP.
- Each binary message received = one datagram handed to `RakNetClient`.
- Reports MTU 1500 like the UDP transport: `RakNetClient` subtracts RakNet's
  28-byte UDP header allowance to get the same 1472-byte budget the server
  enforces — the constraint is the *server's* MTU, not the transport's.

`src/client/connect-ws.ts` is the end-to-end proof: identical flow to
`connect.ts` (query → handshake → PlayerConnect → PlayerInit → class → spawn
→ 30 Hz foot sync), but even the `"SAMP"` query datagrams go through the
bridge.

## 4. WebRTC signaling

The bridge also answers real WebRTC connections and relays each unordered,
unreliable DataChannel message to one UDP datagram. This path was verified
headlessly on 2026-10-18; see WebRTC_TRANSPORT.md (historical report, removed from the repository) for
the signaling protocol, tests and browser integration status.

`npm run bridge` loads the already installed `node-datachannel` polyfill for
the bridge endpoint. A browser connects to `ws://HOST:PORT/?signal=ROOM` and
sends `{"type":"join","target":"host:port"}` as its first frame. The bridge
validates the target, answers the SDP offer and exchanges ICE
candidates. Game traffic then uses the DataChannel; signaling stays on WS.
If the native module is unavailable, the CLI logs that WebRTC endpoints are
disabled and the WebSocket datagram relay remains available.

Legacy two-browser signal rooms still accept other first frames and pair at
most two peers, forwarding their text verbatim. They are separate from the
browser-to-bridge WebRTC endpoint selected by the `join` frame.

The DataChannel replaces the browser-to-bridge leg. The bridge still owns a
connected UDP socket to the game server, which speaks no WebRTC itself.

## 5. Deployment notes

- **Run the bridge near the game server** (same host or LAN, ideally < 5 ms).
  Every datagram crosses the WS leg (TCP: connection setup, headers ~2–14 B,
  no Nagle surprises for full frames) plus one UDP hop. The RakNet RTO is
  `max(3 × RTT, 30 ms)` with no doubling, so a large extra RTT slows
  retransmits; a local bridge keeps the added latency in the low single-digit
  milliseconds (loopback ≈ 1 ms).
- One WS connection per client tab. Each holds one UDP socket + one timer —
  thousands of sessions are trivial resource-wise; the game server's own
  connection/rate limits are the real ceiling.
- Secure the bridge: it relays datagrams to reachable UDP targets. Keep the
  default loopback bind unless you need otherwise. For a gateway other people can
  reach, read §6 (opt-in allowlists, token, limits, wss:// via Caddy/nginx or built-in
  TLS; message boundaries survive proxies).
- The bridge is protocol-agnostic (pure datagram relay); it never parses
  RakNet or SA-MP traffic.

## 6. Hardening a public gateway (all opt-in)

**Why.** A bridge is a UDP relay: whoever can open a WebSocket to it can make it send
datagrams to any `host:port` its machine can reach. On your own machine that is exactly
what you want. On a **public** gateway it lets strangers use your server as a UDP relay
into your internal network (`10.x`, `192.168.x`, cloud metadata `169.254.169.254`, the
host's own loopback services) or as a source for flooding third parties. The controls
below protect the **operator of a public gateway**. **If the gateway is personal/local
(default `127.0.0.1` bind) you do not need to enable anything** — with no `BRIDGE_*`
variable besides port/host, behaviour is exactly the historical one: any valid target,
no token, no Origin check, no limits, nothing refused at startup.

Every variable below is optional and off by default. Invalid values are a startup error
(exit code 2, one line explaining why) — a typo never silently disables a protection.
A variable that is set but empty is also an error (an unset compose variable must not
quietly turn a protection off).

| Variable | Meaning |
|---|---|
| `BRIDGE_PORT`, `BRIDGE_HOST` | listener (default `8765`, `127.0.0.1`) |
| `BRIDGE_ALLOW_TARGETS` | comma list of allowed targets (below). Set = a target not matching any rule is refused with close **4403**. Unset = any target. |
| `BRIDGE_BLOCK_PRIVATE_TARGETS=1` | refuse targets in loopback / private / link-local / CGNAT / multicast / reserved ranges (list below), checked on the **resolved** address. Combine with an allowlist: only an explicit IPv4/CIDR rule can then re-allow an internal address. Off by default. |
| `BRIDGE_REQUIRE_ALLOWLIST=1` | refuse to start unless `BRIDGE_ALLOW_TARGETS` is set. Off by default. |
| `BRIDGE_ALLOWED_ORIGINS` | comma list of exact origins (`https://play.example.com,http://localhost:5173`). Checked at the upgrade → `403`. No `*` when the bind is non-loopback or `BRIDGE_PUBLIC=1`. A request with **no** Origin header (non-browser client) is refused unless `BRIDGE_ALLOW_MISSING_ORIGIN=1`. |
| `BRIDGE_ACCESS_TOKEN` | shared secret. Client sends `?token=SECRET` or `Sec-WebSocket-Protocol: samp-bridge, bridge-token.SECRET` → otherwise `401`. Constant-time compare; never logged or echoed. Use token-safe characters (`openssl rand -hex 24`). |
| `BRIDGE_MAX_SESSIONS`, `BRIDGE_MAX_SESSIONS_PER_IP` | caps on concurrent connections (relay sessions **and** signal rooms; a handshake holds its slot). `503` / `429`. Unset or `0` = unlimited. |
| `BRIDGE_RATE_MAX`, `BRIDGE_RATE_WINDOW_MS` | at most `RATE_MAX` accepted new connections per IP per window (default window 60000 ms) → `429`. Unset = unlimited. |
| `BRIDGE_TRUST_PROXY=1` | behind a reverse proxy: key per-IP limits on the **last** `X-Forwarded-For` entry (the one your proxy appended) instead of the proxy's own address. Only with the bridge reachable solely from that proxy. |
| `BRIDGE_PUBLIC=1` | treat a loopback bind as public (reverse-proxy deployment): same startup warning as a non-loopback bind, `*` origin refused. Restricts nothing by itself. |
| `BRIDGE_TLS_CERT`, `BRIDGE_TLS_KEY` | PEM files → the listener serves `wss://` itself (both required). |
| `BRIDGE_DISABLE_WEBRTC=1` | do not load node-datachannel; signal rooms stay the harmless two-browser text relay. Recommended on public gateways that do not need WebRTC (see "not protected"). |

Binding to a non-loopback host (or `BRIDGE_PUBLIC=1`) **without** `BRIDGE_ALLOW_TARGETS`
prints exactly one startup warning; it never changes behaviour.

### Allowlist syntax

`BRIDGE_ALLOW_TARGETS=game.example.com:7777,203.0.113.7:7777,203.0.113.8:*,*:7778,10.0.0.0/8:7777`

| Entry | Matches |
|---|---|
| `host:port` | that host name (case-insensitive, trailing dot ignored) on that port |
| `A.B.C.D:port` | that IPv4 on that port |
| `A.B.C.D/N:port` | any IPv4 in the CIDR (prefix 8-32) on that port |
| `host:*`, `A.B.C.D:*`, `CIDR:*` | any port |
| `*:port`, `*:*` | any host (never re-allows internal ranges when `BRIDGE_BLOCK_PRIVATE_TARGETS=1`) |

Rejected at startup (whole value, every bad entry listed): empty value or empty entry
(`a:1,,b:2`), missing port, port `0` / `65536` / signed / hex, IPv6 or IPv4-mapped
literals, non-canonical IPv4 spellings (`2130706433`, `0x7f.1`, `0177.0.0.1`, `127.1`),
CIDR prefix below 8 or malformed, wildcard sub-domains (`*.example.com`), invalid names.

### What "checked after resolution" means

Only when an allowlist or `BRIDGE_BLOCK_PRIVATE_TARGETS=1` is on, the gateway resolves
the target name **once** (IPv4, 3 s timeout), judges the *resolved* address(es), and then
connects the UDP socket to that exact IP — there is no second lookup, so DNS rebinding
between "check" and "use" is impossible. Consequences:

- `evil.example → 127.0.0.1` / `10.x` / `169.254.169.254` is refused when blocking is on,
  even if `evil.example:7777` is on the allowlist (name and `*` rules never re-allow
  internal space; write the IP/CIDR rule if you really mean it).
- A name with several A records is refused if **any** of them is refused.
- Numeric spellings (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`) are refused
  outright; IPv6 answers are unsupported (udp4 relay); IPv4-mapped IPv6 answers are
  unwrapped and judged as their IPv4.
- The denial text is generic (`target not allowed`); the resolved address is never echoed.
- The same check guards the WebRTC `{"type":"join","target":...}` frame.

Blocked ranges (`BRIDGE_BLOCK_PRIVATE_TARGETS=1`): `0.0.0.0/8`, `10/8`, `100.64/10`,
`127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.168/16`, `198.18/15`,
`224/4`, `240/4` (incl. `255.255.255.255`). Documentation ranges (`203.0.113/24`, ...) are
not blocked.

### Telling the client (token, origin)

The client keeps the gateway URL's path **and query** and adds `target=`/`signal=` itself
(`samp-web/src/raknet/bridge-url.ts` `bridgeTransportUrl`; the Connection settings validator
in `opensa-main/apps/web/src/ui/mp/connection-settings.ts` accepts any `ws://`/`wss://` URL
without user:pass/fragment, and its test "passes … bridge path/query through intact" pins this).
So the operator publishes, for example:

```
Bridge URL (Connection settings):  wss://gw.example.com/?token=3f9c...e1
```

and the client connects to `wss://gw.example.com/?token=3f9c...e1&target=203.0.113.7:7777`.
The browser sets `Origin` to the page's origin automatically — list exactly that origin in
`BRIDGE_ALLOWED_ORIGINS`. Limits of this path (not changed in this slice):

- The browser client has no field for a WebSocket subprotocol, so only `?token=` works from
  it; `Sec-WebSocket-Protocol` is for other clients (it must offer `samp-bridge` too, which the
  server selects; a client offering only the token protocol gets no subprotocol back and
  browsers abort).
- A token in a URL the user types is **not a secret from that user** (it sits in
  `localStorage` `mp.bridgeUrl`). It keeps out drive-by users who do not have the link; it is not
  per-user authentication. Do not rely on it against a hostile public.
- Origin is enforced for browsers only; any script can send any `Origin`. It stops *other
  websites* from using visitors' browsers to reach your gateway.
- The UI's address field takes a literal IPv4 for the game server, so hostname rules mostly
  matter for other clients (`connect:ws`, tools).
- Failure reasons (401/403/429/503) are not visible to the page (browser shows a generic
  connect failure); 4403 closes are visible as the close code/reason.

### TLS / wss://

The bridge listens plain `ws://`. HTTPS pages need `wss://`. Two options:

**(a) Reverse proxy (recommended).** Bind the bridge to `127.0.0.1`, set `BRIDGE_PUBLIC=1`,
`BRIDGE_TRUST_PROXY=1`, and let the proxy terminate TLS. The bridge's idle timeout is 60 s
and RakNet traffic is continuous, so proxy read timeouts must be longer than 60 s.

Caddy (`Caddyfile`; WebSocket upgrade is automatic, `X-Forwarded-For` is set by Caddy and
overwrites client-supplied values unless you configure `trusted_proxies`):

```caddyfile
gw.example.com {
	# certificates are obtained automatically
	log {
		output file /var/log/caddy/gw.log
		format filter {
			wrap json
			fields {
				request>uri query {
					delete token
				}
			}
		}
	}
	reverse_proxy 127.0.0.1:8765 {
		stream_close_delay 5m   # Caddy >= 2.7: keep WebSockets across config reloads
	}
}
```

nginx (`http` block pieces plus a `server`; certificate paths are examples):

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
# no query string in the log: it carries ?token=
log_format gw '$remote_addr [$time_local] "$request_method $uri" $status $body_bytes_sent "$http_origin"';
limit_conn_zone $binary_remote_addr zone=gw_perip:10m;

server {
    listen 443 ssl;
    server_name gw.example.com;
    ssl_certificate     /etc/letsencrypt/live/gw.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/gw.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log /var/log/nginx/gw.access.log gw;

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;   # overwrite, never append client values
        proxy_read_timeout 120s;                          # bridge idle timeout is 60 s
        proxy_send_timeout 120s;
        proxy_buffering off;
        limit_conn gw_perip 16;
    }
}
```

Both configs were checked by reading against the Caddy/nginx documentation only; they were
**not** run (no Caddy/nginx and no real domain were used).

Matching bridge side:

```sh
BRIDGE_HOST=127.0.0.1 BRIDGE_PUBLIC=1 BRIDGE_TRUST_PROXY=1 \
BRIDGE_ALLOW_TARGETS=game.example.com:7777 BRIDGE_BLOCK_PRIVATE_TARGETS=1 \
BRIDGE_ALLOWED_ORIGINS=https://play.example.com \
BRIDGE_ACCESS_TOKEN=$(openssl rand -hex 24) BRIDGE_DISABLE_WEBRTC=1 \
BRIDGE_MAX_SESSIONS_PER_IP=8 BRIDGE_RATE_MAX=30 npm run bridge
```

**(b) Built-in TLS.** `BRIDGE_TLS_CERT=/path/fullchain.pem BRIDGE_TLS_KEY=/path/privkey.pem`
makes the listener `wss://` (Node `https` server, no renewal logic — restart after
renewal). Tested against a self-signed certificate on loopback only.

### Not protected (needs a firewall / upstream controls)

- **Denial of service**: no bandwidth or packet-rate limit per session; limits only bound
  connection counts. Put a firewall / proxy rate limits in front.
- **UDP amplification / abuse through an allowed target**: a session may send datagrams
  at full speed to its allowed target, and replies to the bridge's IP are relayed back. Allow
  only servers you control or trust; use egress firewall rules on the gateway host
  (allow only the game-server addresses) as the real backstop.
- **WebRTC signal mode**: remote ICE candidates make the bridge send STUN checks to
  client-chosen addresses; these are not filtered. Use `BRIDGE_DISABLE_WEBRTC=1` unless needed.
- A token in a URL is visible to whoever uses that URL (see above).

## 7. Testing

```sh
npx tsx --test src/bridge/ src/raknet/ src/client/ src/netcode/
```

- `src/raknet/websocket-transport.test.ts` — transport framing vs a local
  in-process echo WS server (1 send = 1 message, byte-exact incl. zeros and
  1500 B, queue-before-open, close semantics).
- `src/bridge/server.test.ts` — target validation, 1:1 datagram
  preservation (order/boundaries/binary safety over 200 mixed-size
  datagrams), idle-timeout lifecycle, signal-room relay.
- `src/bridge/access.test.ts` — allowlist parser (bad ports, IPv6, numeric IP spellings, CIDR),
  blocked ranges, post-resolution evaluation (rebinding, multi-A, IPv4-mapped), origin policy,
  token comparison, client address, session limiter (pure, no sockets).
- `src/bridge/gateway-config.test.ts` — env matrix: invalid values refuse to start, defaults
  stay unrestricted, the single non-loopback warning.
- `src/bridge/gateway-access.test.ts` — the real bridge on loopback: 401/403/429/503, 4403,
  default "any target accepted", signal-room join policy, wss:// (needs `openssl`, else skipped).
- `src/client/connect-ws.test.ts` — the live end-to-end test: bridge
  in-process + the real client stack against the real open.mp server at
  127.0.0.1:7777; asserts `spawned`, foot sync flowing and an RPC round trip
  after spawn. Skips itself when the server is unreachable
  (`docker start omp-server`).
