# opensa-main

<a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-2a7ae2" alt="License: AGPL-3.0" /></a>

## About this fork

**This is a fork of a very old OpenSA snapshot — the upstream repository as of 25 June 2026.** The original
project, [OpenSA](https://github.com/AlexSergey/opensa) by [Aleksandrov Sergey](https://github.com/AlexSergey),
is closed and no longer developed; this fork is maintained independently of it.

Added in this fork:

- **Multiplayer** — an SA-MP / open.mp client plugin: remote players and vehicles, sync, dialogs, chat,
  scoreboard, kill feed
- **Server-driven world** — server objects, pickups, checkpoints, gang zones, 3D text labels, attached objects
- **Textdraws** — native fonts, sprites, model previews
- **Weapons** — firearms, melee, drive-by, aim IK, gunfire effects
- **Vehicles** — planes, helicopters, boats, bikes, quads, trains, trailers, tuning
- **Character** — crouching, swimming, falling, parachuting
- **Audio, radar and a native-styled HUD**
- **Original-asset import** — `npm run import:gta` with coverage reports

## OpenSA

An open-source, from-scratch **game engine, built compatible with RenderWare** — the engine behind GTA San
Andreas. Bring your own game files (or a total-conversion mod) and it streams the real world, models and
physics straight into the browser, with no install.

What was inside before the fork: a TypeScript / three.js engine for RenderWare assets (DFF/TXD models, COL
collision, IMG archives, IPL/IDE world streaming) with a Rapier-physics player and vehicles — compatible with
GTA San Andreas and its mods / total conversions. See the [architecture overview](./docs/architecture.md) and
the per-feature reference in [docs/features/](./docs/features/).

> Unofficial, non-commercial fan project. Not affiliated with Rockstar Games or Take-Two.

## Local SA-MP implementation

This fork supplies rendering, physics and UI for the browser SA-MP client.
[Start with the handoff](../samp-web/HANDOFF.md); the single
[readiness document](../samp-web/docs/STATUS.md) records supported behavior,
remaining blockers and next priorities. Comfortable sustained public-server play
is not yet accepted.

The [client README](../samp-web/README.md) covers local setup. Prior local progress
entries are [archived](../samp-web/docs/archive/history/2026-10-21-before-cleanup/OPENSA_README.md);
source snapshots and dated gameplay evidence remain at their existing paths.

For the browser SA-MP client, [the original asset import guide](../samp-web/docs/ASSET_IMPORT_READINESS.md)
documents `npm run import:gta`, coverage reports, the imported-car catalog and loading original files on demand.

## License

Copyright (c) 2026 [Aleksandrov Sergey](https://github.com/AlexSergey)

The OpenSA source code is licensed under the **GNU Affero General Public License v3.0**
(AGPL-3.0). You may use, modify and redistribute it under the terms of that license; if
you run a modified version as a network service, you must offer its source to users. See
[LICENSE](./LICENSE) for the full text.

**This license covers only the original OpenSA code.** GTA San Andreas assets, models,
maps, names and trademarks are the property of Rockstar Games / Take-Two Interactive and
are **not** covered by it or distributed with this project. OpenSA is an unofficial,
non-commercial fan project, not affiliated with Rockstar Games or Take-Two.
