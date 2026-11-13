# Handoff: pointer for a new session

Updated 2026-11-05. This is only a pointer: status, limitations and how to run things live in the canonical documents and are not
duplicated here. The earlier detailed handoff (as of 2026-11-01) was superseded and removed from the repository.

## Read first

1. [docs/STATUS.md](docs/STATUS.md): readiness matrix and next steps. The release is not accepted.
2. [docs/RUNNING.md](docs/RUNNING.md): how to bring up the services and run the checks; the active fixture.
3. [docs/LIMITATIONS.md](docs/LIMITATIONS.md): what is unverified, known defects, `[JUDGEMENT]` approximations.
4. [docs/VERIFICATION.md](docs/VERIFICATION.md): gate principles and the catalog of active harnesses.
5. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/CODE_GUIDE.md](docs/CODE_GUIDE.md): code structure and where things live.
6. Latest slice of work: the 2026-11-05 dossiers listed under the owner priorities below and the recheck record in [docs/VERIFICATION.md](docs/VERIFICATION.md) section 8. Index of all documentation: [docs/README.md](docs/README.md).

For players (RU): [README-PLAY.md](../README-PLAY.md). Batons and katana (melee 5.5) were accepted on 2026-11-01; details were in the superseded handoff mentioned above.

## Owner priorities (in order)

1. Moving drive-by and steering/free-aim: [moving-driveby-2026-11-03](docs/moving-driveby-2026-11-03/README.md),
   [steering-driveby-2026-11-05](docs/steering-driveby-2026-11-05/README.md).
2. Vehicles and weapons: [vehicle-lights-evidence-2026-11-05](docs/vehicle-lights-evidence-2026-11-05/README.md),
   [weapon-area-ammo-2026-11-05](docs/weapon-area-ammo-2026-11-05/README.md).
3. Release for Chromium/Brave: [release-harness-2026-11-05](docs/release-harness-2026-11-05/README.md),
   [release-connect-ui-2026-11-05](docs/release-connect-ui-2026-11-05/README.md),
   [release-chromium-2026-11-04](docs/release-chromium-2026-11-04/README.md),
   [local-loader-coverage-2026-11-05](docs/local-loader-coverage-2026-11-05/README.md),
   [gateway-hardening-2026-11-05](docs/gateway-hardening-2026-11-05/README.md),
   [menu-roundtrip-2026-11-04](docs/menu-roundtrip-2026-11-04/README.md).
4. Trains: [trains-2026-11-05](docs/trains-2026-11-05/README.md).
   Planes ([planes-2026-11-05](docs/planes-2026-11-05/README.md)) are low priority.

Do not return to: the parachute, offline respawn, the PLANE FREEZE investigation. Firefox and Safari are out of verification scope.

## Environment and fixture

- Working folder: the repository root `<repo>` (the directory that contains `opensa-main/` and `samp-web/`); it is a git repository.
- Active fixture v6 (`omp-server/gamemodes/derby.*`, gamemode `derby`, not `simpletdm`):
  PWN SHA-256 `ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65`,
  AMX SHA-256 `39693c4bacaa12677648b3b0afd182b305092a4468822b4c7c2039d04ddbb927`.
  Any fixture change: only with the owner's explicit consent; record before/after hashes.
- Frozen without cause: `samp-web/src/netcode/` and `mp-sync`, game archives and manifests, dependencies and lockfiles.
  Do not reinstall or rebuild them as a routine.

## Shared services and proof discipline

- Before writing to `opensa-main`, check `/tmp/samp-overnight.lock` and `/tmp/verify-public-run.lock`: if a lock exists,
  someone else's proof is running and files must not be edited. Before starting clients and services, look at the active processes and the latest proof artifacts.
- Use the services that are already running (vite :5173, static :3001, bridge :8765, `docker start omp-server`); one proof owner
  per shared server; do not run live-join tests next to a browser gate. HMR is disabled.
- Launch gate browsers with `--mute-audio`; fresh browser context, `caffeinate -dimsu`, your own teardown
  (kill the browser you started, delete the profile). Details: [VERIFICATION.md](docs/VERIFICATION.md) and [RUNNING.md](docs/RUNNING.md).
- Before restarting the server, compile the Pawn fixture to completion: a failed `pawncc` can delete the AMX.

## Acceptance rules

- Gameplay is accepted only with real input, independent native callbacks/getters, real geometry,
  inspected screenshots and your own teardown. Synthetic events, debug setters, unit tests and decoded RPCs do not prove gameplay behavior.
- Do not invent behavior: native evidence or an explicitly marked `[JUDGEMENT]`; no silent defaults.
- For runtime changes: the affected vitest suites, `npm test` and `npx tsc --noEmit` in samp-web, `npx tsc -b` in opensa-main,
  a production `vite build` when engine code is touched (then delete `dist/`). Minimal diffs, strict TS,
  [OpenSA rules](../opensa-main/CLAUDE.md). Detailed reports live in the dated directories under `docs/`; here and in STATUS keep only the short version.
