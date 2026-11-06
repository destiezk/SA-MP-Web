# Latest native/browser acceptance

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

The exact integrated nine-file candidate now passes two real clients,12 native dialog callbacks,138 trusted events,14 inspected screenshots and757 source/archive hashes with clean native/browser teardown. [Accepted scope and limits](browser-acceptance.md). Historical candidate preparation follows.

# SA-MP chat/dialog RGB embedding candidate — 2026-10-21

Status: isolated implementation, ready for root review. Original runtime, canvas, shared stages, Pawn, codecs and assets were not edited. No browser, server, client or socket run was made. Stage: `/private/tmp/sa-chat-dialog-colors-stage-20261021-202439/opensa-main`.

## Confirmed problem and contract

Actual `MultiplayerPanel`/`DialogPanel` render strings literally: `{FF0000}red` appears with the brace tag and a single inherited colour. `DialogInteraction` returns raw selected list text including colour tags and all TABLIST columns. The initial seven-case jsdom regression against unchanged components/state reports **5 failed / 2 passed** (`baseline-red.log`; exact initial test retained in `baseline-dom-test.ts.txt`).

The official [colour embedding reference](https://open.mp/docs/scripting/resources/colorslist) describes RGB brace colours for client messages and dialogs, separately from packed RGBA integers and GTA gametext. Local open.mp `player_pool.hpp:541,614` independently recognises exactly six hex digits in its colour-node filter. This candidate accepts only `{RRGGBB}` (case insensitive); it does not introduce eight-digit/alpha syntax.

The official [dialog styles reference](https://open.mp/docs/scripting/resources/dialogstyles) allows embedding in caption, information and both buttons. Message/input body colour persists across real tabs/newlines; tablist columns and rows reset. LIST response text excludes colour tags; TABLIST and TABLIST_HEADERS respond with the first column only, excluding tags. Selected row numbering excludes the header. INPUT text remains the user's raw input. The PASSWORD response note appears to contain a copied list-item description; no new password stripping rule is inferred from it. Local `Dialogs/dialog.cpp` sends raw strings and dispatches the client's response text, so the server cannot repair incorrect client response formatting.

`source-provenance.json` and `source-excerpts.txt` retain exact local hashes/ranges and primary documentation URLs. This is a conservative documented client contract, not an assertion that the server-side filter implements every native client detail.

## Candidate

Nine files, listed with base/candidate hashes in `candidate-manifest.json`; exact diff in `candidate.patch`, source copies in `candidate-source/`.

- Extract the existing exact six-digit matcher from `textdraw-model.ts` into `color-embedding.ts`. Existing textdraw `~codes`, runs and behaviour stay covered by their unchanged tests. The new brace-only parser intentionally keeps `~r~`, `~n~`, key tokens and malformed/alpha-length tags literal.
- `ColoredText` renders spans containing React text nodes. No HTML parsing or raw HTML insertion. Chat retains its existing packed base-colour policy; each new chat line/dialog field inherits its own base before any valid tag.
- `DialogPanel` applies the component to caption, body/list/header and button labels. Tablist columns parse independently; LIST rows retain colour across their tabs. Existing row/index/highlight/tab spacing and typed INPUT/PASSWORD values remain owned by the existing UI/state.
- `DialogInteraction` strips valid tags from LIST responses and selects the first TABLIST column before stripping. Raw body/header/rows remain intact for display. Both submit buttons share the same response logic. Two previous assertions that expected every TABLIST column in the response were corrected.

## Offline validation

Final affected run: **78 tests / 5 files**, including **23 new cases** (8 real jsdom component/state cases plus 15 lexer cases). Covers literal HTML/ampersands, malformed/short/eight-digit tokens, black RGB, mixed case, adjacent/repeated tags, no recursive stripping, field/line boundaries, real tab/newline persistence, tablist header/column reset, exact cancel/accept response text, raw input/password and a bounded 3,600-character body. Existing textdraw/dialog/connection checks pass. Logs retain exact commands/results in `checks.json`, `focused-tests.log`.

Strict TypeScript and production build pass (`typecheck.log`, `build.log`). Raw lint retains three baseline errors (two pre-existing DialogInteraction class-order errors, one unchanged textdraw cognitive-complexity error); `baseline-lint.log` was produced using actual original source in the stage, then restored. With only those two baseline rule names excluded, scoped lint passes. Two new warnings identify array-index keys on stateless text spans; four DialogPanel warnings already existed. Nx's graph is absent in the isolated copy, so its boundary rule reports skipped. No baseline error was hidden by editing original files.

The stage has its own source and dependency links resolving `@opensa` packages to that stage; the sibling protocol source and existing UI logo/font assets are read-only symlinks. No dependencies were installed. `source-comparison.json` verifies the only staged application-source differences are the nine declared files and original base hashes still match.

## Next gate and limits

Root can review/apply the nine-file patch after the current runtime freeze. Then use a real native server to send a coloured client message and style 0/1/2/4/5 dialogs: verify actual visible spans, literal HTML/GTA/invalid tags, native callbacks for accept/cancel with colour-free LIST text and first-column TABLIST text, and raw input/password including braces. A second client should receive the same server broadcast without colour leaking between messages. No new fixture or native callback acceptance is claimed here.

This slice does not change dialog sizing/column layout, chat history, chat nickname/body splitting, packed colour alpha policy, gametext/textdraw features, or text encoding. Native pixel parity and current-server callback acceptance remain pending a bounded live gate.
