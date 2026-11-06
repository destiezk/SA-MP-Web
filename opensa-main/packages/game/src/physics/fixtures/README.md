# Retired-world collision-index regression

`retired-capsule-rapier0193.bin.gz` is a gzip-compressed Rapier 0.19.3 world
snapshot containing exactly one kinematic character body and one capsule
collider. It contains no authored map/object collision shapes, textures or models.
Its stale internal broad-phase tree reproduces the startup crash after native
world retirement: six idle steps succeed, but inserting ordinary cuboids makes
the next step panic with `key not present`.

The first browser stack was captured in the sibling client's
`docs/falling-2026-10-20/diagnostics/bootstrap-prestep/`. Its last pre-step snapshot
was reduced by removing the five non-character bodies, stepping six times and
serializing again. Gzip uses `mtime=0`. The resulting raw snapshot is 88,319 bytes;
the compressed fixture is 7,556 bytes. The retained physics shape is checked by
the regression before use. Old BVH metadata remains intentionally, since that is
the defect being exercised.

SHA-256:

- Raw snapshot: `cea7bbdf07e0ae8a0f6be504346595c10c86e01e05a1fe0d0719ab8be8a8774e`
- Gzip fixture: `e1338b57e0853afb47bbcae781379e665d8cbd8f0927895d3daa9943248a2247`
- Installed Rapier WASM: `1ce1c8c4036b4dcd3bde86c6efdb0f270cf5e274979b1de6ab8052947ef166c5`

The WASM call at `0x5a741` passes message address `1093288` and source-location
address `1093816`. Decoding its data segments identifies
`parry3d-0.25.3/src/partitioning/bvh/bvh_insert.rs:314:43` and the message
`key not present`. This is a stale collision-index insertion failure; all body
and collider values in the captured eight-frame history were finite.

Run from `opensa-main`:

```sh
node node_modules/vitest/vitest.mjs run packages/game/src/physics/retired-collision-index.test.ts
```

The negative test deliberately traps an isolated restored world and abandons it,
because a Rust panic poisons its outstanding borrow. The positive test repairs a
separate restored world and checks ordinary cuboid insertion plus physical rays.
Production resets only at retirement to zero bodies or the sole registered
character capsule. Raw index ownership transfers preserve the existing Rapier
wrapper identities held by character/vehicle controllers.
