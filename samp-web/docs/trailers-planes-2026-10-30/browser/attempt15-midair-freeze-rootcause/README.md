# attempt15 — freeze probes (corrected evidence review, 2026-11-02)

Two probe runs were archived here. They establish low-speed immobilisation, but
do **not** establish a mid-air gravity defect or a shared cause.

- `run1-bleed/proof-bleed.json`: the recorded `climbTop` is at z=11.06 with zero
  velocity and wheel contacts, and remains there throughout the subsequent
  samples, even with throttle. The `P3-bleed-end.png` screenshot shows the
  aircraft on the street with its nose against a fence; this does not prove it
  was airborne. The prior description of this run as a successful takeoff,
  climb and mid-air bleed was incorrect.
- `run2-inspect/proof-inspect.json`: the plane is at z=11.334, speed about
  0.12–0.15 m/s and **four** reported wheel contacts during the throttle hold.
  A downward ray at the origin starts inside a surface (`toi=0`); its reported
  hull-rest height is −0.5 m. Screenshots show the tilted plane against a wall.
  This supports investigating a contact/geometry jam, not a zero-contact
  mid-air hover. The earlier claim of zero contacts and exact zero velocity was
  inconsistent with the saved proof.

## Integration and thrust claims corrected

`PhysicsWorld.step` invokes `PlaneDynamics.step` **before** `world.step`, not
after it. `setLinvel` therefore does not by itself demonstrate that Rapier's
gravity is erased: the physics step follows the write. `flyPlane` omits a
gravity term because the body carries a gravity scale. Adding another gravity
term without a measured deficit risks applying it twice. At near-zero positive
forward speed, the RUSTLER `thrustFallOff=0.3` gives approximately
`1 - 0.3² × 0.65 = 0.9415`, not zero; at non-positive forward speed that falloff
branch is skipped. The prior explanation that thrust vanishes near zero was
incorrect.

## Next diagnostic

First reproduce a purported mid-air freeze and record the actual body pose,
linear/angular velocity, wheel contacts, dynamics snapshot (pilot, controls,
flight model), `externallyDriven`, and surface distance at each sample. Also
record whether simulation steps advance and whether the chassis has active
contacts: wheel contact count alone is not a chassis-contact test. Compare a
free airborne, initially stationary plane with pilot on and off in a controlled
Rapier test (same `plane.step → world.step` order), then compare pre/post-step
velocity and position in the reproduction. A separate ground reproduction
should identify actual wall/hull contacts and whether collision geometry traps
the plane before changing flight dynamics. Only select a fix after the failing
path is measured; preserve screenshots, source hashes and failed attempts.
