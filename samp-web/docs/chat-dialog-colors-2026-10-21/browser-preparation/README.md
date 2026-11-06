# Prepared native chat/dialog colour gate — 2026-10-21

**PREPARED, NOT RUN OR ACCEPTED.** The nine-file chat/dialog candidate is frozen in `/private/tmp/sa-chat-dialog-colors-stage-20261021-202439/opensa-main`; it remains unintegrated during the current stationary drive-by gate. No original runtime, existing verifier, Pawn/AMX, dependency, asset or shared stage was changed by this preparation. No browser/server/client/socket/Docker command was run. Only offline Node tests, syntax/help and read-only source/hash preflight were executed.

Parent checkpoint context: the separate gravity gate has been accepted (23 samples / 9 native checks / 752 protected hashes); stationary drive-by belongs to the exclusive proof owner next. This document does not change that scheduling or claim chat/dialog acceptance. Read the current canonical play readiness (historical report `CLIENT_PLAY_READINESS`, removed from the repository), then the frozen [candidate contract/evidence](../README.md) before continuing.

## Existing native fixture and exact missing seam

Current `omp-server/gamemodes/derby.pwn` already broadcasts six-digit coloured join messages in `OnPlayerConnect`. `/dlg` shows a plain LIST (ID900), `/dlgi` a plain INPUT (ID901). Existing `OnDialogResponse` prints `[dlg] id=... resp=... item=... text=...` without player identity or native length. These commands cannot establish coloured caption/body/buttons, tablist/header responses, password or literal countercases. Exact current source hash and line ranges are in `fixture-inspection.json`.

`native-fixture-proposal.pwn.txt` is an **unapplied, uncompiled proposal**, not an added server feature. The later exclusive fixture owner should add only two bounded command branches and one scoped log:

- `/cproof chat`: exactly two `SendClientMessageToAll(0x336699FF, ...)` calls, followed by `[cproof-chat] player=%d count=2`.
- `/cproof 0` through `/cproof 5`: exact-match commands only; `ShowPlayerDialog` at ID9800+style with the fixed strings in the proposal, followed by `[cproof-show] player=%d style=%d id=%d`.
- Existing `OnDialogResponse`: add `[cproof-response] player=%d id=%d resp=%d item=%d len=%d text=%s` for IDs9800..9805 only, using `strlen(inputtext)`, while retaining existing callback behaviour/printf/return. No new world placement, player state, timers, persistent arrays or cleanup command.

The proposal is generated from the same fixed strings that `dialogSpec()` exports, so a future owner can compare it exactly. All test text is ASCII, contains no line terminator in responses, and is deliberately harmless fixed text. No Unicode/codepage inference or secret password data is involved. The normal INPUT/PASSWORD raw test value is `{00FF00}<b>&~r~ {12345678}`.

## Future phase plan

One owned Playwright browser creates two separate fresh contexts/clients using the existing real Connect/SPAWN UI. Actual facade `onChat`/`onDialog` subscriptions passively retain incoming native RPC93/61 values; they never inject game state or submit responses. Commands use actual keyboard typing; modal actions use real Playwright keyboard/mouse. No `dispatchEvent`, JS element clicks, input value setters or direct `respondDialog` calls.

1. Owner sends `/cproof chat`. Both actual clients must receive exactly the two raw broadcasts. Foreground DOM observations check inherited packed base colour, mixed-case RGB spans, literal `<b>&~r~`, eight-digit `{12345678}` and malformed `{GG0000}` tags, then independent next-line base reset. Capture one screenshot per client.
2. Owner opens styles0..5 twice each, once accepted and once cancelled. Every show requires an actual incoming RPC with exact ID/style/title/body/button fields and one native show marker. Snapshot all actual DOM text nodes/computed colours/visible bounds and typed input value/type; save screenshots before submit. LIST/TABLIST selection uses one real ArrowDown from initial row0 and checks the row1 highlight. Tablist columns reset to their field base; header base remains the existing dim header style.
3. Submit alternates actual mouse buttons and Enter/Escape. Capture trusted input/click/key events, including input availability/visibility/focus at each event; a stale or unavailable action cannot pass silently. Require exactly one native response callback per interaction, exact player/ID/response/index/text/native strlen. Peer receives no owner-only dialog or response.
4. Require exactly12 owner callbacks and zero peer callbacks again after both actual UI Disconnect actions and exactly one native part marker per nickname. Check zero page errors and unchanged full source/hash inventory.

| Style | Selected native item | Exact response text, accept and cancel |
|---|---:|---|
| 0 MSGBOX | -1 | empty |
| 1 INPUT | -1 | raw fixed input including the six-digit brace tag |
| 2 LIST | 1 | `Race` + actual TAB + `Track {12345678}` |
| 3 PASSWORD | -1 | raw fixed input, DOM type=password |
| 4 TABLIST | 1 | `MP5` (first column, not all columns) |
| 5 TABLIST_HEADERS | 1 | `Pistol {12345678}` (header excluded, first column only) |

Valid six-digit RGB tags are absent from LIST responses; malformed/eight-digit literal text remains. Message/input bodies preserve colour through real tabs/newlines; tablist columns/rows reset. The existing password documentation ambiguity is not resolved by a native-server callback: this gate establishes the current raw browser/password wire path without claiming a reference GTA client's unknown colour-editing behaviour.

## Preconditions and commands — later, after root grants the shared slot

1. Root reviews/integrates the nine-file candidate from `../candidate.patch`, preserves its exact candidate file hashes, and runs the recorded affected tests/strict TypeScript/build. It is deliberately not integrated by this preparation.
2. Exclusive fixture owner reviews/applies only the proposal, archives the old Pawn/AMX, compiles without warnings, restarts the native server and records source/AMX/compile evidence. Matching PWN/AMX hashes alone do not prove that the AMX was compiled from that source; retain the compile provenance.
3. Root freezes runtime/fixture/verifier sources and assigns the client/server slot. Existing local Vite/bridge/native services must already be ready. The script does not start, build, restart or edit them.
4. From `samp-web`, run the read-only preflight, then only when authorised run the actual gate:

```sh
node scripts/verify-chat-dialog-colors-browser.cjs --preflight
caffeinate -d -i -s node scripts/verify-chat-dialog-colors-browser.cjs
```

Optional `OPENSA_PROOF_URL` must be loopback HTTP(S); `OPENSA_BROWSER_EXECUTABLE` selects the installed browser; `ENGINE_PROOF_OUTPUT_DIR` chooses a fresh archive location. Default output is `/tmp/chat-dialog-colors-browser-<timestamp>`. Current preflight correctly returns1 before any browser launch because the candidate is unintegrated and `/cproof` is absent (`preflight-expected-block.log`). Never bypass these guards to obtain a green result. If root changes any candidate byte deliberately, review and version the candidate/integration manifest before changing this exact-hash prerequisite.

## Evidence, cleanup and limits

Future `proof.json` retains two client identities, raw RPC receipts, exact DOM colour/text/geometry observations, real event witnesses,12 native callback rows, source hashes before/after, commands, disconnect observations and failures. `server-oracle.log` is read-only native `docker logs --since <startedAt>` output (16 MiB per read cap). Screenshots total14 on success. DOM colours/counters are **not pixels**: `pixelReview` stays pending, and root/proof owner must visually inspect/archive the screenshots before promoting acceptance. Screenshot capture hides only the existing capture overlay, without changing tested chat/dialog content.

Protected sources cover all `opensa-main/packages/*/src`, web source, protocol source, Vite/TypeScript/root/game/web package configuration, the three new verifier files, frozen candidate manifest, fixture Pawn/AMX and packed manifest. Every protected byte must match before/after. The active browser deadline is300 seconds; native waits have bounded attempts/15-second command timeouts and stop on that deadline. Receipts/events are bounded to128 chats/64 dialogs/512 relevant events per client. Success tears down facade/DOM observers, verifies both local sessions closed and both native part markers, clears the deadline and awaits close of the browser it owns. No external browser/process/profile is removed. This is not an OS process-leak or all-server queue/leak proof. On failure, ordinary Escape may close a still-open modal and create a cleanup callback; such a run is failed and never counted as accepted.

Offline preparation: **17 predicate subtests pass** (Node reports19 including the two parent tests). Negative cases reject fake/missing RPCs, wrong computed colours, stripped literal text, injected HTML nodes, hidden/offscreen/zero-size DOM, unmasked password, altered input, wrong row highlight, untrusted/unavailable submit, missing typing/navigation, duplicate/wrong native callbacks, bad strlen, first-column violations and incomplete prelaunch source/fixture prerequisites. These predicate fixtures are test data, not a browser/native success. The separate frozen candidate already has23 real jsdom/lexer cases within78 affected passing engine/UI tests.

`checks.json`, syntax/help/test logs, `script-manifest.json` and `evidence-manifest.json` identify this exact prepared harness. The earlier candidate/source/RED evidence remains untouched.

## Future continuation prompt

Continue browser SA-MP chat/dialog RGB compatibility from `docs/chat-dialog-colors-2026-10-21/browser-preparation/README.md`. First read current canonical readiness and confirm root's live source/server slot is released. The nine-file candidate remains unintegrated unless a newer root checkpoint says otherwise; review its frozen patch/manifest and17 passing offline gate subtests. Root owns runtime integration; the exclusive proof owner owns the minimal `/cproof` fixture/compile/restart proposal. Do not change other verifiers, shared stages, canvas, codecs or assets. After integration, compile provenance and a new source freeze, require preflight0, run the bounded two-client native gate, inspect all14 screenshots and exact12 native callbacks, verify teardown/source hashes, archive failures honestly, and only then update canonical acceptance. Preserve current accepted gravity and drive-by/horn scope; do not infer native pixel/password/Unicode parity beyond observed evidence.
