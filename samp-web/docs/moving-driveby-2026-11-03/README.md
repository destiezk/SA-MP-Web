# Moving passenger drive-by: renewed diagnostic, 2026-11-03

This is **not** a moving-drive-by acceptance. The 2026-10-23 attempt 6 (historical report `moving-driveby-2026-10-21`, removed from the repository) had no W-phase samples and stopped before any shot. A copy of the previously reviewed three-client verifier was made in `source/`; the historical artifacts remain intact. The fixture's current source and installed AMX were compiled to a temporary AMX without restart and matched byte-for-byte (see [compile.log](compile.log)).

- Attempt 7: all three clients spawned, but the old chat placeholder no longer existed, so no setup command was issued. All three saved failure frames were inspected. Source drift 0; the owned browser was asked to exit early during repeated obsolete-cleanup locator timeouts, exited 0, and the profile was removed. No movement or shot is claimed.
- Attempt 8: corrected chat selector allowed candidate 0 positioning, but the next command to the driver could not interact with its background page. Three failure frames were inspected; there is a real car and positioned actors, but no W pulse or shot. Source drift 0, browser exited and profile was removed. The command helper was then changed to foreground the requested client, blur old focus, use the real T key, and wait for chat focus.
- Attempt 9: candidate 3 reached the coast-window position. A trusted W down/up was held 168.9 ms; the first poll measured 0.417 m/s, and the three actual W-phase rAF frames had a maximum 48.3 ms gap. Crucially, `start.epoch` preceded keydown by **2417.3 ms**: a large synchronous diagnostic `read(driver)` ran between them, so the existing `start + 500 ms` deadline had already expired before the keydown. This proves a verifier timing defect; it does not prove an acceleration defect. All three failure frames were inspected, no shot occurred, drift 0 and owned teardown completed. The W pulse deadline is now based on the observed trusted keydown, while the 500 ms bound and all gameplay assertions are unchanged.
- Attempt 10: candidate 3 again reached coast-window placement; a subsequent browser read failed because the target page/context/browser had closed, before W or a shot. No screenshot could be captured after closure; page-error list empty, deadline did not expire, drift 0, and final teardown records browser exit 0 and profile removed. Its 130.2 s duration does not establish an external 120 s limit: attempt 9 ran 155.7 s under the same runner. The existing teardown exit status was recorded only after Browser.close and cannot identify what closed first. No relevant macOS diagnostic report was found; sampled memory after the run cannot establish memory state at failure. Subsequent verifier revision records browser process exit, CDP disconnect, individual page close/crash, browser stderr and failing read's client role without changing timing or gameplay criteria.

All failures, exact source snapshots and hash maps are retained under each attempt. The verifier's 39 pure predicate tests and syntax checks pass after each edit. Further evidence is needed: a real drive-by shot while an actual driver is moving, and victim/server/observer synchronization. Neither an engine fault nor successful moving drive-by is inferred from these failed setup/diagnostic attempts.
- Attempt 11, 2026-11-04: ended during three-client boot before W or shooting, with page-close events for all three clients nearly simultaneous, CDP disconnected and owned browser exit 0. No screenshot could be captured after pages closed; drift 0, profile removed. Browser stderr records Crashpad xattr EPERM and CVDisplayLink failures. Because the prior verifier did not timestamp catch versus its own Browser.close, this evidence cannot establish whether those close events caused or followed the original failure. The next revision records those timestamps and per-client boot outcomes. No engine or OS root cause is claimed.
- Attempt 12, 2026-11-04: trusted W held 206.6 ms, reaching 1.04 m/s; the first in-coast geometry poll was `no-ped` and the unchanged remaining-phase safety guard stopped the test before a shot. Six saved failure/geometry frames were inspected; source drift 0 and owned teardown exit 0/profile removed. `caffeinate -dimsu` wrapped the run. The periodic pmset file capture failed because zsh noclobber prevented appending to a nonexistent file. The coordinator independently observed in the tool transcript at 07:48:25 Europe/Warsaw that caffeinate PID 87689 held PreventSystemSleep, PreventUserIdleSystemSleep and PreventUserIdleDisplaySleep assertions on behalf of node PID 87684; this is a transcript observation, not a saved pmset artifact. After teardown a separate `pmset-during.log` was written too late and does not prove assertions during the gate.

For attempt 12, start→keydown was 147 ms, W-up at +354 ms, first geometry sample at +776 ms and catch at +1058 ms against the verifier's 1000 ms latest-poll guard (1800 ms phase less 800 ms reserved). The poll was not exposed. Two synchronous full-proof saves occurred inside `geometry`; the final proof is 73.7 MB, and three later read-only JSON serialization timings were 193/148/138 ms. These measurements make verifier overhead significant but do not individually time the saves during the run. A subsequent verifier revision defers critical-path W/geometry persistence until the catch or later phase and records host read/validation timestamps; physical bounds, visibility and hit assertions are unchanged. An actual moving shot remains unproven.
- Attempt 13, 2026-11-04: the first post-keydown poll reached 2.00 m/s at +355.9 ms (the requested first wait was 120 ms), and trusted W was released at +366.9 ms. Subsequent sampled actual driver frames peaked at 2.855 m/s, exceeding the verifier's unchanged 2.5 m/s cap, so it stopped before a shot. All three failure frames were inspected; drift 0, page errors 0, owned teardown exit 0/profile removed. pmset.log captured caffeinate PID 91160 holding all three requested sleep assertions on behalf of node PID 91157. The prior serialization fix permitted progress to the coast check, but this is not a drive-by pass and is not by itself evidence of an engine defect.
- Attempt 14, 2026-11-04: W held 202.7 ms and the polling loop reached 0.764 m/s; the host's 120 ms minimum wait lasted 121 ms and each driver poll took 2–10 ms. The verifier stopped at its absolute 5 ms wall/performance clock guard: keydown and keyup offsets were 7.8/8.1 ms. Both saved snapshot pairs independently show wall minus performance epoch 8.1–8.2 ms (driver), 7.8–8.1 ms (passenger), 8.1–8.2 ms (victim); five driver frames were 7.7–8.2 ms. No shot was made. Three failure frames were inspected; no source drift or page errors; owned teardown exit 0/profile removed. pmset.log captures all three caffeinate assertions. The measurements do not identify the source of the shared offset and do not justify changing the 5 ms bound.

The next verifier revision derives a single reference offset before each shot phase from five raw wall/performance samples on each independent browser context. It rejects any per-context spread or inter-context median spread above 2.5 ms, stores every raw sample, and retains the 5 ms per-event guard against deviation from that common reference. Shot age remains compared in raw wall time. Negative tests reject missing, nonfinite, unstable and disagreeing contexts as well as later 5 ms deviations. This is a verifier clock calibration, not a gameplay or native claim; browser acceptance remains pending.
- Attempt 15, 2026-11-04: the three-context clock calibration passed (reference approximately −0.4 ms), trusted W was held 160.9 ms, and the sixth moving-coast exposure poll became exposed. A real passenger MP5 bulletSync was published for player 2; the fresh driver packet 200 immediately before it reports about 1.25 m/s, and the local server logged `[vcshot] player=1 weapon=29 type=1 hit=2`. The verifier passed its same-stack capture, moving-coast and live-exposure assertions and the held aim/fire intent. In this native-veto phase the victim stayed at health 100/armour 20 with no received bullet in the saved after-sample. It then failed the 1.8-second end-of-phase guard **before** evaluating native veto callbacks and before the non-veto damage phase, so the gate is not a pass. The shot happened +783.8 ms after start; the current script read a full passenger snapshot after the 450 ms hold before measuring the end, while the resulting proof is 138 MB. The end instant was not retained in this failed version, so the precise cost remains unmeasured. Three failure frames were inspected; drift 0, no page errors, owned teardown exit 0/profile removed. pmset.log captures all three sleep assertions. The next verifier revision reads only the held intent and records end and host timestamps before the heavy sample; all movement, timing, hit and authority guards remain unchanged.
- Attempt 16, 2026-11-04: actual moving MP5 shot occurred at +1013.2 ms from phase start, with a fresh driver packet 200 7.1 ms earlier at approximately 0.919 m/s; the sampled shot was an ordinary spread miss (`hitType=0`, server `[vcshot] type=0 hit=0`). The local same-stack muzzle/geometry, moving coast, live-exposure, held input and 1.8 s end guards passed (end +1507.5 ms). The gate then correctly refused the native 200 bracket: the fixture logs every tenth traced update and turns tracing off after 250 updates; its last driver `received-sync` is update 241 at 08:35:13 UTC, while `[vcshot]` appears at 08:35:20 and the later end getter reports update 250. The trace had exhausted its 250-update budget before the shot. This does not prove missing actual sync, a victim hit, or native-veto acceptance; the second ped phase was not reached. All three failure frames were inspected, 0 drift/errors, owned teardown exit 0/profile removed. pmset.log records caffeinate sleep assertions. A next verifier revision can start the bounded native trace after the heavy baseline sample, with unchanged native bracket requirements.
- Attempt 17, 2026-11-04: the **native-veto phase passed its existing gate**: actual moving shot at an exposed target, native driver 200 observations bracketing the server callback, no accepted victim damage and no relay. In the next non-veto phase a real MP5 packet 206 aimed at player 2 while a fresh driver packet 200 (28.4 ms old, approximately 1.09 m/s) was present; native server logged the shot plus GiveDamage and TakeDamage (`weapon=29`, amount 8.2, bodypart 9). Victim's own accepted event and before/after vitals show armour 3→0 and health 100→94.75; an actual `incomingBullet` for shooter 1 / HitID 2 with matching origin and hit point is in the after sample. Native driver 200 logs also bracket this second callback. The full gate nevertheless failed on the assertion that no `incomingBullet` was found. Both before and after victim peer arrays are already at their 12,000-row cap, so `after.peer.slice(before.peer.length)` returns empty even though the event is present at the end of `after.peer`: this is a verifier ring-buffer cursor defect, not evidence of a missing relay. `assertMp5Damage` and remaining final assertions were not executed, therefore do not mark the entire gate PASS. Six screenshots were personally inspected; no source drift or page errors, owned browser exited 0 and profile removed. pmset.log captures all three caffeinate assertions.

Handoff: preserve attempt 17 unchanged. The next verifier correction should give peer observations an ever-increasing sequence or equivalent unambiguous cursor, retain a before-shot boundary and detect buffer truncation explicitly, with negative tests for wraparound and events before the boundary. Re-run the complete gate only after the requested stop is lifted; no source correction or new run was made after attempt 17.

## Peer cursor correction (2026-11-04; browser gate pending)

The passive per-page observer now assigns an increasing `seq` to every captured peer event and snapshots the tail cursor together with its ring. `peerDelta` validates both snapshots, requires contiguous sequences and a consistent tail, and rejects a backwards cursor or eviction of any event after the baseline. Thus a full 12,000-entry ring can wrap without losing a still-retained post-baseline relay, while an incomplete interval cannot falsely establish either presence or absence. This changes only the prepared verifier; the movement, network, exposure and timing requirements are unchanged.

`node --test source/moving-driveby-predicates.test.cjs`: **45/45** passed, including full-ring wrap, pre-boundary matching event, post-boundary eviction, duplicate/gapped/malformed/backwards cursors and empty/no-change cases. `node --check` of the browser verifier passed. Prepared source SHA-256: predicate `2d60de9301e75022e277cbb62a1f880e816d5a829e0d303cc2abf3d397129312`, tests `9444482ec972fdbc4380e597bc4487812a8cbf707ccb7c19d4bec6faecbdd9c3`, verifier `c1d92656abeeb70f623b1551ef3b05a048a9334557c3d341499581cb7888c618`. The reviewed browser rerun remains necessary; attempt 17 remains a partial result, not a full PASS.

- Attempt 18, 2026-11-04: sandboxed Brave exited SIGABRT before exposing CDP. There were no client actions or screenshots; the launch-phase cleanup removed its profile. This is a launch failure, not a gameplay result.
- Attempt 19, 2026-11-04: system-context Brave launched three clients with `caffeinate -dimsu` and pmset capture. The unchanged search rejected all four placements: authored capsule intersection, an exposure interval too narrow to poll and fire, stationary car drift during target placement, and another too-narrow exposure interval. No W pulse or shot occurred; this does not test the corrected relay assertion. All three failure screenshots were personally inspected: both occupants are in the buggy and the target stands nearby on the roadway. No page errors, source hashes before/after identical, owned browser exit 0 and profile removed. This attempt is not a PASS.
- Attempt 20, 2026-11-04: a separate unchanged retry exhausted the four searched placements before W or shooting: capsule intersection, too-narrow exposure window, stationary-car drift, then the non-vacuous aim guard observed aim already true before the next aim act. No page errors, no source drift; owned Brave exited 0 and its profile was removed, and pmset recorded caffeinate assertions. All three failure frames were personally inspected: driver and armed passenger in the buggy, victim on the road. The corrected relay assertion was not reached; this is not a PASS.

Attempt 20's `aiming=true` after the fixed 80 ms wait did not establish why the state remained true. The verifier now waits at most 2.5 s for the actual `weapon.aiming === false` after RMB release, before pressing again; it still requires the new true state and the same authored ready pose. A release timeout fails before the new press, and a missing ready state fails afterwards: no movement, firing, exposure or shot-phase timing condition changed. The 48/48 offline predicate tests include release-timeout and missing-ready controls; browser acceptance remains pending. Revised source SHA-256: predicate `7507ec916db58b5bcfccffb8ed2f5c54c8aa972763e052a5b5bb9327c977d24a`, tests `99c32e3056448edd0454aae5ba126571cb3948e85f44ac64b3d9993dc283e7b7`, verifier `7f06e5948b18418dcb843d7975dde0aef625c9bcaa058c479594604277ff1d15`.
- Attempt 21, 2026-11-04: under `caffeinate -dimsu` with pmset capture, candidate 3 reached the movement and shooting phase after the first three failed their existing placement guards. A real passenger MP5 packet 206 and native `[vcshot]` both reported `hitType=0`: an ordinary spread miss, not a ped hit. The verifier exhausted its existing finite candidate allowance and stopped; neither the native-veto ped acceptance nor the second damage phase completed. It therefore does not establish a full PASS or exercise the positive incoming-relay assertion. All six saved screenshots (three after the miss and three failure frames) were personally inspected: the buggy and armed passenger are visible, and the target stands on the road. Zero page errors, unchanged source hashes, owned browser exit 0 and profile removed.
- Attempt 22, 2026-11-04: the native-veto phase completed with an actual moving MP5 `hitType=1` and its existing damage/veto/relay guards, including the corrected negative peer-delta path. In the non-veto phase the four bounded placements failed before a shot (two narrow exposure windows, stationary drift, and obstacle/nonconvergent movement). The positive incoming-relay and damage assertions were not reached, so the overall gate is **not PASS**. All six frames were personally inspected: buggy, armed passenger and target on the road. Page errors and source drift were zero, owned Brave exited 0 and profile removed; pmset recorded caffeinate assertions.

### Combat-history rollover guard (2026-11-04)

A separate diagnostic, `combat.received`, is also a bounded 256-entry ring
(`canvas-host.tsx` shifts at 257). The previous length-based suffix could be
empty across a wrap and falsely report no accepted damage in the native-veto
phase. The verifier now fails closed if either history is at capacity, shrinks,
or changes its baseline prefix, and derives the suffix only for an unambiguous
append. This does not modify network, physics, exposure, timing, or damage
criteria; it can reject a valid but ambiguous run. Attempt 17's saved histories
were 0→1, so the earlier interpretation is unchanged. The shot diagnostic is
also capped at 256, but its existing wait requires its length to increase; at
capacity it times out rather than accepting an absent shot.

`node --test source/moving-driveby-predicates.test.cjs`: 53/53 passed,
including saturated rollover with an accepted new event, reaching capacity,
shrinking or altered baseline, stale pre-boundary hit, and unambiguous empty
interval. `node --check` passed. No browser run is claimed. A refreshed exact
source/fixture manifest requires root review immediately before the next run;
other concurrently authorised source work may invalidate a prepared draft.

- Attempt 23, 2026-11-04: reviewed-16 preflight
  passed with the 873-file source set. Three clients spawned, but the first
  setup command `/weather 0` timed out at `locator.press` after 2 s; the command
  remained in the driver's chat field. No W, positioning, or shot occurred.
  All three failure screenshots were personally inspected: the players are in
  their starting buggies and the driver's pending command is visible. There were
  no page errors or source drift; Brave exited 0, its profile and the owned
  lock were removed. The periodic pmset log records the
  caffeinate sleep assertions during the run. This is not a gameplay result or
  gate PASS; the timeout's cause is not established.

## Handoff attempts 23–24 (2026-11-04)

The `combat.received` diagnostic is a separate 256-entry ring without a cursor.
`combatDelta` now fails closed if either snapshot is at capacity, the history
shrinks, or the saved baseline prefix changes; it cannot silently prove absence
after wrap. This guard does not relax any physics, network, exposure or timing
condition. Predicate tests passed **53/53**, including negative ring cases;
`node --check` passed. Reviewed snapshot 16 preflight matched **873** files,
fixture v6 and the successful compile log.

Attempt 23 connected three clients but timed out
pressing Enter on the first `/weather 0` setup command. No movement phase or
shot occurred. Three failure images were personally inspected: the clients are
in the starting buggies and the command remains in the driver's chat field.
No page errors or source drift; owned browser exited 0 and its profile was
removed.

Attempt 24 recorded `moving-native-veto-1` as
completed, including a real shot; the second phase failed while walking the
victim to the window with `Actual obstacle/nonconvergent window walk refuses
the placement`, before a non-veto shot. **The full gate is not PASS** and the
positive relay/damage and final assertions were not completed. Six saved images
were personally inspected: the three native-veto frames show the buggy,
passenger and victim; the three later failure frames show isolated players and
`connecting` status. The relay output during the run repeatedly reported UDP
`ECONNREFUSED`; after the run the Docker daemon socket was absent again. This
is a material environment interruption; its cause and exact causal relation to
the failed positioning are not established. Treat this attempt as
**environment-compromised**, not proof of an engine defect or complete gate.
Proof records no page errors, no source SHA drift, owned Brave exit 0 and
profile removed; the owned lock was removed by its owner. All attempts remain.

## Continuation, 2026-11-05

Docker Desktop's socket was absent at first; after starting Desktop the existing
`omp-server` container was found exited 137. That exit code does not establish
why it stopped. The container started normally, loaded the fixture and reported
Legacy Network on UDP 7777. The active v6 PWN/AMX matched the handoff SHA-256
pair, and preflight recomputed all 873 reviewed hashes successfully. The
focused predicates passed 53/53.

Attempt 25 connected three clients but stopped before
movement on a 2 s Playwright `fill` timeout for `/weather 0`. The failure
screenshots were personally inspected: players are in the starting cars, and
the driver has chat open. Cleanup subsequently issued commands, so the text
visible in that screenshot does not establish when it was entered. The cause
of the timeout is unknown. There were no page errors or source drift; the owned
browser exited 0 and its profile was removed. The static root readiness probe
returned 404, but the actual static server and all clients loaded; the next
attempt probes the manifest instead.

The prepared verifier's setup-only chat fill and Enter timeouts were increased
from 2 to 10 seconds. No movement, timing, exposure, network or damage assertion
was changed. Reviewed manifest 17 (`approval-reviewed-17.json`, superseded; the file is no longer kept here) pins the revised
verifier and all 873 files; exact preflight and syntax check passed.

Attempt 26 completed the native-veto phase with a
moving shot, but the non-veto phase exhausted four placement candidates before
shooting, ending with obstacle/nonconvergent movement. It is **not a full
PASS**: positive relay/damage and final assertions were not reached. All six
screenshots were personally inspected: the buggy, armed passenger and victim
are visible in the roadway for both the completed phase and failure state.
No page errors, source drift or relay UDP errors were recorded; the owned Brave
exited 0 and its profile was removed. Both attempts used `caffeinate -dimsu`,
saved pmset and service logs, and cleaned up their owned services and lock.
This result does not identify a client defect or establish full drive-by
acceptance.

## Revision 18–20 and full gate, 2026-11-05 (attempts 27–29)

**Root causes of the repeated non-veto placement failures** (from the saved
attempt 22/24/26 data, not assumed):

1. *Narrow exposure window* (candidates 0/1, phase 2): the strict-exposure walk
   stops at the first exposed WASD step, which only grazes a zone; recorded
   interval widths were .23–.24 m against the unchanged .24 m minimum.
2. *“Stationary car must not drift”* (candidate 2, 10/10 attempts): `/vproad`
   teleports the car and it keeps settling for ≈2 s (0.59 m transient, then stable
   at 2443.056/−1659.948/13.056); the baseline was read mid-settle.
3. *“Obstacle/nonconvergent movement”* (candidate 3, attempts 22 and 26): the
   100 ms WASD pulse was held **2386 ms** (attempt 26; 489 ms in attempt 22) by a
   host/Playwright stall, so the victim moved 1.55 m in one step. This is a host
   timing event, not an obstacle. Cause of the stall itself is not established.

**Verifier revision 18 (search quality only).** `minWindowWidth` (.24), the 5 ms
clock guard, speed/travel/timing bounds, visibility, hit, relay, authority and
final assertions are unchanged. New pure predicates with 61/61 offline tests
(negative cases included): `coastWindowInterval` (measure width, never throws or
fabricates), `needsExposureRefinement` (keep walking toward the planner’s own zone
proposal while width < .26 m, ≤ 6 times; if no step remains the exposed pose is
accepted exactly as before), `assertWalkStep` (original obstacle refusal for
normal pulses; a hold > pulse+300 ms is accepted ≤ 2 times only if the
displacement is explained by hold × 2.2 m/s + .3 m, then re-planned),
`carSettled` (two consecutive reads, speed < .15 m/s — the existing stationary
bound — and drift < .02 m).

- Attempt 27: **my own defect.** Settle speed bound .05
  m/s rejected a rock-still car whose vz is a constant −0.0612; all 4 candidates
  rejected before any movement. Three frames inspected. Fixed to .15 (test with
  the recorded values added).
- Attempt 28: native-veto phase **completed**; phase 2
  accepted candidate 3 (refine ×1, one 580 ms hold stall tolerated), then the
  coast poll missed the exposure window: first poll at 0.987 m of travel while the
  plan (opening .80, victim settled ≈0.06 m short) was already closing. Not a pass.
  Nine frames inspected. Evidence: first coast polls land at ≈.87–.99 m
  (attempt 3: .866). Window opening target changed .80 → **.86** m, inside the
  unchanged accepted band .55–.90 enforced by `assertWindowPlacement`; per-poll
  travel/time/reason are now recorded.
- Attempt 29, manifest
  `approval-reviewed-20.json` (superseded, no longer kept here; 873 files, only the
  prepared verifier + predicates changed vs 17): **`completed: true`, both phases,
  no failure, page errors 0, source hashes before/after identical, owned Brave
  exit 0, profile removed, `caffeinate -dimsu` with pmset.log.**
  - `moving-native-veto`: trusted W held 254.3 ms; travel 1.009 m over 10 frames,
    min speed 1.17 m/s; real MP5 packet 206 with fresh driver packet 200;
    server `[vcshot] weapon=29 type=1 hit=2`; native bracket present; no accepted
    damage, no relay, victim health 100 / armour 20 unchanged.
  - `moving-accepted-ped`: W 230.2 ms; travel 0.930 m, min speed 1.29 m/s;
    `[vcshot] … hit=2`; GiveDamage + TakeDamage; victim armour 3→0, health
    100→94.75 (8.25 damage); relayed incomingBullet found via the corrected cursor.
  - All six frames personally inspected: buggy with driver and armed passenger
    on the road, victim beside it; armour/health bars match the telemetry.
  - Placement history in this run: candidate 0 rejected by authored capsule
    intersection (as in every attempt), candidate 1 accepted in both phases after
    2–5 refinements; one 425 ms hold stall was tolerated and re-planned.

**Scope of the PASS (not more):** one short straight real-W coast, three clients,
fixed-side seated MP5 passenger, two bounded shots at attempt 1 of each phase, on
the local open.mp fixture v6 (PWN `ccd0d426…`, AMX `39693c4b…`, unchanged). Not
sustained driving, steering, free-aim, other weapons/vehicles, a second PASS
(single run; the earlier runs failed in setup, so stability is unmeasured), or a
public server. Attempts 17, 24 and 26 remain partial results.

## Regression after the 2026-11-05 client changes, attempts 32-37 and manifest approval-reviewed-22 (2026-11-05)

Goal: the passenger moving-coast gate must still pass on the current client (after the trains/planes/weapon-effects work and the driver drive-by / free-aim implementation) with the free-aim flag OFF (page URL without `?drivebyfreeaim=1`: fixed-side barrel, camMode 53).

**New manifest `approval-reviewed-22.json` (superseded by [approval-reviewed-23.json](approval-reviewed-23.json), 2026-11-06: same 919-file list, hashes recomputed after comment-only edits of 29 source files) (root-approved, prepared by the agent that ran this regression).** `approval-reviewed-21.json` was stale, so the file list and every SHA-256 were **recomputed from scratch** (919 files; helper `mkmanifest.cjs`: the same tree walk as the verifier, diffed against 21) after the deliberate edits of that work. Changed file groups vs 21 (41 files): `apps/web/src/ui/canvas-host.tsx`; `core/` camera-controller(+test), follow-clearance; `adapters/gta-sa-world.adapter.ts`; `plugins/mp/` local-player-sync, local-weapon-task-sync, remote-bullet-fx, remote-train-chain, remote-vehicle, remote-vehicle-chain (+tests); `vehicle/` aircraft damage fx/rules, aircraft-gear-wave3 test, aircraft-visual, local-aircraft-visual, enter-vehicle system, train-camera, train-chain-links (+tests); `weapons/` driveby-aim (new), driveby-driver test (new), gunfire-fx/plan/textures, muzzle-flash-fx, shell-casing-fx, passenger-combat (+tests). Prepared verifier/predicates unchanged vs 20/21 and the fixture v6 pair unchanged. No condition was relaxed. After attempt 35, one **diagnostic-only** line was added to the prepared verifier (`wTrace.postShot.driverFrameEpochs`, records driver frame epochs after the shot; no assertion depends on it) and the verifier hash in manifest 22 was recomputed (attempts 32-35 ran with the previous verifier hash, see their `source-at-start`). `--preflight` ready:true, 919 files.

| attempt | result | cause (from the saved proof) |
|---|---|---|
| 32 | FAIL | native-veto phase: exposure window never opened (all 6 coast polls `no-ped`), phase budget guard "must retain room for the in-motion shot"; the last poll took 242 ms (load) |
| 33 | FAIL | the shot was fired in the window, but fire->observed = 670 ms; end of phase at 1899 ms > 1800 ms `maxPhaseMs` ("Bounded coast window only") |
| 34 | FAIL | same, fire->observed 580 ms |
| 35 | FAIL | same, fire->observed 564 ms |
| 36 | FAIL | same, fire->observed 621 ms; driver frames in the shot interval show NO hitch (35/70 ms cadence), so not a GPU stall |
| [37](attempt-37/proof-summary.json) | **PASS** (`completed:true`, exit 0) | see below |

Attempts 32-36 failed on timing guards, no client defect is established. During 32-36 the host was heavily loaded by unrelated work (load average up to ~32 on 10 cores: an Xcode `clang` and a Python translator of another project, Vivaldi); attempt 37 started at load ~6 (the saved [load.txt](attempt-37/load.txt), it rose to ~23 at the end, partly the gate itself). Earlier passes had fire->observed 73-574 ms. A systematic first-shot latency regression from the 2026-11-05 gunfire fx change is a hypothesis that was **not** confirmed or refuted (the driver frame timeline of attempt 36 contradicts a shared GPU stall; passenger-page frames were not recorded).

**Attempt 37** (manifest 22, flag off, `caffeinate -dimsu`, `--mute-audio`, pmset): both phases, no failure, page errors 0, source hashes before == after, owned Brave exit 0, profile removed. `moving-native-veto`: W 243.7 ms, travel 0.861 m (9 frames), min speed 1.55 m/s, shot origin (2441.35,-1656.05,13.69), direction (-0.9959,-0.0322,0.0850), server `[vcshot] player=2 weapon=29 type=1`, `[dmg] give` only (no take, no accepted damage), victim armour 20 unchanged. `moving-accepted-ped`: W 225.4 ms, travel 0.777 m, min speed 1.26 m/s, `[dmg] give` + `take` amount 8.2 weapon 29 bodypart 9. Aim sync camMode values in the proof: 53 and 4 only (no 55) = free aim off, fixed-side barrel. fire->obs 350/236 ms, start->end 1600/1485 ms (limit 1800). Frames: all 6 of attempt 37 and all 12 failure frames of attempts 33-36 (and 3 of 32) were opened: buggy with the armed passenger on the road, victim beside it; armour bar partly filled in the veto phase, armour empty and health slightly short in the ped phase (matches telemetry). Scope unchanged: one short coast, seated MP5, local fixture v6. This is the first pass after those client changes, one pass out of six runs: stability is **not** established.

## Attempts 38 and 39 (2026-11-06, manifest approval-reviewed-23.json, fixture v6)

Run after the docs consolidation and the folder-selection fallback (comment-only and shell changes; preflight ready, 922 files), one after the other,
no code changed between them; `--mute-audio` is still absent from this verifier (VERIFICATION section 7), so audio may have been audible.

- **Attempt 38: FAIL.** The native-veto phase completed (an actual MP5 shot, three clients online, frames inspected: world and vehicle rendered). The
  moving phase then stopped: `Placement search exhausted ... (candidates tried: 4/4; last failure: Actual obstacle/nonconvergent movement refuses the geometry search)`.
  Source hashes before == after. Host load average was about 33 (five-minute) when the run ended; foreign ChatGPT/Codex and WindowServer processes were the top CPU users.
- **Attempt 39: FAIL.** `No long run or relocation in a short bounded coast gate` (`assertCoast`), no shot in the moving phase, source drift 0, teardown clean. Load average 9 at start, 27 at the end.
- Both are timing/geometry guards of the same kind as attempts 19-21 and 32-36; no assertion was relaxed. They do **not** show a client regression and do **not**
  show its absence: the only PASS since the wave-3 client changes remains attempt 37 (load about 6). Large sample arrays were removed from `attempt-38`/`attempt-39`
  (`proof-summary.json` keeps the counts); screenshots, oracle logs and hashes are kept.

Note (2026-11-06): the 127 MB `attempt-37/proof.json` was replaced by `attempt-37/proof-summary.json` (same fields, large sample arrays omitted, counts kept): `completed:true`, phases `moving-native-veto-1` and `moving-accepted-ped-1` both completed, no failure, 919 source files hashed before and after. Screenshots and logs are kept.
