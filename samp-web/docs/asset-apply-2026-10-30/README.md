# Additive asset packages APPLIED — 2026-10-30

Roadmap row "Asset packages". The user approved applying the packages staged in
[asset-package-prep-2026-10-23](../asset-package-prep-2026-10-23/README.md). Status: **applied, unit/importer/
byte-verified; browser check PENDING** (the parent runs it, one at a time).

## What was applied

| Package | Content | Result |
|---|---|---|
| A held models | 29 non-firearm held DFFs (weapon ids 1-18, 35-37, 39-46); their 29 TXDs were already served | new `models-8068e2a31355.zip` (140,907 B, 29 entries) |
| B tuning | 48 generic `_b_` component DFFs + 36 paintjob remap TXDs (`<model>1-3.txd`) | new `models-f941a7195260.zip` (222,498 B, 48) + `textures-b458922682fa.zip` (1,256,952 B, 36) |
| C skins 1-6, 8 | impossible from game data (no peds.ide rows) | not applied, by design |
| D fonts.txd | already served | not applied, by design |

Note: the staged README says "38 paintjob TXDs"; the actual list is 36 (13 models: broadway 2, camper 1, the other
ten 3 each = 36) and 36 of 36 exist — the "2 absent" was a miscount, nothing is missing.

## Procedure followed (prep README section 6)

1. Pre-check: `shasum -a 256 -c SHA256SUMS.txt` in the prep folder: **125/125 OK** (every staged raw DFF/TXD, zip,
   addendum, inventory, stage.py, summary). Served manifest before = `a8331d23...`, as the README states.
2. The existing additive importer only knew the 14 firearms (`--held-weapons-only`, fixed `HELD_FIREARMS` list), so
   the importer gained one additive mode (only importer source change): `--additive-package held-models|tuning`
   (+ `--dry-run`), same preserve-chunks/atomic-publish path
   (`opensa-main/scripts/game-build/additive-package-profile.ts` + a small `build-game.ts` change; unit test
   `additive-package-profile.test.ts`). It reads `gta3.img` in place (read-only) and appends new chunks only.
3. Dry run per package: A = 58 planned, 29 new, 0 missing; B = 84 planned, 84 new, 0 missing; manifest unchanged.
4. Applied A, checked, then B, checked:
   ```sh
   cd opensa-main
   node --import tsx scripts/build-game.ts --game original-extend --additive-package held-models --dry-run
   node --import tsx scripts/build-game.ts --game original-extend --additive-package held-models
   node --import tsx scripts/build-game.ts --game original-extend --additive-package tuning --dry-run
   node --import tsx scripts/build-game.ts --game original-extend --additive-package tuning
   ```
   Because the importer re-packs with fflate, the new chunk file names differ from the staging zips (as the staged
   `_note` predicted); what must match — and does — are the **per-file bytes**.

## Checks per package (`scripts/verify-applied-manifest.py`, run read-only)

| Check | A | A+B |
|---|---|---|
| new manifest entries | 29 | 113 |
| old entries changed or removed | 0 | 0 |
| old chunk list is a prefix of the new one (every group) | yes | yes |
| every new entry: extracted bytes sha256 == staged `raw/` sha256, CRC32, size, offset/bytes slice | 29/29 | 113/113 |
| all 47 pre-existing ZIPs unchanged (sha256 vs before) | yes | yes |
| text diff manifest before vs after: removed lines / added lines | 0 / - | 0 / 925 |

Manifest chunks: audio 1, data 2, models 12 -> 14, others 7, textures 18 -> 19; entries 20,582 -> 20,695.
`npm run import:gta -- --audit-only` (report to scratchpad): "Import dependency audit passed"; the manifest bytes
were identical before/after the audit. Live asset server :3001 serves the new manifest (sha matches) and answers
HTTP 206 range reads for `bat.dff`, `nto_b_tw.dff`, `sultan1.txd` with the exact entry bytes.
Real-parser probe (`scripts/applied-assets-probe.ts`, copied into opensa-main/scripts to run and removed): 29/29 held
DFF+TXD build through `buildGtaSaWeaponClump`; 48/48 components build through `buildVehicle` with the generic
`vehicle.txd`; 36/36 paintjob TXDs parse with a texture.

## Before / after hashes

| File | Before sha256 | After A | After A+B (final) |
|---|---|---|---|
| `opensa-main/static/games/original-extend-0.2.0/manifest.json` | `a8331d238f6a48a9d412c573ed666f0bc0d686f165c045654ee617145d7c60e1` (3,839,824 B) | `3cf6c5e7dfb2a9e8bcb4974e629487148b4f1158eac1cab4ff03643cf58e12c2` (3,845,147 B) | `99260d86766b9b55cacfe32f564277b021b97160b487d1ddb4331078fa9251a1` (3,860,667 B) |
| `models-8068e2a31355.zip` (new) | absent | `8ba8c306adc1b8847d6fd81ba580da3f48bbd065f2f85307a631cce98236376c` | same |
| `models-f941a7195260.zip` (new) | absent | absent | `0d1c6dac88070ae815ae8d27a04894b46f727f8720626a4799d4db1790d92c3c` |
| `textures-b458922682fa.zip` (new) | absent | absent | `338cc17c0a9f8da3acc734b54ad12bc795d6b185a3f30089108eba1118932bce` |

Full listings: [before-SHA256SUMS.txt](before-SHA256SUMS.txt), [after-SHA256SUMS.txt](after-SHA256SUMS.txt)
(`diff` of the two = the manifest line + the three new zips; nothing else). `static/games/original-0.2.0` and the
game install / reference repos were not touched.

Importer source files touched: `opensa-main/scripts/build-game.ts` (after sha `7abc12e7...`), new
`scripts/game-build/additive-package-profile.ts` (`0d5a6a0b...`) and `.test.ts` (`fcd57580...`). One test updated:
`packages/game/src/weapons/non-firearm-weapons.test.ts` (after sha `08b09b4b...`) — its negative case asserted "no
non-firearm DFF is served"; that assumption is exactly what this apply changes, so the DFFs moved into the positive
case (all 29 must now be served) and the negative case keeps "no `models/`-prefixed duplicate". It still fails if any
of the 29 goes missing.

## Rollback

Everything is additive and content-hashed, so undo = restore the manifest and delete the three new zips:

```sh
cd "/Users/roman/Downloads/SA webasm/opensa-main/static/games/original-extend-0.2.0"
cp -p "../../../../samp-web/docs/asset-apply-2026-10-30/rollback/manifest.before.json" manifest.json
rm models-8068e2a31355.zip models-f941a7195260.zip textures-b458922682fa.zip
shasum -a 256 manifest.json   # must print a8331d238f6a48a9d412c573ed666f0bc0d686f165c045654ee617145d7c60e1
shasum -a 256 -c ../../../../samp-web/docs/asset-apply-2026-10-30/before-SHA256SUMS.txt
```
Undo only B (keep A): `cp -p rollback/manifest.after-A.json manifest.json` (sha `3cf6c5e7...`), then
`rm models-f941a7195260.zip textures-b458922682fa.zip`.
The importer change can stay (inert unless `--additive-package` is passed).

## Test gates (no browser was run, no lock taken)

- opensa-main: `vitest run scripts` 13 files / 72 tests pass; vehicle/held/tuning/weapon-model suites (43 files, 422
  tests) pass; `non-firearm-weapons.test.ts` 33/33; full `vitest run packages/game apps/web`: 4095 pass, **only the 4
  documented `gta-sa-world.adapter.integration` ENOENT cases fail** (the one apply-induced failure is fixed above).
- `npx tsc -b` was clean after the apply. A later re-run shows 2 `TS2550 .at` errors in
  `mp-connection-rtc-liveness.test.ts` — a file another agent added concurrently; not touched here.
- samp-web: `npx tsc --noEmit` clean; `npm test` 715/715 (705 baseline + other lanes' additions).
- No engine source changed, so no production `vite build` was run (no `dist/` was created).
- eslint on `build-game.ts` shows complexity/ordering findings in code that predates this change (main() grew a few
  branches); the new files are prettier/eslint-fixed.

## On disk vs rendered — what the browser can and cannot show

**Package A (held non-firearm models): on disk and served, NOT rendered.** `HELD_FIREARMS`
(`packages/game/src/weapons/held-weapon-models.ts`) gates both `HeldWeaponPresentation.update` and
`createGtaSaWeaponModelLoader` to the 14 firearms; knife/bat/katana/grenade/etc. are not in it, so **no held knife
will appear** after this apply. Showing them needs engine wiring (extend the catalog + the melee/projectile hand
bindings, per-model grip matrices — native evidence needed, none invented). Apply made the wiring *possible*, not
visible. Nothing in the existing held-weapons gate should change (firearms only).

**Package B (tuning + paintjobs): on disk and served; the client path exists but is not browser-accepted.**
`VehicleTuningController` + `createVehicleTuningAssets` (canvas-host.tsx ~1977, twin tuning ~5398) already look up
`<component>.dff`, `models/generic/vehicle.txd` (served) and `<model><n>.txd`. Per the
tuning evidence (historical report `vehicle-tuning-2026-10-23`, removed from the repository) what can now draw: generic spoilers (1000-1003,
1014-1016, 1023), generic bonnets (1004/1005/1011/1012), roof 1006, side skirts 1007/1017, nitro 1008-1010, lights
1013/1024, exhausts 1018-1022, hood vents 1142-1145, plus paintjobs on blade, broadway, camper, elegy, flash, jester,
remington, savanna, slamvan, stratum, sultan, tornado, uranus. **Still NOT drawn even though the files are now served:**
wheels 1025/1073-1085/1096-1098, stereo 1086 and hydraulics 1087 (the catalog marks them unmapped — no placement rule).
Package B also does not make the 146 previously-served components any different.

## Browser-check commands for the parent (run sequentially; `caffeinate -d -i -s`; lock + running services per HANDOFF)

1. Regression that the larger manifest changes nothing for firearms (the script re-hashes the live manifest):
   `cd samp-web && caffeinate -d -i -s npm run proof:weapons:held:browser` — expect the same PASS as before
   (pistol/M4/pump held, aim IK, lifecycle); check `proof.json.manifestSha256` is `99260d86...`.
2. Import/demand regression (cheap; manifest-hash-agnostic): `npm run proof:imports:browser` then
   `npm run proof:imports:server:browser` — Mesa500 / PoliceLight1 transfers and attachment lifecycle still PASS
   with the new manifest (confirms the 113 extra entries and the larger index load cleanly).
3. Tuning visuals: there is no tuning browser gate and the fixture command `/vmod` adds then immediately removes
   component 1010 (nitro), so it cannot hold a generic component on screen; a visual check of nitro 1010 / generic
   spoiler 1001 / `ChangeVehiclePaintjob` on a sultan needs a held-component fixture command (**fixture change =
   user approval + before/after hashes**) or a real server with a tuning garage. Checklist items 7-8 of the
   tuning evidence (historical report `vehicle-tuning-2026-10-23`, removed from the repository) (nitro 1010, spoiler 1001, paintjob 1 then 3,
   paintjob + colour) are the exact things to look at; the client console must show no `[mp] tuning:` warnings
   (`paintjob N of <model> unavailable` is the signature of a missing TXD). Without a fixture, the low-cost check is
   items 1-6 already possible plus a static asset-server fetch (done above).
4. Not applicable: any "held knife visible" check — see above, engine wiring required first.


## Parent browser checks (2026-10-30, run one at a time, owned teardown, no lock left behind)

- `npm run proof:imports:browser` — **PASS** (`complete: true`, `catalogFiles 20695`, `fallbackChunks 0`, warm persistent cache ok).
- `npm run proof:imports:server:browser` — **PASS** after fixing the stale chat-input selector in the script
  (`placeholder^="chat"` → `*="chat"`; the UI placeholder is now "T to chat — Enter"): Mesa500 + PoliceLight1 transfer, attachment
  lifecycle ok, `fallbackChunks 0`, catalog 20,695.
- `npm run proof:weapons:held:browser` — **NOT passing, harness-stale, not an asset result**: the same selector was fixed, then the
  script fails at `setPitch` ("Actual pointer camera pitch failed to converge") — a mouse-look step that predates the current UI.
  At failure both the local and the remote pistol (model 346) were `status: ready` with visible instances on the new manifest, so the
  held-model loader works with the 113 added entries; a full PASS needs the script's pointer-pitch step updated (separate task).
- Not browser-proven: tuning components / paintjobs on screen (no hold-component fixture command; needs the user's fixture approval or a
  real server with a garage), and the 29 non-firearm held models (served, not rendered — engine wiring needed).
