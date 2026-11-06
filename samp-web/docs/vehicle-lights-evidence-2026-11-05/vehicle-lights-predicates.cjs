'use strict';
/** Pure helpers for verify-vehicle-lights-browser.cjs (unit-tested in vehicle-lights-predicates.test.cjs). No I/O. */

/** Pixel thresholds. [JUDGEMENT] not calibrated against a live run: raw per-lamp means are always written to proof.json
 * so a failing run shows how far off they were. Brightness = mean over the crop of the per-pixel max channel (a red rear
 * corona raises R only, so a luma weighting would hide most of it). */
const PIXEL = Object.freeze({
  /** Minimum drop of the crop mean (0..255) when a lamp's corona is hidden. */
  minMeanDrop: 0.6,
  /** The drop must exceed this multiple of the frame-to-frame noise measured on two baseline frames. */
  noiseFactor: 4,
  /** An intact lamp's crop may move at most max(noiseFactor x noise, controlFraction x minMeanDrop). */
  controlFraction: 0.5,
  /** A restored lamp must win back this fraction of its drop. */
  recoverFraction: 0.5,
  /** Half-size of the square crop around a lamp, px. */
  cropHalf: 32,
  /** The facing pair must show at least this fade (dot^2) for the pixel check to be attempted. */
  minPixelFade: 0.1,
  /** ... and at least this for the scene assertions to be possible at all (the lamp system hides below 0.01). */
  minSceneFade: 0.02,
});

/** SetVehicleZAngle degrees (0 = +Y/north, counter-clockwise) that point the car's +Y forward at the camera. */
function headingToFace(carGta, cameraGta) {
  const dx = cameraGta[0] - carGta[0];
  const dy = cameraGta[1] - carGta[1];
  if (Math.hypot(dx, dy) < 1e-6) throw new Error('camera is on top of the vehicle');
  const degrees = (Math.atan2(-dx, dy) * 180) / Math.PI;

  return ((degrees % 360) + 360) % 360;
}

/** three.js (x, y up, z) -> GTA (x, y north, z up). */
function threeToGta(p) {
  return [p[0], -p[2], p[1]];
}

/** View-space point (camera looks down -Z) to pixels on a canvas of the given rect; vertical fov in degrees. */
function projectView(view, fovDegrees, rect) {
  const [vx, vy, vz] = view;
  if (!(vz < 0)) return { inFront: false, px: NaN, py: NaN };
  const tan = Math.tan((fovDegrees * Math.PI) / 360);
  const ndcX = vx / (-vz * tan * (rect.width / rect.height));
  const ndcY = vy / (-vz * tan);

  return {
    inFront: true,
    ndcX,
    ndcY,
    px: rect.left + (ndcX * 0.5 + 0.5) * rect.width,
    py: rect.top + (1 - (ndcY * 0.5 + 0.5)) * rect.height,
  };
}

/** True when a square crop of `half` px around (px, py) lies fully inside the viewport. */
function cropFits(px, py, half, width, height) {
  return Number.isFinite(px) && Number.isFinite(py) && px - half >= 0 && py - half >= 0 && px + half <= width && py + half <= height;
}

/**
 * Role of each candidate sprite by distance to the expected world position of each lamp.
 * `expected` = { fr, fl, rr, rl } (three positions), `sprites` = [{ pos: [x, y, z] }]. Every role needs exactly one
 * sprite within `tolerance` metres and no sprite may serve two roles; otherwise `{ error }`.
 */
function assignRoles(sprites, expected, tolerance) {
  const roles = {};
  const taken = new Set();
  for (const role of ['fr', 'fl', 'rr', 'rl']) {
    const target = expected[role];
    let best = -1;
    let bestDistance = Infinity;
    sprites.forEach((sprite, index) => {
      const distance = Math.hypot(sprite.pos[0] - target[0], sprite.pos[1] - target[1], sprite.pos[2] - target[2]);
      if (distance < bestDistance) { bestDistance = distance; best = index; }
    });
    if (best < 0 || bestDistance > tolerance) return { error: `no corona within ${tolerance} m of the ${role} lamp (best ${bestDistance})` };
    if (taken.has(best)) return { error: `corona ${best} would serve two roles (second: ${role})` };
    taken.add(best);
    roles[role] = { distance: bestDistance, index: best };
  }

  return { roles };
}

/** Brightness statistics of an RGBA crop (per-pixel max channel). Pure; also shipped to the analysis page via Function#toString. */
function brightnessStats(rgba, width, height) {
  const count = width * height;
  const values = new Float64Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const value = Math.max(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    values[i] = value;
    sum += value;
  }
  const sorted = Array.from(values).sort((x, y) => x - y);

  return { count, mean: count ? sum / count : 0, p99: count ? sorted[Math.min(count - 1, Math.floor(count * 0.99))] : 0 };
}

/** The wire byte as the SA-MP client packs it: 2 bits per light, front-left 0, front-right 2, rear-right 4, rear-left 6. */
const bit = (byte, index) => ((byte >> index) & 1) === 1;

/** What `decodeVehicleDamageStatus(...).lightsBroken` must report for a LightStatus byte (low bit of each field). */
function decodedBroken(byte) {
  return { frontLeft: bit(byte, 0), frontRight: bit(byte, 2), rearLeft: bit(byte, 6), rearRight: bit(byte, 4) };
}

/**
 * Which lamp coronas must be dark for a LightStatus byte. [JUDGEMENT] native quirk (evidence README, 0x6E1D56/0x6E1D83):
 * both rear lamps are gated by the rear-LEFT field (bit 6); the rear-right field (bit 4) has no effect.
 */
function brokenRoles(byte) {
  return { fl: bit(byte, 0), fr: bit(byte, 2), rl: bit(byte, 6), rr: bit(byte, 6) };
}

/** three.js (x, y up, z) from GTA (x, y north, z up). */
function gtaToThree(p) {
  return [p[0], p[2], -p[1]];
}

/**
 * Which lamp pair faces the camera, with the lamp system's own fade (max(dot(lampForward, dirToCamera), 0)^2).
 * `lamps` = { fr, fl, rr, rl } world positions (three), `forward` = the model's +Y in world (three), `camera` three.
 */
function pairFacing(forward, lamps, camera) {
  const length = Math.hypot(...forward);
  const f = forward.map((v) => v / length);
  const fade = (role, sign) => {
    const d = [camera[0] - lamps[role][0], camera[1] - lamps[role][1], camera[2] - lamps[role][2]];
    const n = Math.hypot(...d);
    const dot = (sign * (f[0] * d[0] + f[1] * d[1] + f[2] * d[2])) / n;

    return Math.max(dot, 0) ** 2;
  };
  const fades = { fl: fade('fl', 1), fr: fade('fr', 1), rl: fade('rl', -1), rr: fade('rr', -1) };
  const front = (fades.fl + fades.fr) / 2;
  const rear = (fades.rl + fades.rr) / 2;

  return { fades, front, pair: rear > front ? 'rear' : 'front', rear };
}

/**
 * Expected sprite visibility for a LightStatus byte: a lamp shows only if it is not broken AND its pair faces the camera
 * (the lamp system fades the other pair out, which is indistinguishable from a broken lamp in the scene).
 */
function expectedSprites(byte, pair) {
  const broken = brokenRoles(byte);
  const inPair = pair === 'front' ? ['fl', 'fr'] : ['rl', 'rr'];

  return Object.fromEntries(['fr', 'fl', 'rr', 'rl'].map((role) => [role, { broken: broken[role], visible: inPair.includes(role) && !broken[role] }]));
}

/**
 * Pixel verdict for one lamp. `samples` = [{ kind: 'base' | 'broken' | 'intact', mean, name }], at least two 'base'
 * (frame-to-frame noise) and one other. Broken samples must dim by >= max(minMeanDrop, noiseFactor x noise) relative to the
 * base mean; intact samples must stay within max(noiseFactor x noise, controlFraction x minMeanDrop); a sample named
 * `restored*` of a lamp that has a broken sample must win back >= recoverFraction of the smallest drop.
 */
function lampPixelVerdict(samples) {
  const bases = samples.filter((sample) => sample.kind === 'base');
  const reasons = [];
  if (bases.length < 2) return { ok: false, reasons: ['need two baseline samples'] };
  const noise = Math.abs(bases[0].mean - bases[1].mean);
  const base = bases.reduce((sum, sample) => sum + sample.mean, 0) / bases.length;
  const needed = Math.max(PIXEL.minMeanDrop, PIXEL.noiseFactor * noise);
  const tolerance = Math.max(PIXEL.noiseFactor * noise, PIXEL.controlFraction * PIXEL.minMeanDrop);
  const broken = samples.filter((sample) => sample.kind === 'broken');
  const drops = broken.map((sample) => base - sample.mean);
  const smallest = drops.length ? Math.min(...drops) : 0;
  for (const sample of samples) {
    if (sample.kind === 'broken' && !(base - sample.mean >= needed)) reasons.push(`${sample.name}: drop ${(base - sample.mean).toFixed(3)} < ${needed.toFixed(3)}`);
    if (sample.kind === 'intact') {
      const moved = Math.abs(base - sample.mean);
      if (!(moved <= tolerance)) reasons.push(`${sample.name}: intact lamp moved ${moved.toFixed(3)} > ${tolerance.toFixed(3)}`);
      if (broken.length && /^restored/.test(sample.name) && !(sample.mean - Math.min(...broken.map((b) => b.mean)) >= PIXEL.recoverFraction * smallest)) reasons.push(`${sample.name}: recovered less than ${PIXEL.recoverFraction} x drop`);
    }
  }

  return { base, drops, noise, ok: reasons.length === 0, reasons, tolerance };
}

/** Signed difference a - b in degrees, wrapped to (-180, 180]. */
function angleDiff(a, b) {
  let d = (((a - b) % 360) + 360) % 360;
  if (d > 180) d -= 360;

  return d;
}

/** SA heading (degrees, 0 = +Y/north, counter-clockwise) of a three.js (y-up) horizontal-ish forward vector. */
function headingOfForward(forwardThree) {
  const gx = forwardThree[0];
  const gy = -forwardThree[2];
  if (Math.hypot(gx, gy) < 1e-6) throw new Error('forward vector is vertical');

  return (((Math.atan2(-gx, gy) * 180) / Math.PI) % 360 + 360) % 360;
}

/** Upright = the model's +Z (three.js world vector `up`) points up. A car on its side or roof fails. */
function isUpright(upThree) {
  const length = Math.hypot(upThree[0], upThree[1], upThree[2]);

  return length > 0 && upThree[1] / length > 0.95;
}

/**
 * A pose series is settled when its last `count` samples ({ t ms, position, heading, up }) are upright and consecutive samples
 * moved < `position` m, turned < `degrees`, and the implied speed is < `speed` m/s (the 0.15 m/s stationary bound of the
 * moving-driveby harness). Fewer samples than `count` is never settled.
 */
function poseSettled(samples, limits) {
  const { count = 3, degrees = 1, position = 0.02, speed = 0.15 } = limits || {};
  if (samples.length < count) return false;
  const tail = samples.slice(-count);
  if (!tail.every((sample) => isUpright(sample.up))) return false;
  for (let i = 1; i < tail.length; i++) {
    const a = tail[i - 1];
    const b = tail[i];
    const distance = Math.hypot(b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]);
    const seconds = (b.t - a.t) / 1000;
    if (!(seconds > 0) || distance >= position || distance / seconds >= speed || Math.abs(angleDiff(b.heading, a.heading)) >= degrees) return false;
  }

  return true;
}

/** Opacities within a relative tolerance (both strictly positive). */
function opacityClose(a, b, relative) {
  return a > 0 && b > 0 && Math.abs(a - b) <= relative * Math.max(a, b);
}



module.exports = {
  PIXEL, angleDiff, assignRoles, brightnessStats, brokenRoles, cropFits, decodedBroken, expectedSprites, gtaToThree, headingOfForward,
  headingToFace, isUpright, lampPixelVerdict, opacityClose, pairFacing, poseSettled, projectView, threeToGta,
};
