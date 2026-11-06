# Plane observer camera (2026-11-03)

`/planeview` places the observer's camera at (1468, 1470, 27), looking toward the aircraft position observed during the climb in attempt 24 (1483, 1487, 22). It does not move players or change physics. The image must be inspected; these coordinates alone do not prove visibility.

Original and updated Pawn/AMX artifacts and full SHA-256 are retained here. Pawn 3.10.11 compiled the candidate with exit 0 and no warnings to `/tmp/derby_planeview.amx` using `docker exec omp-server sh -c 'cd /opt/open.mp/gamemodes && LD_LIBRARY_PATH=/opt/open.mp/qawno /opt/open.mp/qawno/pawncc derby.pwn -o/tmp/derby_planeview.amx'`. The resulting AMX was installed only after successful compilation.
