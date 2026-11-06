# History of removed reports

One short entry per dossier that was deleted from `samp-web/docs` on 2026-11-06 because it was a one-off run report or a finished
slice record. What they established is in the code, its tests and [STATUS.md](STATUS.md); open points are in
[LIMITATIONS.md](LIMITATIONS.md). The numbers below are copied from the reports' own summaries; the raw run artefacts (screenshots,
logs, `proof.json`) had already been removed on 2026-11-05. The native-evidence dossiers are condensed in
[NATIVE_EVIDENCE.md](NATIVE_EVIDENCE.md). Every heading is the old directory name, so old code comments can be looked up here.

## clientcheck-2026-10-28

ClientCheck (RPC 103) honest answering, roadmap slice 5.2. The client parses the 9-byte server challenge (`u8 Type, u32 Address,
u16 Offset, u16 Count`) and answers only what it can compute truthfully (the 0x48 timing probe); everything else stays unanswered and
is counted, because a fabricated integrity byte would be a spoof. Reply is 6 bytes (`u8 Type, u32 Address, u8 Results`), RPC 103,
HIGH_PRIORITY, RELIABLE_ORDERED, channel 0. Implemented with unit tests (suite 691/691 at the time); live-server behaviour of the
reply was deferred. Policy kept in `samp-web/src/client/client-check.ts`.

## melee-animid-2026-10-29

Melee AnimationID sending (OPEN 4). Only packet 207 (PlayerFootSync) carries the player animation (U16 AnimationID + U16
AnimationFlags); open.mp reads it unconditionally and relays it verbatim. The client used to write zeros, so remote players never
saw our swings. Slice: the sender emits the table id of the clip we ourselves play (self-consistency, not native parity). Result:
implemented and two-client browser-accepted on 2026-10-29 (gate PASS).

## melee-first-slice-2026-10-24

First melee slice (roadmap 3.2): `melee.dat` parsing, the swing on the fire path, RPC 115 Give report with the authored value.
Explicit stubs and [JUDGEMENT] calls were listed per OPEN item of the melee evidence. Integrated 2026-10-24 as applied and
unit-tested, **not** browser-accepted at that time.

## public-join-browser-2026-10-23

Measurement script `samp-web/scripts/verify-public-join-browser.cjs` for joining a public server from the browser. Facts recorded:
the server, nickname and bridge come only from the UI form (no URL parameter); the server field accepts an IPv4 literal and port only;
the bridge needs its allowlist to reach a public host. A pass of `measured` means the full window ran online, not that the session
performed well. Written and dry-run checked when the report was made; later public runs are in [VERIFICATION.md](VERIFICATION.md)
and [LIMITATIONS.md](LIMITATIONS.md) section 1.

## reload-zombie-2026-10-30

A closing tab sends no RakNet disconnect, so open.mp keeps the slot for `player_timeout` (10 000 ms) and a reload with the same
nickname got RPC 130 "name in use". Fix: `MpConnection.releaseOnPageHide()` and `releaseSlotOnPageHide` send the normal
disconnect on `pagehide`. Unit-tested, then browser-accepted on 2026-10-30: `controlDenied 6/6`, `fixAccepted 6/6`,
`fixPartQuit 6/6`.

## rp-registration-runs-2026-10-30

Registration runs with a throwaway account on four allowlisted RP servers, gated by `--allow-registration`, own bridge per run,
10-minute per-server cooldown, no chat typing. WTLS 2: registered and spawned, then the connection was lost about 17 s later
(see the next entry). Trinity RP and RDS stopped at a referral wall (external identity), not registered. Valrise RPG: password
accepted, reached the server's own character-selection UI, spawn clicks ignored by the server.

## seat-desync-fresh-server-2026-11-02

On a freshly restarted server the client tore down the RPC 70 forced seating whenever the seating car streamed out, and the
just-created spawn car flaps (stream in, out, in) within about 1 s. This was a client defect, fixed in one hunk in
`samp-web/src/client/samp-session.ts` with tests; re-proved in the browser on a freshly restarted container (victim in vehicle 1,
rammer in vehicle 2).

## session-liveness-2026-10-30

ICE failure and tab freeze/discard. Verdict: no session stays "online" indefinitely on either path; both are bounded by the RakNet
liveness detector (measured 14.8 s). What is missing is a transport-specific early signal and page-lifecycle hygiene, which need a
browser to justify. Evidence tests: `samp-web/src/worker/session-liveness.test.ts` and
`opensa-main/packages/game/src/plugins/mp/mp-connection-rtc-liveness.test.ts`. The gate scripts are in
[session-liveness-gate-2026-10-30](session-liveness-gate-2026-10-30/README.md).

## uif-play-2026-11-01

First browser session on UIF Freeroam (94.23.145.137:7776). Run 1: connected through a dedicated allowlisted bridge, class selection
rendered (311 classes), answered the server's teleport dialog, spawned, 120 players / 22 vehicles / 15 textlabels / 79 objects
streamed, 60 FPS steady, own ping 57/53/95 ms. Run 2: 10+ minutes of sustained play, PASS (own ping 51/54/53 ms). Run 3 and two
2026-11-03 follow-ups checked the `/t` teleport menu and jump scenes. The server re-issues a random five-weapon RPC-67 set, which
two weapon tests pin.

## vehicle-copy-yield-2026-10-29

Stationary-victim shove (stage 1 of the copy-yield design). The wire stays authoritative; a remote vehicle copy is a kinematic body
that yields locally when the local player's own twin presses on it, without transmitting any copy motion. Implemented and
two-client browser-accepted on 2026-10-29 (gate PASS; the first attempt passed the new shove boundary but failed against the old
gate and was kept as a preserved attempt); code in `remote-vehicle-collision.ts`.

## wan-gunplay-2026-10-28

10-minute run on Stunt Earth (91.134.166.76:8085) measuring the fire-ray sampling chain at real ping, roadmap 5.3 phase 1.
The rendered pose trails each remote's newest sync by only 24-30 ms (catch-up p50 24, p95 30 over 7 moving remotes); the dominant
error is the server's own sync cadence (per-remote mean gap p50 143 ms, worst 459 ms). Conclusion: no measured client defect, so a
rewind/interpolation fix (phase 2) was not justified. fps p50/p95 60/60.2, heap 938 to 1075 MB over the window.

## wtls-connection-lost-2026-10-30

WTLS 2 (176.31.198.245:7777) drops the connection after spawn: 4 of 4 sessions died the same way (17 s / 103 s / 19 s / 22 s after
spawn) with `reliable message unacknowledged`. The server's ACK stream to us stops for 10-13 s while its sync stream keeps flowing.
The client constant is `timeoutMs = 10_000` in `samp-web/src/raknet/client.ts` (the oldest un-ACKed reliable message measured from
its first send). Pinned by `client-timeout-predicate.test.ts`. The report only characterized the failure; no repository file was modified.

## local-twin-damage-2026-10-31

RPC 106 on the player's own car (slice 2b): the claimed-vehicle damage route in `plugins/mp/mp-world.ts` and
`vehicle/vehicle-damage.system.ts` (`applyWireAction` with restore / deform / detach). Browser-accepted on 2026-10-31 (two-client
gate, first run). The derby fixture pair used by later damage gates was `derby.pwn` SHA-256
`da3b4cba432e4ce842bc305cee3d91f661013a16760b58fe89a71dd0dc9e2907` and `derby.amx` SHA-256
`15729cc2ac51a1dadad4b79736ec7368c7d8217409798c11ea845de3168da619`; the current fixture is v6
([VERIFICATION.md](VERIFICATION.md)).
