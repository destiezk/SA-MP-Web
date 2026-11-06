# Server menu round trip — preparation, 2026-11-04

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

**Update 2026-11-05: compiled and run on the DEVELOPMENT path — see "Result" at the end.** This local-only fixture and browser
scenario target RPC 76/77/78 and the actual server callbacks for client replies
132/140. The text below is the original preparation note and is kept as written.

The existing fixture v6 was copied intact to `fixture/derby-v6-before.pwn` and
`.amx` before preparation:

- PWN SHA-256 `ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65`.
- AMX SHA-256 `39693c4bacaa12677648b3b0afd182b305092a4468822b4c7c2039d04ddbb927`.

`fixture/derby-menu-proposed.pwn` has SHA-256
`02c8a57b2a6c51ea5e7207f930fcbba0e29ca86914db07578b2f7cb2fe4dfca1`;
`fixture/menu.patch` records the whole additive change. It creates a two-column
menu with three rows and row 1 disabled, `/menuproof` and `/menuhide`, plus
server callbacks that log and acknowledge the actual selected row or exit. No
existing fixture commands were replaced. Ordinary menu RPC 76 populates the
client menu pool, 77 shows it and 78 hides the matching menu; the test must not
substitute a synthetic menu event or client-side callback for these paths.

`verify-menu-browser.cjs` uses a fresh muted Brave context and local server. It
checks decoded cells and disabled state, keyboard navigation skipping row 1,
server-selected row 2, a separate Escape/server-exit callback, then a
server-initiated hide without an additional reply. Server logs are independently
checked for the exact number of callback events. It records source hashes,
errors, assertions and screenshots, closes only its own resources, and refuses
to start unless active fixture SHA matches a successfully compiled version.
Every produced screenshot must be personally inspected before acceptance.

`node --check verify-menu-browser.cjs` and `python3 -m py_compile
prepare-compile.py` passed. On this host the Docker socket was absent during
preparation, so the Linux Pawn compiler could not run. No active fixture files
were changed and no server restarted. Once the original container is running:

1. From the workspace root run `python3 samp-web/docs/menu-roundtrip-2026-11-04/prepare-compile.py`.
   The script verifies the complete v6 SHA pair, compiles a separate temporary
   source inside the running container, writes the full log and both proposed
   hashes, and **does not install or restart**. On compiler failure it retains
   the failure log and source; do not continue.
2. Verify the compile log, `fixture/compiled.json`, active v6 hashes and the
   proposed binary hash. Only after successful compilation may the two active
   fixture files be replaced with the prepared copies and the server restarted.
   Preserve before and after SHA plus restart logs. Restore the archived v6 pair
   and restart after the test if no other agreed use requires the menu fixture.
3. With services available and the local browser lane free, run from root:

   ```sh
   ENGINE_PROOF_OUTPUT_DIR="$PWD/samp-web/docs/menu-roundtrip-2026-11-04/attempt-1" \
     caffeinate -dimsu node samp-web/docs/menu-roundtrip-2026-11-04/verify-menu-browser.cjs
   ```

The scenario is prepared, not proven. It assumes the existing menu component
and browser diagnostics are available; a run may expose a fixture, harness or
client defect. It uses no public server, no system audio and no direct UDP from
the browser.

## Result, 2026-11-05 (dev path, local open.mp)

**Compile.** `prepare-compile.py` ran with the container up: exit 0, Pawn compiler
3.10.11, [fixture/compile.log](fixture/compile.log), [fixture/compiled.json](fixture/compiled.json):
source `02c8a57b…dfca1`, AMX `c5996c7c…e32ba`. Compiled outside `derby.*`; the temporary
`menu-proof-temp.*` copies were removed from `omp-server/gamemodes` afterwards.

**Install / restore** (logs in [install-logs/](install-logs/)): v6 before
(PWN `ccd0d426…cf65`, AMX `39693c4b…bb927`) → menu fixture installed and server
restarted (`Legacy Network started on port 7777`) → after the test **v6 restored
byte-for-byte (same two SHA-256) and the server restarted again.** The
archived v6 pair in `fixture/` is untouched.

- attempt-1: all four menu phases passed and the server log
  had exactly one `selected row=2`, one `exited` and `hide … result=1`; the run was
  then marked failed because the harness counted a console `404` as an error. A
  separate probe (headless Brave, no game session) identified it as the automatic
  `GET /favicon.ico` of the dev server. Kept as a failed attempt.
- attempt-2: the harness’s existing favicon filter matched
  the console *text*, which never contains the URL; it now matches the exact
  `http://localhost:5173/favicon.ico` request location and records what it ignored
  in `proof.ignored`. `completed: true`, no errors, no source/fixture drift
  (`drift: []`), muted Brave, `caffeinate -dimsu` (pmset.log).
  Evidence: decoded menu (title *Menu proof*, headers Action/Value, cells
  First/One, Disabled/Two, Third/Three, disabled row 1); keyboard ArrowDown skips the
  disabled row; Enter → server callback `selected row=2` (RPC 132 path); a re-shown
  menu closed with Escape → server `exited` (RPC 140 path); `/menuhide` →
  server-initiated hide with no extra client reply (RPC 78) and `hide result=1`.
  All six screenshots personally inspected: menu legible, highlight moves First →
  Third, chat shows the server acknowledgements. Caveats: the world behind the menu
  is still on the “Loading area…” placeholder in the first frames, and the TIP
  toast overlaps the multiplayer panel in later ones.

**Not proved:** this is the *development* path (`Run Extended SA [local only]`, chat
input in the multiplayer panel). The production build hides that panel
(`OPENSA_DEBUGGER_HIDE`), so this script does not run against `build:prod`; a
release-path round trip needs a separate harness (connect through
`window.__opensaMp`) and the real folder picker. Local server only; no public
server, no direct UDP from the browser (the local relay/bridge carried it).
