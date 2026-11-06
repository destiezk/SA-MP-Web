# Gateway hardening (2026-11-05)

Scope: `samp-web/src/bridge/**` and `docs/BRIDGE.md` only. `src/netcode/`, `src/mp-sync/`, the
browser client (`opensa-main`), dependencies and assets are untouched.

## In plain words

The bridge is a WebSocket-to-UDP relay. Whoever can connect to it can make **its machine**
send UDP to any `host:port` that machine can reach. For a gateway you run for yourself that is
the feature: connect to `127.0.0.1:7777`, a LAN server, or any public server. For a **public**
gateway it means strangers can aim your server at your internal network (`10.x`, `192.168.x`,
cloud metadata `169.254.169.254`, services on its own loopback) or use it as a UDP source
against third parties.

This slice adds protections for the **operator of a public gateway**. All of them are **opt-in**.
With no `BRIDGE_*` variable besides `BRIDGE_PORT`/`BRIDGE_HOST` the gateway behaves exactly as
before: any valid target (127.0.0.1, 10.x, 192.168.x, hostnames, public), no token, no Origin
check, no limits, no refusal to start. A personal/local gateway needs to enable nothing.

## What was done

| Area | Opt-in switch | Behaviour |
|---|---|---|
| Target allowlist | `BRIDGE_ALLOW_TARGETS` | `host:port`, `host:*`, `*:port`, IPv4 CIDR (`10.0.0.0/8:7777`); anything else closed with WS **4403** |
| Private-range blocking | `BRIDGE_BLOCK_PRIVATE_TARGETS=1` | loopback/private/link-local/CGNAT/multicast/reserved refused on the *resolved* IP; only an explicit IP/CIDR allowlist rule re-allows |
| Refuse to start | `BRIDGE_REQUIRE_ALLOWLIST=1` | startup error without an allowlist |
| Start-up warning | (automatic) | non-loopback bind (or `BRIDGE_PUBLIC=1`) without allowlist: one warning, nothing else changes |
| Origin | `BRIDGE_ALLOWED_ORIGINS` (+ `BRIDGE_ALLOW_MISSING_ORIGIN=1`) | exact match at upgrade, HTTP 403; `*` refused for non-loopback/public |
| Token | `BRIDGE_ACCESS_TOKEN` | `?token=` or `Sec-WebSocket-Protocol: samp-bridge, bridge-token.X`; SHA-256 + `timingSafeEqual`; never logged; HTTP 401 |
| Limits | `BRIDGE_MAX_SESSIONS`, `BRIDGE_MAX_SESSIONS_PER_IP`, `BRIDGE_RATE_MAX`, `BRIDGE_RATE_WINDOW_MS` | 503 / 429; unset or `0` = unlimited; IPv6 keyed by /64 |
| Proxy | `BRIDGE_TRUST_PROXY=1` | per-IP key = last `X-Forwarded-For` entry |
| TLS | `BRIDGE_TLS_CERT` + `BRIDGE_TLS_KEY` | built-in `https` listener -> `wss://` (the listener is now `http`/`https.createServer` + `ws` `noServer`) |
| WebRTC | `BRIDGE_DISABLE_WEBRTC=1` | do not load node-datachannel |

Code: `src/bridge/access.ts` (pure rules), `gateway-config.ts` (env -> options + startup checks),
`server.ts` (upgrade handler, signal-room join guard, TLS), `webrtc-relay.ts` (accepts the
pre-resolved address). Full variable reference, allowlist syntax, Caddy and nginx configs:
[`../BRIDGE.md`](../BRIDGE.md) section 6.

Details worth knowing:

- Policy is evaluated **after** name resolution (only when an allowlist or blocking is on): one
  IPv4 lookup (3 s timeout), every returned address must pass, and the UDP socket then connects
  to that IP, not the name, so a DNS rebind between check and use cannot happen. Hostname rules
  and `*` never unlock internal ranges (when blocking is on); numeric IP spellings (`2130706433`,
  `0x7f.1`, `0177.0.0.1`, `127.1`) are refused; IPv4-mapped IPv6 answers are unwrapped and judged
  as IPv4; other IPv6 is unsupported (the relay sockets are udp4).
- The same guard covers the WebRTC `join` target. Frames that arrive while the lookup runs (the
  offer) are held and replayed to the new endpoint (tested with a deliberately slow lookup).
- Access checks run on the upgrade request, before a WebSocket or UDP socket exists: rate ->
  Origin -> token -> caps; the target policy runs just before the handshake completes but its
  verdict is delivered after it, so the client can read close 4403.
- Back-compat is pinned by tests: `gateway-access.test.ts` "default: ... accepts ANY valid
  target" (127.0.0.1, `localhost`, 10.x, 192.168.x, 169.254.x, 172.16.x, public; with and
  without `publicMode`), and `access.test.ts` / `gateway-config.test.ts` cover the off-by-default
  evaluation and config.
- Earlier docs (`public-join-browser-2026-10-23/README.md`) describe `BRIDGE_ALLOW` and a 4403
  close. **Neither existed in `src/`** when this slice started; the real variable is now
  `BRIDGE_ALLOW_TARGETS` (that doc is not edited here and is stale on this point).
- Side fix found while testing: an ICMP unreachable can be reported in the UDP *send callback*
  instead of the socket `error` event (kernel/libuv race, about 50 % on this macOS). It was
  silently swallowed, which made `server.test.ts` "ICMP-derived ECONNREFUSED keeps the relay
  session up" flaky; it is now logged as the same non-fatal `udp error` (8/8 green afterwards).

## Threat model

Protected (when the corresponding option is on):

- strangers using the gateway to reach internal addresses (allowlist, private blocking,
  rebinding-proof);
- other websites driving a visitor's browser to your gateway (Origin);
- people without the link/secret (token);
- connection floods that exhaust sockets/timers (caps, rate limit);
- token leakage through logs/responses (not logged, not echoed; BRIDGE.md shows how to keep it out
  of proxy logs).

**Not** protected - needs a firewall / upstream controls:

- DoS: no bandwidth/packet-rate limit per session, only connection counts.
- UDP amplification/abuse through an *allowed* target at full speed; use egress firewall rules on
  the gateway host (only the game servers) as the real backstop, allow only servers you trust.
- WebRTC signal mode: remote ICE candidates make the bridge send STUN to client-chosen addresses;
  unfiltered. Use `BRIDGE_DISABLE_WEBRTC=1` unless required.
- A token in a URL is not secret from whoever has the URL (`localStorage` `mp.bridgeUrl`); it is a
  gate for casual outsiders, not per-user auth. Origin is only meaningful for browsers.
- Client side unchanged: the browser UI cannot send a subprotocol, so only `?token=` works; HTTP
  refusals (401/403/429/503) appear to the page as a generic connection failure.
- With `BRIDGE_TRUST_PROXY=1` the bridge must be reachable only from the proxy.

## Client (no change in this slice)

`bridgeTransportUrl` (`src/raknet/bridge-url.ts`) preserves the path and query of the Bridge URL
and sets `target=` (WS) or `signal=` (WebRTC); the Connection settings validator accepts a
`wss://` URL with a query (pinned by the test "passes ... bridge path/query through intact" in
`opensa-main/apps/web/src/ui/mp/connection-settings.test.ts`). So the operator publishes
`wss://gw.example.com/?token=SECRET` as the Bridge URL, and lists the page origin (for example
`https://play.example.com`) in `BRIDGE_ALLOWED_ORIGINS`.

## Verification

```sh
cd samp-web
npx tsc --noEmit
npx tsx --test src/bridge/     # 103 tests: access 45, gateway-config 18, gateway-access 24, existing 16
```

Negatives first in every file. Exercised on loopback with ephemeral ports: refused/accepted
upgrades with real `ws` clients, a real UDP echo relay through allowed targets (including a
hostname resolved by an injected resolver and pinned), a mocked WebRTC peer connection for the
join path, and wss:// with a self-signed certificate generated by `openssl` in a temp directory.
CLI smoke (no browser): a bad `BRIDGE_ALLOW_TARGETS` and `BRIDGE_REQUIRE_ALLOWLIST=1` without an
allowlist exit 2 with a one-line reason; a loopback start prints the policy summary and never
the token.

## Not verified

- No browser was used: `wss://` from a real page with `?token=` and Origin enforcement in a real
  browser are untested (the client was not modified; behaviour follows from tests with `ws`
  clients and from the pinned URL-handling test).
- The Caddy and nginx configs in BRIDGE.md were checked by reading only; neither server nor a real
  domain/certificate was used. Reverse-proxy header behaviour (`X-Forwarded-For`, upgrade,
  timeouts) comes from documentation, not from a run.
- Built-in TLS: self-signed on loopback only; no certificate renewal/reload.
- No real remote game server and no DNS-rebinding test against real DNS (resolver injected).

## Live check, 2026-11-05 (coordinator)

[live-check/bridge-live.cjs](live-check/bridge-live.cjs) starts the real bridge on 127.0.0.1:18766 with
`BRIDGE_ALLOW_TARGETS=127.0.0.1:7777`, `BRIDGE_ACCESS_TOKEN=s3cret` (deliberately short; the bridge warns) and
`BRIDGE_MAX_SESSIONS_PER_IP=2`, then opens real WebSockets (loopback only, no browser):

| request | observed |
|---|---|
| no token | HTTP **401**, no WebSocket |
| allowed target + token | opened; session relayed to 127.0.0.1:7777 |
| `8.8.8.8:7777` + token | opened, error frame, close **4403** “target not allowed” |
| `10.0.0.5:7777` + token | close **4403** (not on the allowlist) |

The server log named each refusal and never printed the token. Not exercised live: Origin allowlist, TLS (`wss://`),
rate limits, `BRIDGE_BLOCK_PRIVATE_TARGETS`, WebRTC, a real browser behind a real reverse proxy — unit tests only.
With **no** env set the bridge keeps its old behaviour (any valid target), covered by tests; the browser gates of this
session (UI connect, weapons, trains, planes, lamps, menu, drive-by) all ran through the rewritten `server.ts` that way.
