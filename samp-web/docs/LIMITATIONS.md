# Limitations and what is unverified

An honest list: what is **not verified**, which defects and unfinished parts are known, architectural limits, where the work rests
on a [JUDGEMENT] approximation, and how the release policy works. State by subsystem: [STATUS.md](STATUS.md); running:
[RUNNING.md](RUNNING.md); verification rules: [VERIFICATION.md](VERIFICATION.md).

Dossier names written in backticks without a link are historical reports that have been removed from the repository.

**Release not accepted.** The local dev path and individual scenarios on the local open.mp fixture and on a few
public servers have been verified. A successful local gate does not imply compatibility with every server.

## 1. Not verified

| Area | What exactly is not verified | What is known |
|---|---|---|
| Real GTA folder selection | the native `showDirectoryPicker` dialog, restoring the handle after a tab reload and a browser restart | Playwright does not drive the native dialog; a person at the screen is needed; the scripts are ready ([release-harness](release-harness-2026-11-05/README.md)), a real run was not done. Restore behavior is a hypothesis from `dir-handle-store.ts` |
| Cold load and size | time, disk read volume, peak memory of the production path (`gta3.img` ≈ 1 GB is read lazily); for the dev path - experience on a cold profile | production: a scripted headless run on 2026-11-06 reached `CLICK TO PLAY` 2.2-2.7 s after the pick with warm OS cache (JS heap 159-214 MB; [release-harness](release-harness-2026-11-05/README.md)); a cold-disk run, bytes read and a headed run were not measured |
| Production round trip through the UI | connection, spawn, menu RPC 76-78 in the built `build:prod` | connection through the UI was verified on the dev server with `OPENSA_DEBUGGER_HIDE=true` ([release-connect-ui](release-connect-ui-2026-11-05/README.md)) and, on 2026-11-06, in the built `dist/` (scripted, headless: connect, class selection, spawn through the gateway container); the menu - on the dev path only |
| Public servers | behavior beyond what was previously recorded | recorded: Stunt Earth (91.134.166.76:8085) - two runs of 602 s and one 30-minute run; UIF Freeroam (94.23.145.137:7776) - join, spawn, play; several RP/DM servers reached the class selection screen and stopped at server-side registration (historical report `public-servers-probe-2026-10-30`, removed from the repository). galaxy-rpg and RevolutionX are blocked by the operator and are not bypassed |
| Duration | sessions longer than 30 min, an hour or more | the longest confirmed run is 1801 s (heap without growth), a hidden tab - 370 s |
| Browsers and hardware | Firefox, Safari, Windows/Linux, integrated GPUs, mobile | out of scope; all gates ran on one Mac in Brave/Chromium (headless; headed WebGL - Apple M4, hardware) |
| `wss://` and the operator's gateway | a real domain, Caddy/nginx, built-in TLS on an external network | reverse-proxy configurations were checked only against documentation. Built-in TLS (self-signed), token, origin and allowlist were verified on loopback in the Docker image on 2026-11-06 ([DISTRIBUTION.md](DISTRIBUTION.md) section 3.2); a real domain and certificate were not |
| Sound | live listening; `http://` streams on an https page | all gates launch the browser with `--mute-audio` |
| Steering / free-aim | steering gate while shooting, free aim, negative controls | not run; only `--capability-only` passed (steering-driveby cap-1) |
| Airplane smoke and fire, tire filter | behavior in the browser | there is no way to set airplane health without changing the fixture; unit only |
| Train car coupling | browser | deriving the chain from car ids is unit-only ([trains-2026-11-05](trains-2026-11-05/README.md)) |
| Zero speed on the observer after a train derailment | measurement | the train left the observer's stream zone; recorded as "NOT MEASURED" |
| Moving drive-by stability | a series of runs under identical conditions | after the 2026-11-05 trains/planes/weapon-effects and driver drive-by client changes: 1 PASS of 8 (32-36, 38, 39 FAIL; 38: placement search exhausted, 39: coast guard "no long run or relocation", with the host load average 9 at start and 27 at the end; cause not finally established, no client defect shown) |

## 2. Known defects and unfinished parts

### Transport

- **Lights:** broken bulbs (RPC 106) turn off the corona of a remote vehicle, but there is no visible difference on screen (corona ≈0.19, a weak
  additive sprite). Front headlights - only from the decoded status; motorcycles, quad bike, combine - unit-only.
  The lack of a visible effect is not "fixed" but "the gate's conclusion: decoding and sprite state are correct"
  ([vehicle-lights-evidence](vehicle-lights-evidence-2026-11-05/README.md)).
- **`SetVehicleZAngle` (RPC 160) for the driver:** the client does not apply it to a vehicle controlled by the local player
  (`canvas-host.tsx`, "no body rotation setter"). The implementation (heading only, linear velocity preserved) is covered by math tests; the live
  path has not passed a gate: the fixture has no command that rotates a vehicle with a driver.
- **Body parts:** open doors (`opened`) and fenders are not drawn; detached parts are not restored over the wire (a repair
  command on the fixture is needed); the collision force at which parts detach is not calibrated; public behavior is not verified.
- **Collisions:** handling behavior is an adapted SI model, with no exact parity with GTA; stage 2 of the vehicle copy,
  special vehicles and towing beyond the accepted trailer hitch are open.
- **Trains:** car coupling (569/570/590) is derived by the client from car ids (it is not on the wire) and covered only by unit tests;
  autopilot and authority after exit - no native data; zero speed on the observer after derailment is not measured;
  the camera "+2 m" is not native (`FollowCameraCollision` may pull it closer); the diagnosis of gray plates
  above the cab is closed (a one-sided `chassis` face from inside the hull - the camera started from the model center).
- **Airplanes:** flight gate: steps A-C passed, D-F (D - response, E - gear in the air, F - observer copy) did not complete,
  the hover in the air was neither diagnosed nor reproduced; the diagnostic controller is a [JUDGEMENT], not native
  flight; smoke and fire - unit; gear on the observer: the wire byte does not distinguish retract/extend (≈ 1 s delay); `contacts 0` on
  the ground for the Beagle; the Hydra VTOL ceiling is not covered.
- **Spawn in the derby fixture:** boarding the spawn vehicle may fail or leave `enterState.busy` (harness workaround: boarding
  through `/vcsetup` and Enter).

### Combat and weapons

- **Moving drive-by:** the cause of a key hold hanging for up to 2.4 s (Playwright/host) is not established; host load breaks the gate's
  timing windows (`maxPhaseMs` 1800 ms, exposure window).
- **Driver and free-aim:** KEY_FIRE (bit 4) in packet 200 is a [JUDGEMENT]; the 75° free-aim cone and camMode 55 for the passenger are
  [JUDGEMENT]; the steering verifier thresholds are not calibrated.
- **AREA_EFFECT** (spray can, flamethrower, fire extinguisher, camera): they spend ammo locally and draw effects, but have no use animation,
  damage, extinguishing or photography; the 30 Hz cadence is a [JUDGEMENT].
- **Shot effects:** flash orientation along the barrel, the flash on a remote shooter before the model loads (fallback to `Origin`),
  the hard edge of the light on the ground - open; the first-shot hitch is neither confirmed nor excluded.
- **Thrown and throwable:** there is no common wire path, projectiles are not synchronized or drawn (we do not invent any packets).
- **Melee:** KO shove (no local impulse seam), handedness of quarters 1/3, the question of damage on live servers.

### World, text, sound

- **Sound:** `PlayerPlaySound` knows 25 ids, the rest (including 2-999, ≥ 2000, mission sounds) are silent; no camera shake,
  light flash or decals for explosions; explosion types other than 12 were not run in the browser.
- **Text:** HUD labels on the native atlas are confirmed only by unit tests; chat uses an Arial stack (as in the SA-MP client,
  where it is drawn through D3DX); hand-typed Cyrillic input and forced encoding modes were not observed.
- **Assets:** missing skins (impossible from the game data) and 49 objects without a source; data is resident, with no eviction and
  no background loading; the full metadata and collision libraries are prepared at startup.
- **Parachute:** the remote player's canopy is not confirmed in the observer's screenshots; a heavy impact on opening is a neutral
  reason 255; offline respawn is a [JUDGEMENT] on timing and spawn.

### Gateway and release

- There is no per-session traffic limit; UDP amplification through an allowed target, ICE candidates in WebRTC mode and the token in the URL
  remain on the operator's side (firewall).
- Production build: data is read from disk on every launch, there is no cache of parsed data; the gateway address for hosting is
  the operator's decision; in release the F2 debugger is disabled on purpose (it provided local vehicle spawn and teleport).

## 3. Architectural limits

| Limit | Reason |
|---|---|
| A browser does not send UDP: a WebSocket ⇄ UDP gateway (or WebRTC DataChannel ⇄ UDP) is needed | platform; the game server speaks only UDP ([BRIDGE.md](BRIDGE.md)) |
| The server address in the UI is an IPv4 literal only | the `validateConnection` validation in `connection-settings.ts` |
| One MP session per page: one WebSocket connection per tab, the `window.__opensaMp.mp` facade; several clients - several contexts | client design; in multi-client gates only one foreground page receives real input ([steering-driveby](steering-driveby-2026-11-05/README.md)) |
| The production path requires the File System Access API and a human action (folder selection); Chromium-based browsers only, and Brave through a fallback: stock Brave 156 has no `showDirectoryPicker` (measured 2026-11-06, headed and headless), so `directory-fallback.ts` uses `<input type=file webkitdirectory>`. The fallback cannot remember the folder (re-pick every visit) and the browser shows its own "upload N files" confirmation. Verified once: production build, stock headless Brave, the real GTA folder (1690 files), the world was drawn at "CLICK TO PLAY" about 6 s after the pick; the browser's own confirmation dialog, a headed run, cold-load time and memory were not measured | `showDirectoryPicker` |
| `src/netcode/` is frozen; wire formats are checked against the open.mp sources, a test using the same codec on both sides is not evidence | project rule |
| Native anti-cheat answers (ClientCheck memory checksums) are not invented: we answer only with timing | servers with mandatory checks may kick |
| Servers with a closed RakNet auth table (samp-akm and similar) are not bypassed | deliberately out of scope |
| The open.mp 32-bit binary runs under QEMU on Apple Silicon; `docker restart` is unreliable | local environment ([SERVER.md](SERVER.md)) |
| The token in the gateway URL is not a secret from the user, only a barrier for those who do not have the link | a browser client cannot set a subprotocol |
| HMR is disabled; `samp-web/src` sources are served by Vite directly | parallel agents would otherwise reload sessions |
| Throwable projectiles have no wire in open.mp | no evidence of the format |

## 4. [JUDGEMENT] approximations by topic

The [JUDGEMENT] label means an approximation without native evidence (VA + SHA-256 of the executable's bytes). It is not an
"undetected defect" but an explicitly marked seam; it may be changed only from native data. Details are in the dossiers.

| Topic | What is approximated | Where the details are |
|---|---|---|
| Driver drive-by and free-aim | KEY_FIRE (bit 4) in packet 200 for the driver; the 75° cone; camMode 55 for the passenger; verifier thresholds | [steering-driveby](steering-driveby-2026-11-05/README.md) |
| Trains | speed at capture (0 / seed); "+2 m" to `followClearance`; the passenger twin pose from the accepted packet; deriving the car chain by ascending id | [trains-2026-11-05](trains-2026-11-05/README.md) (§8) |
| Weapons | AREA_EFFECT cadence 30 Hz; a light sprite instead of the native one; a round flash star; the full list is in the dossier | [weapon-area-ammo-2026-11-05](weapon-area-ammo-2026-11-05/README.md) (§7.3) |
| Lights | RR follows RL (a binary quirk, reproduced deliberately) | [vehicle-lights-evidence](vehicle-lights-evidence-2026-11-05/README.md) |
| Transport | `SetVehicleZAngle` - heading only, linear velocity preserved | [vehicle-lights-evidence](vehicle-lights-evidence-2026-11-05/README.md) (client gap on a vehicle with a driver) |
| Airplanes | the flight diagnostic controller; smoke and fire by the native `ProcessCarOnFireAndExplode` rule, but not measured | [planes-2026-11-05](planes-2026-11-05/README.md) |
| Parachute, falling | neutral reason 255 on death; timing and spawn choice of the offline respawn | historical report `parachute-canopy-2026-11-02` (removed from the repository) |
| Quad bike | tilt limit 0.5 rad, brake budget 0.75× | dossier [aircraft-quads-2026-10-30](NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30) |
| Text | 3D-label overlap: distance rule, 0.35× alpha | historical report `hud-native-fonts-2026-10-31` (removed from the repository) |

## 5. Release policy

1. **Status:** the release is "not accepted". The user must not be told "done" until what follows is fulfilled and the owner has accepted it.
2. **What is required for acceptance** (a list of confirmed open items; the acceptance boundaries are set by the owner):
   - real GTA folder selection through the native dialog (the script reports `proof.pickerKind` with a `native-` prefix and `completed:true`);
   - cold load of the production path: time, size, peak memory, a repeat after a browser restart;
   - connection, spawn and the menu 76-78 round trip through the UI of the **built** `build:prod` on the production preview;
   - a connection to a `wss://` gateway configured as an operator would (token, origin, allowlist);
   - the verification order and inspection of every screenshot per [VERIFICATION.md](VERIFICATION.md);
   - scope information: Brave/Chromium, one machine, the list of public servers and session durations.
3. **What is not promised:** Firefox/Safari, mobile devices, servers with a closed auth table or mandatory anti-cheat checks,
   playing "for hours on any ordinary server" (not measured).
4. **What is forbidden:** bypassing server protection, faking native answers, passing off a simulated folder selection as a real one
   (an OPFS stub is acceptable only as a "simulated picker"), treating unit tests as gameplay acceptance.
5. **Fixes after a gate:** a failure is caught by `drift` (any change to the sources during a run) - after an edit a new
   manifest and a repeat are needed; partial results and failed attempts are kept, PASS is recorded only on a full verification.

## 6. Sources

the 2026-11-05 recheck record ([VERIFICATION.md](VERIFICATION.md) section 8), [release-chromium-2026-11-04](release-chromium-2026-11-04/README.md),
[HANDOFF](../HANDOFF.md); the former `ENGINE_READINESS.md`, `ROADMAP.md`, `COMBAT_READINESS.md`, `VEHICLE_READINESS.md`,
`FALLING_READINESS.md`, `PLAYABILITY_READINESS.md` and the audit `play-readiness-audit-2026-10-30` are history (removed from the
repository); their conclusions are accounted for here and in [STATUS.md](STATUS.md). [ASSET_IMPORT_READINESS.md](ASSET_IMPORT_READINESS.md)
remains as a reference.
