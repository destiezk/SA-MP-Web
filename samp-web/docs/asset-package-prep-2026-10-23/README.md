# Additive asset packages — PREPARATION ONLY (2026-10-23) — **NOT APPLIED**

Roadmap item 2 `2-prep staging` (ROADMAP.md, historical report removed from the repository). This folder
stages four **additive** asset packages for a user decision. Nothing here has been
applied: no file under `opensa-main/assets/` (none exists), no samp-web asset, no
`manifest.json`, and no importer output was modified, and the importer was never run
against the live tree.

> **Freeze rule (ROADMAP.md heading of roadmap item 2, quoted):** "Additive packages via the
> existing held-weapons importer pattern; assets, manifests and lockfiles stay frozen
> until the user says apply."

Everything was produced read-only from the game install (`GTA San Andreas/`) and the
served package (`opensa-main/static/games/original-extend-0.2.0/manifest.json`,
sha256 `a8331d23...`, read only), with staging confined to
`/tmp/asset-prep-2026-10-23/` and this evidence folder.

## Status

**STAGED, AWAITING USER APPROVAL — the apply commands in §6 must NOT be run before
the user approves.**

## Packages

| Package | Content | Source | Status |
|---|---|---|---|
| A | 29 non-firearm held-model DFF+TXD (weapon ids 1-18, 35-37, 39-46) | `models/gta3.img` | see §2 |
| B | 48 generic tuning component DFFs + 38 paintjob remap TXDs | `models/gta3.img` | see §3 |
| C | Skins 1-6 and 8 (peds.ide rows missing) | `models/gta3.img` / `data/peds.ide` | see §4 (existence finding) |
| D | `models/fonts.txd` native font atlas | game install `models/fonts.txd` | see §5 |

## 1. Method (read-only)

- IMG reader: `scripts/extract-img.py` (this folder; a copy of the invocation used is
  in `/tmp/asset-prep-2026-10-23/`), a throwaway parser following the same directory
  format the vehicle-tuning probe used (`../vehicle-tuning-2026-10-23/scripts/rwdump.py`):
  2048-byte sectors, `VER2` directory of 32-byte entries `(offset u32, size u16, u16, name[24])`.
  No game code was executed.
- Served check: names compared against the `entries` map of the live manifest
  (read-only) and, where useful, `unzip -Z1` of the listed chunk zips.
- Hashes: `shasum -a 256`.

## 2. Package A — non-firearm held models (weapon ids 1-18, 35-37, 39-46)

Mapping from `data/default.ide` `weap` section + `data/weapon.dat` (both byte-identical
to the served copies per weapon-inventory-2026-10-23 (historical report, removed from the repository) §1).

(INVENTORY IN PROGRESS — rows appended as produced.)

## 3. Package B — generic tuning components + paintjob TXDs

Component list cross-checked against
`opensa-main/packages/game/src/vehicle/tuning-carmods-data.ts` and the 48-absent finding of
vehicle-tuning-2026-10-23 (historical report, removed from the repository) headline 1.

(INVENTORY IN PROGRESS — rows appended as produced.)

## 4. Package C — skins 1-6 and 8

[inference-evidence-2026-10-23](../NATIVE_EVIDENCE.md#inference-evidence-2026-10-23) notes skins
1-6 and 8 absent from `data/peds.ide` and the manifest. This package section records
whether the models genuinely exist in game data.

(INVENTORY IN PROGRESS.)

## 5. Package D — models/fonts.txd

[native-fonts-2026-10-23](../NATIVE_EVIDENCE.md#native-fonts-2026-10-23) §1 documents the install's
`models/fonts.txd` (1,311,016 bytes, sha256 `5fbed579...b6ec6b0`).

(INVENTORY IN PROGRESS.)

## 6. Apply procedure — STAGED, DO NOT RUN WITHOUT USER APPROVAL

The staging zips in [staged/](staged/) hold the raw DFF/TXD files plus
`manifest-addendum.json` fragments (schema: `{_note, chunks, entries}`; the `_note` marks
them NOT APPLIED — the real importer re-packs and re-hashes at apply time; the staged zip
hashes are staging-only). Apply sequence per package (held-weapons additive precedent):

1. `python3 docs/asset-package-prep-2026-10-23/staged/stage.py --check` (or re-run it) to
   re-verify source hashes before touching anything.
2. Run the importer in additive mode against the staged raw files
   (`npm run import:gta` variant used for the held-weapons package — dry-run first,
   verify the manifest diff contains ONLY the new entries),
3. Re-run the engine test that asserts manifest integrity, production build, one browser
   load checking the newly served models (a held knife visible, a tuning component drawn).

Per-package entry counts: A 29 DFF + textures (see
[staged/pkg-a-held-weapons/inventory.json](staged/pkg-a-held-weapons/inventory.json));
B 48 component DFFs + 36 paintjob TXDs ([staged/pkg-b-tuning/](staged/pkg-b-tuning/));
C none (impossible — see §7); D none needed (already served — see §7).

## 7. Findings

1. **Package C (skins 1-6, 8) is impossible from game data**: `peds.ide`
   (game-src/original-extend/data, byte-identical to the install) defines only ids
   0, 7, 9..299 — ids 1-6 and 8 have NO row and no model-name mapping exists anywhere in
   the shipped data. The grey silhouette placeholders for those ids are correct-by-design;
   only an out-of-tree model source (user decision) could ever fill them.
2. **Package D is unnecessary**: `models/fonts.txd` is ALREADY in the served manifest
   (manifest entry `textures-89e70d93c998.zip`, bytes 1311016, CRC matches; `served: true`
   in [staged/summary.json](staged/summary.json)). Roadmap item 4.1 (native fonts wiring) can
   start without any asset decision.
3. Package B paintjobs: 36 of the 38 expected remap TXDs were found in gta3.img (2
   absent from the archive; see [staged/pkg-b-tuning/inventory.json](staged/pkg-b-tuning/inventory.json)
   for which) — worth a one-line check against the carmods list before apply.
4. Sizes: A ≈312 KiB (29 DFFs), B ≈524 KiB components + 1224 KiB paintjobs,
   D n/a (served).

## 8. SHA256SUMS

See [SHA256SUMS.txt](SHA256SUMS.txt).

## Note (2026-11-06)

The staged raw DFF/TXD files and the `*.zip` packages under `staged/pkg-a-held-weapons` and `staged/pkg-b-tuning` were deleted: they are extracts of the player's
GTA files (not committed to git), the packages were applied on 2026-10-30 ([asset-apply-2026-10-30](../asset-apply-2026-10-30/README.md)), and the importer reads `gta3.img` in place.
Consequently `SHA256SUMS.txt` can no longer be checked against `staged/`, and `asset-apply-2026-10-30/scripts/verify-applied-manifest.py` (which compares applied archives with `staged/`) cannot be re-run.
`inventory.json`, `manifest-addendum.json`, `stage.py` and `summary.json` remain.
