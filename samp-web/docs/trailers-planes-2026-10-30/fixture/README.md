# Fixture change: /trailerfree, /trailercheck, /airfield (2026-10-30)

Approval: the user asked (2026-10-30) to take trailer hitching and plane flight into work knowing both need new fixture
commands; that is the approval for this MINIMAL change under the established discipline
(tuning precedent, historical report `tuning-visual-2026-10-30` removed from the repository,
[take-damage precedent](../../NATIVE_EVIDENCE.md#melee-victim-native-2026-10-27)).
`omp-server/config.json` is unchanged. The docker `omp-server` was NOT restarted and no server was run; the parent restarts it.

## Hashes (SHA-256)

| file | before | after |
|---|---|---|
| `omp-server/gamemodes/derby.pwn` | `48dc2dc05f869e4b520b6fe6c26f16776d9a6a5fbdbdc04ab27cd20b762397b0` | `27813aa578c83c0c7dfcdfe6f4bcd28818c72ba89f6df3514c3cb8c48fc8498d` |
| `omp-server/gamemodes/derby.amx` | `76c4becc53fe469cce903b6f94b52c07628e7f90f8859c37b56fe3c267f29f59` | `4b68ce4584a85ccbcaff67b737cfa551f5a2068a22185307bdf0070fc6576481` |
| `omp-server/config.json` | `972b949dd973a541121211206f4ace03fcc6a0c2545e087c16f58186fc4a6305` | unchanged |

`before/` and `after/` hold copies of all three plus `SHA256SUMS.txt`; [derby.pwn.diff](derby.pwn.diff) is the exact
unified diff (56 added lines, no line removed, inserted before the `/actorpos` branch, no existing command touched).

## Commands (each prints an `[rpc] ...` oracle line)

* `/trailerfree [403|514|515]` - tow-bar cab (default Linerunner 403, Tanker 514, Roadtrain 515) + trailer 435 (artict1),
  NOT linked (no `AttachTrailerToVehicle`). Both head north (`0.0`) in line at the player's z+0.5: cab at (x+6, y), trailer at
  (x+6, y-16): with the DFF frames the trailer hookup ends 6.3-7.0 m behind the cab tow bar (evidence/hitch-and-runway.txt:
  `misc_a` y -2.882/-3.549/-3.327 vs `hookup` y +6.139 gives an aligned centre distance 9.02/9.69/9.47 m; the 16 m layout
  leaves 6.98/6.31/6.53 m to reverse). Oracle: `[rpc] trailerfree <name> cab=<id> model=<m> trailer=<id> model=435 at x y z cabTrailer=<GetVehicleTrailer>`.
* `/trailercheck <cab id>` - server-side link state: `[rpc] trailercheck <name> cab=<id> trailer=<GetVehicleTrailer> attached=<IsTrailerAttachedToVehicle>`
  (the independent oracle that the driver's 200 `TrailerID` linked the pair).
* `/airfield [model]` - same cleanup as `/vcsetup`, then teleports the player to (1472.4, 1160.0, 10.9) facing east, the south
  end of the Las Venturas airport runway (flat 40 m strip x 1457.4..1497.4, y 1143..1656, surface z about 9.9; see
  evidence), and for model 400-611 creates that vehicle unoccupied at (1477.4, 1160.0, 9.9 - wheelZ + 0.4), heading 0 (north),
  stored in `gVcVehicle` (so `/vcclear`, `/vtunecar` replace it); the player is 5 m west of it and walks to the door
  (no `PutPlayerInVehicle`: the stale-vehicle teleport ping-pong documented at `/trailer`). Model 0/no argument teleports only
  (room for `/trailerfree`). Oracle: `[rpc] airfield <name> vehicle=<id> model=<m> at 1477.4 1160.0 <z> heading=0 player=...`.
  `wheelZ` = `GetVehicleModelInfo(model, VEHICLE_MODEL_INFO_WHEELSFRONT)` so every model rests near the surface.

## Compile and install (done)

```sh
docker exec omp-server sh -c 'cd /opt/open.mp/gamemodes && LD_LIBRARY_PATH=/opt/open.mp/qawno /opt/open.mp/qawno/pawncc derby.pwn -o/tmp/derby_trailers_planes.amx'
docker cp omp-server:/tmp/derby_trailers_planes.amx <scratch>/derby_new.amx     # 231187 bytes, no warnings
cp <scratch>/derby_new.amx omp-server/gamemodes/derby.amx                       # only after the TEMP compile succeeded
docker exec omp-server rm /tmp/derby_trailers_planes.amx
```

The compile wrote to a container-side TEMP path, so a failure could not have removed `derby.amx`.
The parent applies it with `docker restart omp-server` when no gate/agent is running.

## Rollback

```sh
cd "/Users/roman/Downloads/SA webasm"
cp samp-web/docs/trailers-planes-2026-10-30/fixture/before/derby.pwn omp-server/gamemodes/derby.pwn
cp samp-web/docs/trailers-planes-2026-10-30/fixture/before/derby.amx omp-server/gamemodes/derby.amx
shasum -a 256 omp-server/gamemodes/derby.pwn omp-server/gamemodes/derby.amx   # 48dc2dc0... / 76c4becc...
docker restart omp-server                                                    # only when no gate is running
```

Pawn quirk found while editing: a failed Python write (latin-1 on an em dash) truncated `derby.pwn` to 0 bytes once; it was
restored byte-exact from `before/` (hash re-verified `48dc2dc0...`) before the real edit (done in bytes mode).
