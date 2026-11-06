> Reference, checked 2026-11-05: the only description of the `import:gta` commands, additive packages and asset-loading limits; readiness status is not tracked here, see [STATUS.md](STATUS.md). Sections dated 2026-10-20/30 are historical.

# Original GTA asset import and client demand loading

The browser uses original GTA assets through the existing RenderWare parsers. The import command builds packages, resolves native and SA-MP dependencies, adds a file range index, and writes JSON plus Markdown coverage reports.

## One command

From `opensa-main/`:

```sh
npm run import:gta -- --source "/path/to/GTA San Andreas" --addon-dir "/path/to/SAMP"
```

The default source is `game-src/original-extend`; the supported profile is `samp`. Native source files are read in place. Existing content-hashed ZIPs are preserved. Only supported asset directories and the FEET/GENRL/PAIN_A sound banks enter the build; root executables, plugins and radio are excluded. This is an asset/data importer, not a converter for native executable behavior.

For packages already built, generate the index and audit without recompressing assets:

```sh
npm run import:gta -- --audit-only --report /tmp/samp-import-coverage.json
```

Outputs default to `static/games/original-extend-0.2.0/`: `manifest.json`, content-hashed ZIPs, `import-coverage.json` and `import-coverage.md`. `--report` changes the report destination. `--help` lists options. Reports cannot overwrite the native source, manifest or ZIPs. The manifest is updated atomically after its ZIP directory index is built.

## What the report means

- **Packed:** source dependency names and uncompressed sizes match ZIP directories.
- **Dependencies available:** a loader can attempt the asset; successful parsing is not implied.
- **Runtime connected:** a production loader or settings consumer exists, with capability limits listed.
- **Browser verified:** a named sample has explicit evidence tied to the current manifest SHA-256. Other models never inherit that result.

Each row identifies its native ID, model, texture dependencies, package chunks, missing files, exclusions and runtime limitations. The report also checks vehicle definitions, handling, colours, weapons, weather and other settings consumers. Missing-source exclusions remain explicit rather than receiving invented aliases.

Optional `--browser-evidence PATH` accepts the schema emitted by the browser proof scripts. The evidence must identify this exact manifest and existing evidence artifacts. Package availability alone produces zero browser-verified claims.

## Browser behavior

Indexed packs load metadata and authored collision libraries first. World preparation fetches the required destination models before synchronous collision/breakable classification. Character physics starts only after the actual spawn-cell collision is installed. Empty native collision remains empty; no ground plane or altitude clamp is added.

The adapter requests nearby HD/LOD models, texture ancestors, procedural clutter, animations, peds, fixed-outfit CJ, server objects/materials, radar dictionaries and vehicle assets before parsing them. Sound-bank reads are asynchronous. Catalog names remain discoverable without making every file resident. Native bike, swim and firearm IFP banks are requested through this same source. Shared water rendering/physics consumes imported amplitudes/weather; imported weapon skill rows feed selected runtime profiles. These controllers remain explicit adaptations; imported data does not supply missing native executable tasks.

`F2 → Vehicles` lists imported definitions with available models/textures and implemented controller kinds: cars, motorcycles/bicycles and boats. Search uses metadata. Spawn shows loading or transfer errors and supports retry. The existing car controller consumes authored COL, wheel/seat data, car colours and selected handling fields. Multiplayer vehicle IDs continue through the same adapter.

Single HTTP ranges fetch compressed ZIP members. Compressed size, decoded size and CRC32 are checked before publication/cache. Requests share a bounded queue and deduplicate overlapping demand. Cached compressed entries survive reloads; corrupt cache entries are evicted. Hosts returning HTTP 200 fall back to whole-chunk loading and expose that in counters. Efficient sparse transfer requires HTTP 206 range support; the local asset server exposes Content-Range through CORS.

Legacy manifests and the local folder loader keep their existing eager path. Requested VFS bytes remain resident: eviction, memory budgets and background prefetch are follow-up work. Whole metadata/collision libraries are still prepared up front; this is not a complete geographical archive streamer.

## Additive held-firearm profile — 2026-10-20

Fourteen original firearm DFFs (IDs22–34 and38) were absent from prior packages;
their14 TXDs were already present. From `opensa-main/`, add only these models:

```sh
node --import tsx scripts/build-game.ts --game original-extend --held-weapons-only
```

An existing manifest is required. The builder retains previous chunk references
and validates the complete candidate index before atomic publication. Native IFP
banks remain indexed. All46 old ZIPs are unchanged; one196,735-byte ZIP adds
475,136 raw DFF bytes. The result has47 retained ZIP files/40 active references.
All14 source/packed model pairs and TXDs match native `gta3.img`; real adapter
geometry/hierarchy/resource probes pass. The additive rerun writes zero new files.
Normal preserved builds now retain prior manifest references too.

Local/remote hand attachment, twin-pistol presentation and bounded aim IK are
connected; browser acceptance covers pistol/M4/pump rather than every imported
model. Contract (historical report `HELD_WEAPONS_READINESS`, removed from the repository),
asset report and browser evidence (historical report `held-weapons-ik-2026-10-20`, removed from the repository).

## Additive packages — 2026-10-30

Same additive path, two more profiles (explicit name lists in `scripts/game-build/additive-package-profile.ts`):

```sh
node --import tsx scripts/build-game.ts --game original-extend --additive-package held-models   # 29 non-firearm DFFs
node --import tsx scripts/build-game.ts --game original-extend --additive-package tuning        # 48 components + 36 paintjob TXDs
```

Add `--dry-run` to list planned/new files without writing. Applied 2026-10-30: manifest 20,582 → 20,695 entries, three
new ZIPs, every old ZIP unchanged ([report, hashes, rollback](asset-apply-2026-10-30/README.md)). Served is not rendered:
the non-firearm held models still need engine wiring.

## Capability limits

All 212 native vehicle asset definitions are packed. Generic cars, two-wheel balance and force-based boat buoyancy now connect to native settings. Aircraft, quads, trailers and trains still need specialized simulation. Selected bike/boat acceptance and limits are recorded in VEHICLE_READINESS (historical report, removed from the repository). Native handling parity is not established. Pickup diamonds remain an explicit report gap. Fourteen native held firearm models are now connected with bounded aiming IK; full native tasks/effects and all-model browser parity remain partial. Full CJ clothing/body variation and executable gameplay logic are separate implementation work.

Acceptance evidence, repeatable commands and validation results are recorded in the import evidence directory (historical report `import-assets-2026-10-19`, removed from the repository).
