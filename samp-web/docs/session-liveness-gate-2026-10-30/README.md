# Session liveness browser gates (prepared 2026-10-30, NOT RUN)

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

Builds the two browser gates designed in the [session-liveness report](../HISTORY.md#session-liveness-2026-10-30)
(§ "What remains browser-unproven"): **ICE `failed` vs the RakNet backstop** and **tab freeze/resume**. The third
designed item (discard/reload zombie) is already browser-accepted by the
[reload-zombie gate](../HISTORY.md#reload-zombie-2026-10-30). Status: scripts written, syntax-checked, pure helpers
unit-tested (23 tests). **No browser was started, no bridge started, `/tmp/samp-overnight.lock` never taken** — the parent
runs it. No production source touched (`samp-web/src/**`, `opensa-main/**` unchanged).

## Files

| File | Purpose |
|---|---|
| `samp-web/scripts/verify-liveness-browser.cjs` | the gate (exact copy: [browser/verify-liveness-browser.cjs](browser/verify-liveness-browser.cjs)) |
| [browser/verify-liveness-browser.test.cjs](browser/verify-liveness-browser.test.cjs) | 23 unit tests of the pure helpers + the in-page RTC observer (fake window) |
| [patch/ice-failed-failrtc.patch](patch/ice-failed-failrtc.patch) | UNAPPLIED 9-line `onconnectionstatechange` -> `failRTC` on `'failed'` in `samp-client.ts openRTC` |
| [patch/ice-failed-failrtc.test.ts.sketch](patch/ice-failed-failrtc.test.ts.sketch) | UNAPPLIED unit test (4 tests, negatives first) for it |

## Answer to "does the session code need a diagnostic?" — no

The `RTCPeerConnection` is created on the MAIN thread by `connectWebRTCTransport` via
`globalThis.RTCPeerConnection` (`webrtc-transport.ts` `globalPeerConnectionFactory`, read at connect time). The gate
therefore uses the **init-script approach**: `context.addInitScript` replaces `window.RTCPeerConnection` with a thin
subclass that only `addEventListener`s (`iceconnectionstatechange`, `connectionstatechange`, DataChannel
`open/closing/close/error`) and timestamps `pc.close()`. Nothing in `samp-web/src/netcode/` or anywhere else changes.
One harness deviation, stated up front: the app closes the peer connection at the session end, which would hide any
LATER ICE event, so the observer defers the real `pc.close()` until the run's teardown ("swallowClose"). Up to the
session end the app behaves exactly as shipped, so `failed`'s timestamp is what a listener would have seen.

## Run

```
# preflight: docker omp-server up, vite :5173 up, shared bridge :8765 up (Gate 2 client), :8766 FREE, no /tmp/samp-overnight.lock
cd "/Users/roman/Downloads/SA webasm" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/liveness-gate \
  node samp-web/scripts/verify-liveness-browser.cjs
# one gate only:   GATES=ice  or  GATES=freeze
# quick smoke:     GATES=ice ICE_RUNS=1 ICE_OBSERVE_S=45   |   GATES=freeze FREEZE_SECONDS=20
# unit tests:      node --test samp-web/docs/session-liveness-gate-2026-10-30/browser/verify-liveness-browser.test.cjs
```

Wall time ~25-35 min (ICE: 3 x ~2 min; freeze: 20 s + 70 s + 360 s holds, each plus boot and rejoin). Output dir gets
`proof.json` (every verdict + raw events), `server-oracle.log`, `source/` (hashed copies), a few screenshots.
Exit code is non-zero only when a hard invariant FAILs or the run aborts; the ICE decision is data, not an assertion.

Harness discipline: exclusive lock (`wx`) taken first, fresh `ENGINE_PROOF_OUTPUT_DIR`, owned Brave over CDP
(`--headless=new`, own profile, killed + profile removed), fresh browser context and fresh nickname per run, HMR must be off on the
shared vite :5173 (HANDOFF rule; the script reuses it, starts nothing), gate-local bridge on **:8766 only**
(`BRIDGE_ALLOW=127.0.0.1:7777`, own process group, killed by group in teardown, `:8766` verified freed; refuses to start
if :8766 is already busy; never touches :8765 — Gate 2 only connects to it as a client), a SIGINT/exit handler that kills
a SIGSTOPped bridge group, source-hash drift check (client, transport, bridge, mp-connection, fixture files), 55 min
deadline.

Browser flags beyond the owned-Brave pattern: `--disable-features=WebRtcHideLocalIpsWithMdns` and
`--allow-loopback-in-peer-connection` (so host candidates are plain addresses the node bridge can use; failure-detection
timing is unaffected). The ICE gate keeps the app's real STUN list; the selected candidate pair is logged per run.

## Gate 1 — ICE `failed` vs the 14.8 s RakNet backstop

Per run (3 runs; fresh bridge + fresh context each):

| Step (verdict id) | Kind | What it measures / asserts |
|---|---|---|
| `ice-runN-baseline-rtc-spawned` | hard | Settings -> Transport WebRTC + bridge `ws://127.0.0.1:8766`, Connect, SPAWN; PC exists, DataChannel opened, ICE `connected`/`completed`, session `spawned` |
| `ice-runN-selected-pair` | INFO | nominated candidate pair (types/protocol/RTT) — the path being killed |
| (action) | | 4 s steady traffic, then `SIGSTOP` of the bridge process group (UDP/DTLS silent, signaling TCP up) |
| `ice-runN-session-closes` | hard | exactly one session end, within 30 s of the stop (the "no zombie" invariant; backstop measured 14.8 s) |
| `ice-runN-timeline` | INFO | relative to the stop: ICE/conn `disconnected`, ICE/conn `failed`, DataChannel closing/close/error, app `pc.close()`, session `closed` + reason + its kind (`raknet-backstop` / `datachannel` / `signaling`), lead = closed - failed, and the server `[part]` offset/reason |
| `ice-decision` | INFO | `ADOPT_FAILED_LISTENER` only if `failed` beats the session end by **> 3 s in every run** and the backstop closed it; `BACKSTOP_SUFFICIENT`; `MIXED_DO_NOT_ADOPT`; `INCONCLUSIVE` (< 3 usable runs) |

After the session end the page cancels the facade's auto-retry (`mp.disconnect()` 200 ms later) so no retry storm hits the
stopped bridge, and keeps observing the OLD peer connection until `failed` is seen or `ICE_OBSERVE_S` (75 s) elapses.

**Expected numbers (prediction from Chrome's ICE timers, NOT a measurement):** ICE `disconnected` ~5-6 s after the stop,
`failed` ~25-35 s (consent-freshness expiry), session closed ~14.8 s by the RakNet backstop (`connection lost (...)`),
DataChannel close at about the `failed` time (after the backstop). That gives lead ~ -10 to -20 s ->
**`BACKSTOP_SUFFICIENT`, item closed, patch stays unapplied.** Only a consistent `failed` earlier than ~11.8 s after the stop
(or the app's close arriving > 3 s after `failed`) would flip it to `ADOPT_FAILED_LISTENER`.

## Gate 2 — freeze/resume (WS path, shared :8765 bridge as client)

Per hold (20 s, 70 s, 6 min; fresh context, fresh nickname, Connect -> SPAWN -> `/pmcheck pre-freeze-N`):
CDP `Page.setWebLifecycleState` `frozen`, wait N s without touching the page, `active`; the in-page witness (50 ms status
poller, `onSessionEnd`, `freeze`/`resume` events, timer-gap recorder) is read after resume.

| Step (`freeze-Ns-…`) | Kind | Rule |
|---|---|---|
| `frozen-ack` | INFO | CDP acknowledgement time |
| `took-effect` | hard | `freeze` and `resume` document events fired AND the page's largest timer gap >= 0.8 x hold (proves a real freeze) |
| `status-timeline` | hard | starts `online/spawned`, ends `online/spawned`, and when a session ended it passed through a non-online state; timeline recorded relative to the freeze |
| `session-end-count` | INFO | number of session ends + reasons (expected exactly 1 for every hold longer than the 14.8 s RakNet window; 20 s sits close to it, so a 0 there is informative, not a failure) |
| `session-end-consistency` | hard | at most one end; if the server logged a `[part]` during the hold the client MUST have ended exactly once (never `online` against a dead server view) |
| `rejoin-spawned` | hard | after the auto-rejoin the status is `online/spawned` (the harness clicks SPAWN at class selection, as the reconnect gate does) |
| `server-view` | hard | oracle (`docker logs omp-server`): join rows == 1 + ends, last row is a join (no trailing part), and `/pmcheck post-freeze-N` shows the NEW player id with server sync updates > 0 (total of driver+passenger+foot: the derby fixture seats returning players in a car) |
| `page-errors` | hard | zero page errors during this hold |
| `latencies` | INFO | session end after resume, online again, spawned, server `[part]` offset from the freeze + reason |

**Expected:** server `[part]` reason 0 (timeout) ~10 s into every hold (`player_timeout` 10 000 ms); on resume the first
25 ms worker tick closes the session (`connection lost (silent peer)` or `(reliable message unacknowledged...)`) within
~1 s, retryable -> facade backs off 2 s -> rejoin lands at class selection ~3-6 s after resume -> SPAWN -> `spawned`;
exactly 1 end; zero errors. For the 70 s and 6 min holds the bridge's 60 s idle timeout may have closed the WS first, so
the end reason can be the bridge/WS closure instead of RakNet silence (recorded, same recovery). If the worker is
frozen along with the page (expected) nothing else runs; if Chrome does NOT freeze workers, `took-effect`'s timer-gap
check still decides whether the freeze was real.

Run-level verdicts: `preflight-*`, `shared-bridge-untouched`, `page-errors-total`, `source-drift`, `owned-teardown`.

## The unapplied patch (adopt only if `ice-decision` says `ADOPT_FAILED_LISTENER`)

`patch/ice-failed-failrtc.patch` (apply: `cd samp-web && patch -p1 < docs/session-liveness-gate-2026-10-30/patch/ice-failed-failrtc.patch`;
`--dry-run` verified clean): in `openRTC`, after `this.rtcConnection = rtc`, set `peer.onconnectionstatechange` and on
`connectionState === 'failed'` ONLY call `failRTC(generation, new Error('WebRTC peer connection failed'))` — reason prefixed
`WebRTC` so `close-classification.ts` classifies it `webrtc` (retryable, auto-reconnect). `disconnected` is deliberately
ignored (transient). The `if (peer !== undefined)` guard keeps the existing `connectWebRTC` test doubles (which return a
connection without a `peerConnection`) working. The generation guard in `failRTC` makes stale/duplicate events no-ops and
`pc.close()` fires no event, so teardown cannot re-enter. The sketch test was proven against a SCRATCH COPY of samp-web
(patch + test + the existing `samp-client-rtc` and `session-liveness` suites: 21/21 green, no samp-client type errors);
production untouched. On adoption: add the test as `src/worker/samp-client-ice-failed.test.ts`, rerun `npm test` (725) and
`npx tsc --noEmit`, then re-run `GATES=ice` expecting the session end to move to the `failed` time with reason
`WebRTC peer connection failed` (`closeKind: ice-failed-listener`).

## Risks / unknowns (all browser-side, why a run is needed)

- **WebRTC in a real browser against the node-datachannel bridge has no prior browser proof in the repo** (only unit/Node
  tests and the signaling relay). If baseline fails, `ice-runN-baseline-rtc-spawned` FAILs with a screenshot; likely causes:
  ICE candidate reachability (mDNS/loopback flags above), node-datachannel not loadable (script asserts the bridge logs
  `(WebRTC:`), or STUN lookups delaying nothing but logging.
- `Page.setWebLifecycleState` on a connect-over-CDP page in headless Brave is expected to work; if the CDP call throws,
  Gate 2 FAILs at `freeze-Ns-completed` (alternative: `Emulation.setFocusEmulationEnabled` is NOT a freeze; do not substitute).
- Server oracle times have 1 s resolution and use the docker VM clock; offsets are +-1.5 s approximate (part-in-window uses
  a 1.5 s tolerance).
- SIGSTOP leaves the server timing the player out (~10 s) while the client is still `online`: this is part of the scenario;
  the old slot is a zombie only until the server's own timeout, and every run uses a fresh nickname.
- The 6 min hold keeps the page frozen with a live bridge session: the shared :8765 bridge may idle-close it (4408); that
  is recorded in the end reason, not asserted.
- Stale processes: if the script is killed with SIGKILL a SIGSTOPped bridge group can remain on :8766 — find it with
  `lsof -nP -iTCP:8766 -sTCP:LISTEN`, then `kill -CONT -<pgid>; kill -9 -<pgid>` (the next run refuses to start while
  :8766 is busy rather than touching it).

## Verification done (no browser)

`node --check` on the script and its doc-folder copy; `node --test` of the helper tests 23/23 (negatives first: no-ICE
nulls, stale PCs ignored, 3 s lead boundary, mixed runs, inconclusive, freeze that did not freeze, double end, server part
with no client end, stuck final state, missing oracle row, page errors; the observer against a fake window incl.
swallowClose/releaseAll); running the script without `ENGINE_PROOF_OUTPUT_DIR` exits at the first assert before taking
any lock; patch `--dry-run` and the scratch-copy proof above.


## Run 1 (2026-10-30, parent-run; exit 0, 25 PASS / 16 INFO / 7 FAIL, no page errors, owned teardown, :8766 freed)

**Gate 1 (ICE) — DECISIVE: `BACKSTOP_SUFFICIENT`.** Three runs, WebRTC session `spawned` on a host/host UDP pair, then SIGSTOP of the gate bridge: ICE/connection
`disconnected` at ≈7.3 s, connection `failed` at ≈17.3 s, but the RakNet backstop closed the session at ≈11.7 s (reason "reliable message unacknowledged", server `[part]` at
≈13 s, timeout). A `failed` listener would fire ≈5.6 s AFTER the session is already closed → **the prepared patch
(`patch/ice-failed-failrtc.patch`) is NOT applied and not needed.** (Predicted ICE timings in the first draft were right; the backstop is a bit faster than the earlier 14.8 s unit measurement.)

**Gate 2 (freeze/resume) — INVALID as a freeze test.** In all three holds (20 s, 70 s, 360 s) `*-took-effect` FAILED: no document `freeze`/`resume` events and a
0 s page-timer gap — CDP `Page.setWebLifecycleState` did NOT freeze the page in this headless Brave. What the run does show: with the page live, the session survived 20/70/360 s
(no end, `online/spawned` throughout). The freeze behaviour remains evidenced only by the accepted hidden-tab suspension gate (370 s,
session-suspension (historical report `session-suspension-2026-10-29`, removed from the repository)) and the wall-clock-jump unit tests in [session-liveness](../HISTORY.md#session-liveness-2026-10-30); a real
freeze would need a headed browser or another trigger.

Other FAILs are harness defects, not product defects: `preflight-vite` (vite listens only on IPv6 `[::1]:5173`, the probe used IPv4 — fixed after the run: probe host `localhost`);
`*-server-view` (join rows 1 as expected, but the extra "`/pmcheck` sync updates > 0" condition read 0 for the wrong player id; rewrite before reuse).
