/** Quaternion as [x, y, z, w] — the physics world's `readBody` / `holdBody` layout. */
export type Quat = [number, number, number, number];

const MIN_FORWARD_XY = 1e-3; // below this the forward axis is (nearly) vertical and the heading is undefined

/**
 * SA heading in DEGREES of a body's forward (+Y) axis projected onto the ground plane: 0 = facing +Y,
 * counter-clockwise positive about +Z (the unit of RPC 160 `angle`). Null for a non-finite/zero
 * quaternion or a car standing on its nose/tail.
 */
export function headingOf(q: Quat): null | number {
  const [x, y, z, w] = q;
  const norm = Math.hypot(x, y, z, w);
  if (!Number.isFinite(norm) || norm < 1e-9) {
    return null;
  }
  const [qx, qz, qw] = [x / norm, z / norm, w / norm];
  const qy = y / norm;
  // forward = q * (0, 1, 0)
  const fx = 2 * (qx * qy - qz * qw);
  const fy = 1 - 2 * (qx * qx + qz * qz);
  if (Math.hypot(fx, fy) < MIN_FORWARD_XY) {
    return null;
  }

  return (Math.atan2(-fx, fy) * 180) / Math.PI;
}

/**
 * The orientation that has heading `degrees`, reached by rotating `q` about the WORLD Z axis only
 * (pitch/roll — including a roof-down car — are preserved). Null when the angle is not finite or the
 * current heading is undefined: the caller then leaves the body alone.
 */
export function withHeading(q: Quat, degrees: number): null | Quat {
  const current = headingOf(q);
  if (current === null || !Number.isFinite(degrees)) {
    return null;
  }
  const half = ((degrees - current) * Math.PI) / 360;
  const [sz, cw] = [Math.sin(half), Math.cos(half)];
  const [x, y, z, w] = q;
  const norm = Math.hypot(x, y, z, w);
  const [qx, qy, qz, qw] = [x / norm, y / norm, z / norm, w / norm];

  // (0, 0, sz, cw) * q
  return [cw * qx - sz * qy, cw * qy + sz * qx, cw * qz + sz * qw, cw * qw - sz * qz];
}
