# Verification: principles, gate, harnesses

How we prove that behavior works. State: [STATUS.md](STATUS.md); limitations: [LIMITATIONS.md](LIMITATIONS.md);
starting services: [RUNNING.md](RUNNING.md). Reference examples of a complete verification: the recheck record in section 8
and [moving-driveby-2026-11-03](moving-driveby-2026-11-03/README.md).

## 1. Principles

1. **Order of work:** evidence → implementation → targeted tests → a **sequential** browser gate → inspection of **every**
   screenshot → documents. Tests are written before the implementation; negative checks come first.
2. **PASS only on a full verification.** `completed:true` without inspecting the frames is not acceptance. A partial result
   is called partial; PASS is not claimed if even one statement is unverified. A check may not be weakened so that
   a run passes: an incorrect verifier is fixed surgically, with the reason taken from saved data, and then the run is repeated in full.
3. **Failed attempts are kept** (`attempt-N/`, `run-N/`) next to the successful one; the README states the reason from `proof.json`,
   not a guess. No attempt is rewritten or deleted.
4. **Native claims** require a virtual address (VA) and the SHA-256 of the bytes of `GTA San Andreas/gta_sa.exe` (disassembly only,
   the executable is not run) or an explicit **[JUDGEMENT]** label. Values are not invented, and there are no silent defaults.
   A test where the same codec writes and reads is not wire evidence; references to `gta-reversed` are names only.
5. **Real input and an independent oracle.** Gameplay is accepted with real keys and buttons, native server callbacks/getters,
   real geometry/collision and inspected screenshots. Synthetic events, debug setters, unit tests and decoded
   RPCs do not prove gameplay.
6. **Scope of the claim.** Each PASS records its boundary (one short straight coast, fixture v6, Brave, three clients, etc.);
   transfer to other conditions is not implied.
7. **No code intervention during a gate.** Any source edit under observation produces `drift` and fails the run.

## 2. Gate infrastructure

### 2.1 Browser and clients

- **Playwright over Brave via CDP**: the verifier launches *its own* Brave (`/Applications/Brave Browser.app/Contents/MacOS/Brave Browser`,
  or `OPENSA_BROWSER_EXECUTABLE`) with `--remote-debugging-port`, connects through `chromium.connectOverCDP`, knows its pid and
  stops only it (`Browser.close` → SIGTERM → SIGKILL), and removes the temporary profile **only its own**. The result of the shutdown
  is written to `proof.json`.
- Full scenarios run with **three clients** (driver, passenger, external victim/observer) in three fresh contexts of **one**
  browser; real input goes to one foreground page, so "steering + passenger shooting at the same time" cannot be
  verified by a single harness.
- **`--mute-audio` is mandatory** in the launch arguments of every gate browser (the owner can hear the gate browsers). Before the first run of a
  verifier, check: `grep -n "mute-audio" <script>`. For `verify-moving-passenger-driveby-browser.cjs` (`moving-driveby-2026-11-03/source/`)
  this string is absent from the current source (launch uses `--headless=new`, the attempt 37 README claims "`--mute-audio`"); the discrepancy is not resolved,
  see §7. The other active verifiers contain the flag.
- Additionally: `--disable-background-timer-throttling`, `--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`;
  Vite's HMR is disabled (a `hmr: false` check in preflight).

### 2.2 Root-approved manifest and source drift

For the drive-by verifiers a fail-closed scheme applies:

- `approval-reviewed-N.json` is a manifest reviewed by root (`reviewedByRoot:true`, `reviewedUtc`, `reviewedReason`). It contains
  `fixture` (compile return code, SHA-256 of `.pwn` and `.amx`, SHA-256 of the compile log) and `sourceHashes` - the SHA-256 of all files in
  `opensa-main/packages/game/src`, `opensa-main/apps/web/src`, `samp-web/src`, the harness scripts themselves, `omp-server/gamemodes/derby.{pwn,amx}`
  and `opensa-main/static/games/original-extend-0.2.0/manifest.json` (currently 919 files in `approval-reviewed-23.json`).
- The path is passed in `MOVING_DRIVEBY_APPROVAL` (steering: `STEERING_DRIVEBY_APPROVAL`). `--preflight`, without a browser or sockets, recomputes the hashes and
  must return `ready:true`; if any file has changed, a new manifest version is recomputed from scratch, reviewed by root and given the
  next number. A draft (`approval-draft-N.json`, `reviewedByRoot:false`) is produced by a script (for steering - `source/make-approval-manifest.cjs`), and **last**,
  when all agents have finished their edits.
- At the start of a run the verifier takes a copy of the sources (`source-at-start/`, tar), writes `source-hashes-before.json` and `source-hashes-after.json`; any
  mismatch means `completed:false`.
- **Predicates tests:** the verifier's pure predicates live alongside it (`*-predicates.cjs`) and are checked offline before the browser, negative cases
  first: `node --test source/moving-driveby-predicates.test.cjs` (61/61 for moving drive-by), `source/steering-driveby-predicates.test.cjs` (45).

### 2.3 Machine sleep, locks, owned teardown

- Runs go under `caffeinate -dimsu`; `pmset -g assertions` is recorded in parallel (`pmset.log`) so it is visible that the system did not sleep.
- The exclusive lock **`/tmp/samp-overnight.lock`**: created with `wx`, contains the owner's pid, removed only by the owner; the existence of
  **any** of the locks `/tmp/samp-overnight.lock` and `/tmp/verify-public-run.lock` refuses a run. Editing sources by a parallel code agent
  during a gate requires polling the lock before every save.
- **Owned teardown:** a gate stops only what it started itself (its own browser, profile, services) and records this
  (`browserStop`, `profileRemoved`).
- One owner of a shared-server verification at a time; live-join protocol tests are not run next to a browser gate.

### 2.4 The `/tmp/rungate.sh` runner

A one-off script outside the repository (not part of the project: there is no `samp-web/scripts/run-gate.sh`). Logic: go to the project root, take the
output directory and a list of `KEY=VALUE` up to the `--` separator; create the output directory; in the background every 30 s append `date` and
`pmset -g assertions` to a temporary file; run `env ENGINE_PROOF_OUTPUT_DIR=<out> <KEY=VALUE…> caffeinate -dimsu <command>` writing the
log; after completion copy the log and the pmset file into the output directory (`runner.log`, `pmset.log`) and write the return code to `/tmp/rungate.result`.
Example (moving drive-by, manifest 23; attempt 37 was run in this form with manifest 22):

```sh
cd "<repo>"
D=samp-web/docs/moving-driveby-2026-11-03
zsh /tmp/rungate.sh "$PWD/$D/attempt-38" \
  OPENSA_WORKSPACE_ROOT="$PWD" MOVING_DRIVEBY_APPROVAL="$PWD/$D/approval-reviewed-23.json" \
  -- node $D/source/verify-moving-passenger-driveby-browser.cjs
```

Without the runner the same is done by hand: the output directory must not exist; `caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=<new> … node <script>`.
Services for the duration of a gate are started and stopped by the same executor (as in `samp-attempt26.sh`): `node --import tsx scripts/serve-static.ts`
(opensa-main), `node node_modules/vite/bin/vite.js --host 127.0.0.1` (opensa-main), `node --import tsx src/bridge/server.ts` (samp-web),
waiting for a response from `http://127.0.0.1:5173/` and `…:3001/games/original-extend-0.2.0/manifest.json`, a `trap` for cleanup; the `omp-server` container is started beforehand.

### 2.5 Gate environment variables

| Variable | Meaning |
|---|---|
| `ENGINE_PROOF_OUTPUT_DIR` | output directory; absolute, usually **must not exist** |
| `OPENSA_WORKSPACE_ROOT` | project root (`<repo>`); always set it: the two frozen drive-by gates (`moving-driveby-2026-11-03`, `steering-driveby-2026-11-05`) still fall back to the original author machine path, because their sources are hash-pinned |
| `OPENSA_PROOF_URL` / `OPENSA_URL` | application address (default `http://localhost:5173`; loopback only) |
| `OPENSA_BROWSER_EXECUTABLE` | another Chromium instead of Brave |
| `MOVING_DRIVEBY_APPROVAL`, `STEERING_DRIVEBY_APPROVAL` | the manifest from §2.2 |
| `TRAINS_PHASE`, `TRAIN_MODEL` | train phase and model (§4) |
| `PLANE_MODEL`, `PLANE_FIXED_GEAR` | model and fixed-gear mode for `verify-plane-gear-b3a.cjs` |
| `GTA_DIR` | absolute path to the GTA folder for the release harness (there is no default, the scripts do not substitute one) |

## 3. Fixture rules

- **Additive copies:** a new server command = a copy of v6 + a patch (`fixture/*.patch`), never an in-place edit of the active `derby.pwn`.
- **Compilation in the container** under a temporary name (`<name>-temp.pwn` → `.amx`), without installing or restarting; the full log and `compiled.json` with
  the SHA-256 of the source, the AMX, the log and the active "before" pair are in the dossier's `fixture/` directory. A failed in-place `pawncc` may delete `derby.amx`;
  commands are in [RUNNING.md](RUNNING.md) §3.1.
- **SHA before and after** installation and restoration are saved in `install-logs/` (`sha-before.txt`, `sha-after-install.txt`, `sha-after-restore.txt`),
  together with the tail of `docker logs` after the restart (`Legacy Network started on port 7777`).
- Any change to the fixture, `config.json` and archives requires the owner's explicit consent with hashes before and after; frozen: `samp-web/src/netcode/`, the game
  archives and manifests, dependencies, the lockfile.
- **Restoring v6** after every temporary fixture is mandatory, checked by SHA-256: PWN
  `ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65`, AMX `39693c4bacaa12677648b3b0afd182b305092a4468822b4c7c2039d04ddbb927`;
  copies - `menu-roundtrip-2026-11-04/fixture/derby-v6-before.*` and `vehicle-lights-evidence-2026-11-05/fixture/derby-v6-before.*`
  ([RUNNING.md](RUNNING.md) §3.1).
- Gates that need a temporary fixture refuse to run themselves if the wrong pair is active (`--preflight` returns `fixtureState`, `readyToRun`).

## 4. Catalog of active harnesses

Commands are run from the project root via `/tmp/rungate.sh` or `caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=<new directory> …`; the services and `omp-server`
must be running, and there must be no lock files. The latest results are recorded in section 8.

| Topic | Directory | Script | Command (besides the common prefix) | Fixture | Latest result |
|---|---|---|---|---|---|
| Moving drive-by (passenger, coast) | [moving-driveby-2026-11-03](moving-driveby-2026-11-03/README.md) | `source/verify-moving-passenger-driveby-browser.cjs` | `MOVING_DRIVEBY_APPROVAL=…/approval-reviewed-23.json node …`; `--preflight`, `--help` | v6 | **PASS** [attempt-37](moving-driveby-2026-11-03/attempt-37/proof-summary.json) (after the 2026-11-05 client changes: trains, planes, weapon effects, driver drive-by; before them PASS 29, 30, 31); 32-36 FAIL on timing under load |
| Steering and free-aim | [steering-driveby-2026-11-05](steering-driveby-2026-11-05/README.md) | `source/verify-steering-driveby-browser.cjs` | `STEERING_DRIVEBY_APPROVAL=… node …` with `--preflight`, `--capability-only` | steering (`8d4eda18…`/`60cbbe2d…`) | `--capability-only` PASS cap-1; phases (a)(b)(c) **were not run** |
| Broken headlights (RPC 106) | [vehicle-lights-evidence-2026-11-05](vehicle-lights-evidence-2026-11-05/README.md) | `verify-vehicle-lights-browser.cjs` (`--preflight`) | `node …/verify-vehicle-lights-browser.cjs` | lights (`bf52df9a…`/`a0c24f7d…`) | **PASS** by the gate's definition attempt-14; no visible difference |
| Menu RPC 76-78 | [menu-roundtrip-2026-11-04](menu-roundtrip-2026-11-04/README.md) | `verify-menu-browser.cjs` | `node …/verify-menu-browser.cjs` | menu (`02c8a57b…`/`c5996c7c…`) | **PASS** attempt-4 (dev path) |
| Connection UI in release | [release-connect-ui-2026-11-05](release-connect-ui-2026-11-05/README.md) | `verify-release-connect-ui.cjs` | `OPENSA_DEBUGGER_HIDE=true npm run dev` + `node …/verify-release-connect-ui.cjs` | v6 | **PASS** attempt-5 on the dev server with the release flag |
| Release: WebGL, folder selection, cold load, round trip | [release-harness-2026-11-05](release-harness-2026-11-05/README.md) | `verify-headed-webgl.cjs`, `verify-real-folder-picker.cjs`, `measure-cold-load.cjs`, `verify-release-roundtrip.cjs` | see the directory's README (`GTA_DIR`, `--mode=human`, `--profile-dir`); needs `build:prod` + preview :4174 | v6 / menu (round trip) | WebGL **PASS** run-webgl-2; the other three **were not run** (a person at the dialog is needed) |
| Trains | [trains-2026-11-05](trains-2026-11-05/README.md) | `verify-trains-browser.cjs`, `verify-trains-b3a.cjs` | `TRAINS_PHASE=passenger` or `derail` (b3a: `visual`, `pitch`, `derail`, `car`), `TRAIN_MODEL=538` or `449` | v6 | **PASS** run-passenger-2, run-derail-3, b3a: 537, 538, 449, pitch, exit after derailment, ordinary car |
| Airplanes | [planes-2026-11-05](planes-2026-11-05/README.md) | `browser/verify-plane-prop-throttle.cjs`, `browser/verify-plane-gear-b3a.cjs` | `node docs/planes-2026-11-05/browser/verify-plane-prop-throttle.cjs` (from `samp-web/`); gear: `PLANE_MODEL`, `PLANE_FIXED_GEAR` | v6 | **PASS** run-prop-2, run-gear-b3a-2, run-gear-fixed511-2; smoke and fire not measured |
| Weapons: ammo, smoke, flash | [weapon-area-ammo-2026-11-05](weapon-area-ammo-2026-11-05/README.md) | `browser/verify-area-ammo-browser.cjs`, `browser/verify-gunfire-browser.cjs` | `node …` (per the `browser/` directory's README) | v6 | **PASS** run-2, run-b3a-4 |
| Gateway, live check | [gateway-hardening-2026-11-05](gateway-hardening-2026-11-05/README.md) | `live-check/bridge-live.cjs` | see the directory's README | - | loopback: 401, 4403, token not in the log |
| Local folder loader | [local-loader-coverage-2026-11-05](local-loader-coverage-2026-11-05/README.md) | - (unit and Node simulation) | - | - | 160 unit tests, an FSA simulation on a real folder; not in Chromium |

The scripts `verify-plane-prop-throttle.cjs`, `verify-plane-gear-b3a.cjs` and `verify-gunfire-browser.cjs` take the common harness (`start`, `planar`, `assert`) from `trailers-planes-2026-10-30/browser/gate-common.cjs`
by a relative path; `gate-common.cjs` in `steering-driveby-2026-11-05/source/` is a separate copy. Moving or removing the dossier `trailers-planes-2026-10-30`
would break the `require` of these three active scripts - a copy or a path fix is needed first (see §7).

Earlier checks live as `npm run proof:*` in [package.json](../package.json) (the `scripts/verify-*-browser.cjs` scripts: combat, transport, text,
assets, network, focus), `node scripts/verify-public-run-browser.cjs` and `node scripts/verify-public-join-browser.cjs --host <ipv4> --port <n>` for public
servers (on 2026-11-03 their safety gates, allowlist, cooldown and the separate :8766 were removed, any configured WS gateway works; the lock is
`/tmp/verify-public-run.lock`). Some of their dossiers are among the historical reports removed from the repository; read the contract of the specific script before running it.

## 5. How to read a result and analyze a failure

Signs of a full PASS in `proof.json`: `completed:true`, return code 0, `drift: []`, page errors empty, `source-hashes-before == after`,
`browserStop` with code 0, profile removed, then **all** screenshots opened and matched against telemetry. A bare `completed` with uninspected frames is not accepted.

| Failure class | Signs | What to do |
|---|---|---|
| **Host load** | temporal guards trigger (`maxPhaseMs` 1800 ms, the exposure window, fire→observed 560-670 ms versus 73-574 ms in clean runs), `load.txt` shows a load average above the core count, `ECONNREFUSED` when Docker disappears, "page closed" for all clients at once, Crashpad `EPERM` | repeat on a quiet machine, save `load.txt` and `pmset.log`; do not change thresholds; do not declare a client defect |
| **Harness defect** | errors in setup before the game action (chat selector, the 2 s timeout on `fill`/`press`, a wrong exposure window, clock mismatch), an error in the verifier itself (attempt 27: the "vehicle is stationary" threshold rejected a stationary vehicle) | find the cause from the saved data, fix the verifier without weakening the checks, recompute the manifest, repeat in full |
| **Client defect** | reproduces under low load across several runs, telemetry and frames agree with the defect (gray train plates - in every driver frame) | file a defect, fix it from native data, repeat the gate |
| **Environment** | Docker Desktop not running, the container exits with 137 (cause not established), dead port proxies after `docker restart`, sandboxed Brave SIGABRT | bring the environment up, check the fixture SHA and the INFO query, treat the run as compromised |

Example: moving drive-by attempts 32-36 - FAIL on timing at a load average up to ≈32 on 10 cores (foreign processes), attempt 37 at ≈6 - PASS; a client
defect is not established, but a "first shot after the 2026-11-05 gunfire effects change" is not excluded either. Conclusion: stability is not proven, repeat under low load.

An acceptance report (a dossier's README) must give: the command, the manifest, the fixture SHA before and after, a list of frames with a description of what was seen, the predicates, what was **not** verified,
and the environment state afterwards (v6 active, ports free, no lock files, `dist/` removed).

## 6. Forbidden

- **Public servers:** do not write to public chat, do not enter credentials, do not register, do not pass passwords in arguments; do not bypass the
  server's protection (custom-auth, anti-cheat); do not make repeated joins that provoke bans; follow the operator's rules. A public run needs the owner's choice of server and permission.
- **Sound:** no playback at all; the browser always runs with `--mute-audio`; do not change the system volume.
- Do not run gates in parallel and do not run live-join tests next to a browser gate; do not edit sources under observation; do not stop other people's processes (the
  user's browser, someone else's Vite).
- Do not change `config.json`, the fixture, archives, manifests, `src/netcode/`, dependencies and the lockfile without explicit consent with hashes before and after; do not reinstall or rebuild dependencies as a routine.
- Do not pass off a simulated folder selection as a real one; do not treat unit tests as gameplay acceptance; do not invent native values.

## 7. Known discrepancies in the harnesses

| What | State |
|---|---|
| In `moving-driveby-2026-11-03/source/verify-moving-passenger-driveby-browser.cjs` there is no `--mute-audio` in the launch arguments | the attempt 37 README claims "`--mute-audio`"; the reason for the discrepancy could not be established. Until the verifier is fixed, the owner should know that this gate's browser is launched with `--headless=new` and without the flag. Changing code within the scope of documentation is not allowed |
| `trailers-planes-2026-10-30/browser/gate-common.cjs` is required by the planes and gunfire verifiers by a relative path | if the dossier is moved or removed, the `require` will break |
| `steering-driveby-2026-11-05/README.md` describes the status "PREPARED, NEVER RUN, two client defects block" | the client defects were eliminated on 2026-11-05 (behind `?drivebyfreeaim=1`), `--capability-only` passed; phases (a)(b)(c) still were not run - the current state is in the dossier's "Results" section and in section 8 |
| The recheck record (section 8) names the runner `/tmp/rungate.sh` - a file outside the project | described here (§2.4); if lost, it is restored from the description |

## 8. Record of the 2026-11-05 final recheck (kept from the removed report)

The report `final-2026-11-05-recheck` and its logs were removed on 2026-11-05 to save space; this section keeps what is not stated elsewhere.
Every gate ran strictly one at a time (muted Brave, `caffeinate -dimsu` + pmset, no vitest during a gate, no lock files, `omp-server` Up, ports 5173/3001/8765/4174 free,
vite / `serve:static` / bridge started and stopped by the executor per gate); no product code, fixture, asset or dependency was changed; every screenshot of a passing run was opened.

| Group | Gate | Result and key numbers |
|---|---|---|
| Sequential | Moving drive-by (attempt 31) | PASS; `--preflight` on `approval-reviewed-21.json` was `ready:true` with 894 files (no hash changed, so no new manifest). `moving-native-veto`: W 183.5 ms, travel 0.938 m, min speed 0.90 m/s, giveDelta 1 / takeDelta 0. `moving-accepted-ped`: W 259.7 ms, travel 0.747 m, min speed 1.61 m/s, giveDelta 1 / takeDelta 1, damage 8.25, victim armour 3→0, health 100→94.75 |
| Sequential | Menu RPC 76-78 (attempt 4) | PASS; menu fixture PWN `02c8a57b…` / AMX `c5996c7c…`; ArrowDown skips the disabled row, Enter → exactly one `selected player=0 row=2`, Escape → exactly one `exited`, `/menuhide` → `hide menu=1 result=1`; page errors 0 |
| Sequential | Broken lamps (attempt 14) | PASS as defined by the gate (corona sprite state); lights fixture PWN `bf52df9a…` / AMX `a0c24f7d…`; exactly five `[rpc] vlights` lines; no visible change on screen (corona ≈0.19), pixel verdict informational only (`pixel.asserted:false`) |
| Remaining | Release connection UI (attempt 5) | PASS on vite with `OPENSA_DEBUGGER_HIDE=true`; `localhost:nope` rejected with the IPv4:port hint; no F2 overlay and no F2 tip toast |
| Remaining | AREA_EFFECT ammo + gunsmoke (run-2) | PASS; spray/flamethrower/extinguisher spent 29/29/30 rounds equal to the area shot sequence delta; spray with 3 rounds → 0; spray 501 → `reloading`; Colt 34→30 with 4 gunsmoke effects, none for spray |
| Remaining | Trains passenger / derail | PASS; driver 31.99 m, passenger 30.83 m; derail at node 226, speed -1.303, turnDot 0.991; zero speed on the observer after derailment NOT MEASURED |
| Remaining | Plane propeller throttle (run-prop-2) | PASS; idle prop 0.179, W peak 0.327, S down to 0.083; the observer claim rests on telemetry (the plane was ~175 m out of shot) |
| Remaining | Headed WebGL, production bundle (run-webgl-2) | PASS; WebGL 2.0, `ANGLE (Apple, ANGLE Metal Renderer: Apple M4)`, MAX_TEXTURE_SIZE 16384, hardware accelerated, reached "Choose game folder" without clicking it; `dist/` created for it and removed afterwards |
| Wave 3 | Weapons flash / light / brass / smoke (run-b3a-4) | PASS; casings drawn for 27 of 27 Deagle/shotgun/M4 shots, every other minigun shot (37 of 75); one flash per shotgun pull; the observer reproduces from packet 206, brass only inside the 10 m gate |
| Wave 3 | Trains: camera, wheels, exit (537 / 538 / 449, pitch extremes, derail exit, ordinary car) | PASS; camera behind the end (y -11.2 / -10.3 / -7.0), never inside the hull; coupling not checked |
| Wave 3 | Plane gear (Rustler, Beagle fixed gear) | PASS; gear folds in 0.98 s, lowers in 0.98 s starting 21 ms after the key; plane damage smoke/fire NOT MEASURED (no way to set plane health without a fixture change) |
| Partial | Moving drive-by regression (manifest `approval-reviewed-23.json`, 919 files) and steering gate | attempts 32-36 FAIL (timing guards under host load up to ~32 on 10 cores, no client defect established), attempt 37 PASS; attempts 38 and 39 (2026-11-06, manifest 23, v6, load 9 at start, up to 33 during) FAIL on the placement search and the coast guard; steering fixture compile exit 0, installed (SHA after `8d4eda18…` / `60cbbe2d…`), `--capability-only` PASS, phases (a)(b)(c) NOT RUN (stopped by the owner) |

Findings of the recheck: the derby spawn seating can fail or leave `enterState.busy` stuck (workaround: seat via `/vcsetup` + Enter); the Beagle reports `contacts 0` on the ground;
the F2 TIP toast overlapped the menu panel (before the release decision to drop F2). Unit-test baseline of that recheck: samp-web 828/828 (see [STATUS.md](STATUS.md)).
After every gate group v6 was restored from `vehicle-lights-evidence-2026-11-05/fixture/derby-v6-before.*` (SHA in §3), `omp-server` restarted, no services, no lock files, no gate browsers, no `dist/`; the owner's own Brave was never touched.
