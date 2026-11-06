# Browser gate (PREPARED, NOT RUN)

`verify-area-ammo-browser.cjs` - one client, local fixture. It was authored on 2026-11-05 without launching any browser (not
even `node` against the page); only `node --check` syntax validation was done. Modelled on
`../../weapon-effects-evidence-2026-10-30/browser/verify-local-weapon-fx-browser.cjs` (unchanged).

Preconditions: vite on :5173, assets server, bridge and the `omp-server` fixture already running; no `/tmp/samp-overnight.lock` or
`/tmp/verify-public-run.lock` (the script creates and removes the first itself); Brave at the path inside the script; the output
directory must not exist; browser launched with `--mute-audio` (the user hears gate browsers).

Command (from the repository root `SA webasm/`, serial):

```
ENGINE_PROOF_OUTPUT_DIR="$PWD/samp-web/docs/weapon-area-ammo-2026-11-05/browser/run-1" \
  caffeinate -dimsu node samp-web/docs/weapon-area-ammo-2026-11-05/browser/verify-area-ammo-browser.cjs
```

Checks (each step uses `/erwep <id> 1` to grant+arm, then `/ammo <id> <n>` (SetPlayerAmmo) for an exact start; `/vpnear` first to be
on foot; synthetic canvas PointerEvents; reads `__opensaCombat.snapshot()`, `__opensaWeaponFireFx`, `__opensaGunshotFx`):

| # | Step | Assertions | Screenshots |
|---|---|---|---|
| 1-3 | spray 41, flamethrower 37, extinguisher 42 with 400 rounds, fire held 1.2 s then released | >= 10 local rounds; spent == `areaShotSequence` delta; total >= 0; `acceptedShotSequence` and the 206 shot ledger unchanged; `areaFiring` true while held and false after release; `local:fire` stream present; no spend after release | `<name>-firing`, `<name>-released` |
| 4 | spray with exactly 3 rounds | total reaches 0, exactly 3 rounds, no reload, no stream | `spray-empty` |
| 5 | spray with 501 rounds (clip 500 + 1 reserve), fire held ~17 s | `hud.reloading` observed, stream stops during reload, last reserved round fired, total 0 | `spray-reload` |
| 6 | camera 43 with 20 rounds, click | ammunition untouched, no 206 | `camera` |
| 7 | Colt 22 with 60 rounds, aim+fire 1.5 s, then spray | `__opensaGunshotFx.counts().local` grows, at most one smoke per accepted shot; none for the spray | `colt-gunsmoke` |

`proof.json` also records the SHA-256 of `canvas-host.tsx`, `weapon-system.ts`, `weapon-state.ts`, `gunshot-fx.ts` and the fixture
`derby.pwn/.amx` before and after (any drift fails the run), the page errors (must be empty) and every state sample.

Not covered: remote smoke for packet 206 (needs a second client), the model muzzle flash (not implemented), any target effect.
After a run the screenshots must be inspected personally before any claim; until then the slice is unit-tested only.
