# Production local loader: full coverage (2026-11-05)

The menu item "Run San Andreas [local only]" (`assetLoader: 'local'`) reads the GTA folder picked by the player.
Previously (plan 053, step 7, "TEMPORARY") only the models placed on the map, plus `BMYPOL1`,
`admiral`, `comet`, ended up in the VFS. The skins and vehicles that the SA-MP server sends arrive over the network, and the
models they need were not in the VFS.

## What it was (audit)

- `selectInstallEntries` took `placedModels(IPL → IDE)` + the named `peds`/`vehicles` from `.env`/config,
  and `.col/.ipl/.ifp/.dat` from `gta3.img` in full. Everything was read into memory eagerly at `load()`.
- Skins 1..299 and 300..311 (SAMP.ide, `SAMP/SAMP.img`), all other vehicles, weapons, `cj/*`, the radar tiles
  `radarNN.txd` and `samp/*` did not get into the VFS. The game started, but the models were not found.
- The list of loose files was "everything except a few exclusions". Eagerly read into memory were `anim/cuts.img` (270 MB),
  `models/player.img`, `models/cutscene.img`, `SAMP/SAMP.img` (47 MB), all `audio/sfx/*` packs, exe/dll,
  `cleo/`, `moonloader/`, `movies/`.
- There was no install validation: an incomplete folder gave "the game starts, but there are no models".

## What was done

The subset selection was removed. The dev path (`AssetFetchLoader`, "Extended SA") was not changed. The production path is now
organised as an indexed fetch pack:

1. **A catalog instead of a selection** (`build-vfs.ts` → `buildCatalog`). VFS name → where to take the bytes from
   (an IMG entry or a loose file). Bytes are not read. The naming rules match `scripts/build-game.ts`:
   - bare names: `gta3.img`, then `gta_int.img`, then `cutscene.img` (the first one wins);
   - loose files by relative path; loose `player/` and `vehicles/` give a bare alias over the IMG;
   - the SA-MP addon: `SAMP/samp.img` → `custom.img` → `sampcol.img` as `samp/<name>`, loose `samp/*` override them;
   - the CJ outfit: `cj/<file>` (10 files from `player.img` + `player.dff` from gta3). Drift from
     `CJ_DEFAULT_ASSETS` is caught by a unit test.
2. **Lazy on-demand reading.** `init()` registers the catalog in the VFS (`sink.setCatalog`) and returns
   an indexed manifest (`manifest.entries`). Therefore `use-asset-boot` goes down the same branch as dev:
   `ensure(startupAssetNames)` (only metadata and collisions), while models, textures, IFP and sound are
   requested by consumers through `fs.ensure`.
   `gta3.img` (~1 GB) is never buffered: the VER2 directory and a `File.slice` of the needed entry are read.
3. **Cache and peak.** The bytes read stay in the VFS (resident), a repeated `ensure` reads nothing.
   Concurrent `ensure` calls for the same file share a single read. Reading goes through `ReadBudget`
   (by default ≤6 parallel and ≤96 MiB of estimated bytes in flight), the list is cut into batches of ~32 MiB,
   each batch goes into the VFS immediately. IMG entry sizes are known from the directory (`sizeOf`).
4. **Validation and a coverage report at `init()`** (`install-report.ts`):
   - fatal (`InstallIncompleteError`, the list is in the message): `anim/ped.ifp`, `data/{carcols.dat, default.ide,
     gta.dat, handling.cfg, peds.ide, vehicles.ide, weapon.dat}`, `models/{hud.txd, generic/vehicle.txd,
     gta_int.img, player.img}`, all 11 `cj/*` files, and also the main character and `vehicles` from the game config
     if they have no `dff`/`txd`;
   - not fatal, but explicit (`console.warn` once + `loader.coverage`): every skin (including from
     SAMP.ide/custom.ide), vehicle and weapon model without `dff`/`txd` is listed by name and id, missing
     radar tiles, the absence of `SAMP/SAMP.img` (skins 300–311) and other recommended files;
   - `ensure()` of an unknown name throws `Asset is not in the local install catalog: …`,
     a missing archive entry gives an error with the name. There is no silent skip.
5. **The list of loose files** (`isLocalLooseFile`) was reduced to what the dev import packs
   (`anim data models player text vehicles`, `audio/config/*`, the FEET/GENRL/PAIN_A banks, plain `SAMP/` files).
   Any `.img` is excluded: they are read lazily or are not used (`anim/cuts.img`, `data/paths/carrec.img`,
   `data/script/script.img`). Radio `audio/streams/` is excluded, as before.
6. **Diagnostics (fields only added).** `window.__opensaAssets.snapshot()` gained:
   - `timings: {initMs, loadMs}` (`performance.now`, for both loaders);
   - `local` (local only): `stats = {bytesRead, filesRead, peakResidentBytes, residentBytes, residentFiles,
     catalogFiles, ensureCalls, prepareMs, initMs, loadMs}` and `coverage` (the whole coverage report).
   The old fields (`indexed`, `residency`, `totalPackedBytes`, `transfer`) are untouched.

Not changed: the network/game protocol, `samp-web/src/netcode`, `mp-sync`, `bridge`, `fetch-loader`,
archives and manifests, dependencies.

## Coverage table: what multiplayer needs → is it in the local VFS

The "Before" column refers to step 7. The "After" column is confirmed on the project's real folder
(`GTA San Andreas/`, 3.5 GB) by an FSA simulation in Node (see "Verified"); not checked in a browser.

| What arrives over the network / the client needs | From | Before | After |
|---|---|---|---|
| Skins 1–289, 290–299, 0 | `peds.ide` + `*.dff/*.txd` in `gta3.img` | only `BMYPOL1` | 277/277 present (ids 1–289, 300–311). Ids 0 and 290–299 are in `unsupported` (see "Known gaps") |
| Skins 300–311 | `SAMP.ide` + `SAMP/SAMP.img` (`samp/*`) | no (the img was read whole as loose, without a catalog) | yes, if the `SAMP/` folder is present; otherwise an explicit warning |
| CJ (skin 0, outfit) | `cj/*` from `player.img` + `player.dff` | no | 11/11 (fatal if missing) |
| Vehicles 400–611 (212) + textures | `vehicles.ide`, `gta3.img`, `models/generic/vehicle.txd`, `wheels.*` | `admiral`, `comet` | 212/212 |
| Tuning components and paintjobs | `gta3.img` | no | yes (the whole `gta3.img` is in the catalog) |
| Weapons (held) and icons | `default.ide` `weap` → `dff/txd`, `models/coll/weapons.col` | no | 50/50 |
| Server objects (CreateObject) | any `dff/txd/col` from `gta3.img`, `gta_int.img`, `cutscene.img`, `samp/*` | map only | all catalog names (21 497 versus 20 695 in the dev pack) |
| Animations | `anim/ped.ifp` (loose) and `*.ifp` in `gta3.img` | `ped.ifp` yes, banks no | yes; `anim/anim.img` is a full duplicate of `gta3.img` (checked, 0 unique) |
| Radar | `radar00..143.txd` | no | 144/144 |
| HUD, fonts, icons | `models/hud.txd`, `fonts.txd`, `fronten*.txd`, `models/txd/*` | loose, eager | loose, on demand (`hud.txd` is mandatory) |
| Text | `text/*.gxt` | loose | yes |
| Data | `data/**` (ide/ipl/dat/cfg, `Paths/*`, `maps/*`) | eager | yes (the startup set, as in dev) |
| Map collision | `*.col` from `gta3.img` and `gta_int.img` | gta3 only | yes, both |
| Sound | `audio/config/*`, `audio/sfx/{feet,genrl,pain_a}` | eager together with the other SFX | on demand; the other SFX packs and radio are not available (as in dev) |

## Known gaps (parity with dev, not a regression)

- Skin 0 (CJ) is served by the `cj/*` outfit. Ids **290–299** (`special01..10`) in `peds.ide` refer to `generic`/`specialNN`
  models that are neither in `gta3.img` nor in the dev pack (in the game these come from `cutscene.img` by script).
  The report lists them as `unsupported`, not "available". How they are displayed now was not checked.
- `anim/cuts.img`, `data/paths/carrec.img`, `data/script/script.img` from the dev manifest are not in local.
  No consumers were found in the code (`grep`); the 270 MB cuts.img is read at startup in dev for nothing.
- Resident bytes in the VFS are not evicted (`Vfs` has no eviction, the file is not mine). The peak is bounded by reading
  only what is requested. There is no limit on total residency. [JUDGEMENT]: eviction is needed as a separate step.

## Verified

- Unit (vitest, `packages/loaders` only): 14 files, 160 tests green, 1 skip (the real `admiral.img`,
  it is not in `tests/original`). New and rewritten: `read-budget`, `build-vfs`, `install-report`,
  `install-source`, `asset-local-loader`, `img-reader` (+ `sizeOf`). Negative cases go first.
  Covered: an incomplete folder (a missing file → an error with a list, the VFS gets no catalog), a missing skin/vehicle
  (an error if it is in the config, otherwise `warn` + `coverage`), an unknown name in `ensure`, a missing archive entry,
  a retry after a failure, an arbitrary model from an IMG is read and cached, deduplication of parallel reads,
  the batch and peak limit (`peakResidentBytes ≤ resident + flushBytes`), counters and timings, exclusion of
  `*.img`/exe/`audio/sfx/*` from loose, opening `SAMP/*.img` and `cutscene.img`, drift of `CJ_ASSETS`.
- `npx tsc -b`: clean. `eslint` over my files: clean (apart from nx ProjectGraph warnings).
- The project's real folder, offline (a Node script with a fake FSA over `fs`, no browser used):
  - `init` ≈ 30–90 ms (scanning ~10 thousand names + reading the IDE); the catalog has 21 497 names;
  - coverage: skins 277/277, vehicles 212/212, weapons 50/50, radar 144/144, `required=[]`, addon 3 archives;
  - the catalog ⊇ the dev manifest `original-extend-0.2.0` (20 695) without the 3 deliberately excluded `.img`;
    805 extra names (dff/txd from `cutscene.img`; `player.img` does not enter the bare namespace);
  - `ensure(startupAssetNames)` = 790 files, 55 MB resident, `filesRead` 1096 (including the IDE), `bytesRead` 81 MB,
    process RSS ≈ 190 MB. This is a warm OS cache and a fast `fs`; in Chromium `File.slice` is slower.

## NOT verified (a real folder and a browser are needed)

- A real `showDirectoryPicker`, permission re-granting, `File.slice` on ~1 GB in Chromium (speed and memory peak).
- That all consumers really call `fs.ensure` before `fs.get` for the production `original` game
  (in the dev `original-extend` path this works; production now goes down the same branch).
- That the game with the production menu item shows an arbitrary skin and vehicle from the server (visually).
- `e2e/asset-local-loader.spec.ts` was updated for the catalog (`catalog` + `ensure`, no `verify`), but **was not run**.
- The `InstallIncompleteError` message in the load error panel (UI) and the Retry button behavior (a retry rescans
  the same folder; a different one can be chosen only anew through the prompt).
- `plan 053` (`opensa-main/docs/plans/053-asset-local-loader.md`, Step 7 "TEMPORARY") was not edited: the file is outside
  my zone. A "superseded by catalog loader" note is needed.

## What is needed from the coordinator for a real check

1. Run the production build and pick the folder `GTA San Andreas/` (Chromium, `--mute-audio`).
2. After loading, in the page console: `window.__opensaAssets.snapshot()` and look at `timings`,
   `local.stats`, `local.coverage` (`peds.missing`, `vehicles.missing`, `missingRecommended` must be empty
   for a full install, except `unsupported`).
3. Connect to an SA-MP server, change the skin to 0, 66, 300, 311 and spawn 400 and 411 (check that
   `fs.ensure` pulled them in: `local.stats.filesRead` grows, no `not in the local install catalog` errors).
4. Run `npx playwright test e2e/asset-local-loader.spec.ts`.
5. For the negative: pick a folder without `SAMP/` (a warning about skins 300–311 is expected) and without `data/peds.ide`
   (a load error with a list of what is missing is expected).

## Files

- `opensa-main/packages/loaders/src/asset-local-loader/`: `asset-local-loader.ts` (rewritten), `build-vfs.ts`
  (catalog), `install-report.ts` (new), `read-budget.ts` (new), `install-source.ts` (whitelist + addon/player/cutscene),
  `img-reader.ts` (+`sizeOf`), `index.ts`, `test-utils.ts` (shared fakes) and tests.
- `opensa-main/packages/loaders/src/index.ts` (exports, comments), `opensa-main/apps/web/src/ui/shell/use-asset-boot.ts`
  (diagnostics), `opensa-main/apps/web/src/game-config.tsx` (comments only), `opensa-main/e2e/asset-local-loader.spec.ts`.
