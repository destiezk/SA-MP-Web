'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PIXEL, angleDiff, assignRoles, brightnessStats, brokenRoles, cropFits, decodedBroken, expectedSprites, gtaToThree, headingOfForward,
  headingToFace, isUpright, lampPixelVerdict, opacityClose, pairFacing, poseSettled, projectView, threeToGta,
} = require('./vehicle-lights-predicates.cjs');

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);

test('headingToFace: negatives and cardinal cases', () => {
  assert.throws(() => headingToFace([1, 2, 3], [1, 2, 9]), /on top/);
  near(headingToFace([0, 0, 0], [0, 10, 0]), 0); // camera north -> forward +Y
  near(headingToFace([0, 0, 0], [-10, 0, 0]), 90); // camera west -> SA angle 90 faces -X
  near(headingToFace([0, 0, 0], [0, -10, 0]), 180);
  near(headingToFace([0, 0, 0], [10, 0, 0]), 270);
  const wrapped = headingToFace([5, 5, 0], [5 + 1e-3, 5 + 10, 0]);
  assert.ok(wrapped >= 0 && wrapped < 360);
});

test('threeToGta maps y-up to z-up', () => {
  assert.deepEqual(threeToGta([1, 2, 3]), [1, -3, 2]);
});

test('projectView: behind the camera is not projected; centre and edges', () => {
  const rect = { height: 800, left: 0, top: 0, width: 1280 };
  assert.equal(projectView([0, 0, 1], 60, rect).inFront, false);
  assert.equal(projectView([0, 0, 0], 60, rect).inFront, false);
  const centre = projectView([0, 0, -5], 60, rect);
  near(centre.px, 640);
  near(centre.py, 400);
  const top = projectView([0, 5 * Math.tan(Math.PI / 6), -5], 60, rect); // exactly the vertical half-fov
  near(top.py, 0, 1e-6);
  const right = projectView([5 * Math.tan(Math.PI / 6) * (1280 / 800), 0, -5], 60, rect);
  near(right.px, 1280, 1e-6);
  const offset = projectView([0, 0, -5], 60, { height: 400, left: 100, top: 50, width: 800 });
  near(offset.px, 500);
  near(offset.py, 250);
});

test('cropFits: edges and non-finite', () => {
  assert.equal(cropFits(NaN, 10, 5, 100, 100), false);
  assert.equal(cropFits(4, 50, 5, 100, 100), false);
  assert.equal(cropFits(5, 5, 5, 100, 100), true);
  assert.equal(cropFits(96, 50, 5, 100, 100), false);
  assert.equal(cropFits(95, 95, 5, 100, 100), true);
});

test('assignRoles: negatives first', () => {
  const expected = { fl: [-1, 2, 0], fr: [1, 2, 0], rl: [-1, -2, 0], rr: [1, -2, 0] };
  const at = (p) => ({ pos: p });
  assert.match(assignRoles([at([1, 2, 0]), at([-1, 2, 0]), at([1, -2, 0])], expected, 0.1).error, /rl lamp/); // missing rear-left
  assert.match(assignRoles([at([1, 2, 0.5]), at([-1, 2, 0]), at([1, -2, 0]), at([-1, -2, 0])], expected, 0.1).error, /fr lamp/);
  assert.match(assignRoles([at([0, 2, 0]), at([1, -2, 0]), at([-1, -2, 0])], { ...expected, fl: [0, 2, 0.01], fr: [0, 2, 0] }, 0.1).error, /two roles/);
  const ok = assignRoles([at([-1, -2, 0]), at([1, 2, 0]), at([1, -2, 0]), at([-1, 2, 0]), at([50, 0, 0])], expected, 0.1);
  assert.deepEqual([ok.roles.fr.index, ok.roles.fl.index, ok.roles.rr.index, ok.roles.rl.index], [1, 3, 2, 0]);
});

test('brightnessStats: empty, flat, red-only pixel counts fully', () => {
  assert.deepEqual(brightnessStats(new Uint8ClampedArray(0), 0, 0), { count: 0, mean: 0, p99: 0 });
  const flat = new Uint8ClampedArray(4 * 4 * 4).fill(100);
  near(brightnessStats(flat, 4, 4).mean, 100, 1e-6);
  const red = new Uint8ClampedArray(10 * 10 * 4);
  red.set([255, 0, 0, 255], 0);
  const stats = brightnessStats(red, 10, 10);
  near(stats.mean, 2.55, 1e-6); // a luma weighting would give 0.54
  near(stats.p99, 255, 1e-6);
});

test('decodedBroken: the wire bits as the SA-MP client packs them', () => {
  assert.deepEqual(decodedBroken(0), { frontLeft: false, frontRight: false, rearLeft: false, rearRight: false });
  assert.deepEqual(decodedBroken(1), { frontLeft: true, frontRight: false, rearLeft: false, rearRight: false });
  assert.deepEqual(decodedBroken(16), { frontLeft: false, frontRight: false, rearLeft: false, rearRight: true });
  assert.deepEqual(decodedBroken(64), { frontLeft: false, frontRight: false, rearLeft: true, rearRight: false });
  assert.deepEqual(decodedBroken(0xaa), decodedBroken(0)); // high bit of each field is not a wire bit
  assert.deepEqual(decodedBroken(0x55), { frontLeft: true, frontRight: true, rearLeft: true, rearRight: true });
});

test('brokenRoles: the rear-right lamp follows the rear-left field (native quirk)', () => {
  assert.deepEqual(brokenRoles(16), { fl: false, fr: false, rl: false, rr: false }); // bit 4 alone changes nothing
  assert.deepEqual(brokenRoles(64), { fl: false, fr: false, rl: true, rr: true });
  assert.deepEqual(brokenRoles(1), { fl: true, fr: false, rl: false, rr: false });
  assert.deepEqual(brokenRoles(4), { fl: false, fr: true, rl: false, rr: false });
  assert.deepEqual(brokenRoles(0), { fl: false, fr: false, rl: false, rr: false });
});

test('gtaToThree inverts threeToGta', () => {
  assert.deepEqual(threeToGta(gtaToThree([1, 2, 3])), [1, 2, 3]);
});

test('pairFacing: camera behind, in front, side and above', () => {
  // car at the origin facing +Z-three is arbitrary; use forward = -Z (three, GTA north), lamps +-1 in x, front z=-2, rear z=+2
  const lamps = { fl: [-1, 0, -2], fr: [1, 0, -2], rl: [-1, 0, 2], rr: [1, 0, 2] };
  const forward = [0, 0, -1];
  const behind = pairFacing(forward, lamps, [0, 3, 12]);
  assert.equal(behind.pair, 'rear');
  assert.ok(behind.rear > 0.8 && behind.front === 0);
  const ahead = pairFacing(forward, lamps, [0, 3, -12]);
  assert.equal(ahead.pair, 'front');
  assert.ok(ahead.front > 0.8 && ahead.rear === 0);
  const side = pairFacing(forward, lamps, [30, 0, 0]);
  assert.ok(side.front < 0.15 && side.rear < 0.15);
  // forward given un-normalised is the same
  assert.deepEqual(pairFacing([0, 0, -5], lamps, [0, 3, 12]), behind);
});

test('expectedSprites: a lamp shows only if intact and in the facing pair', () => {
  const rear64 = expectedSprites(64, 'rear');
  assert.deepEqual([rear64.rl.visible, rear64.rr.visible, rear64.fl.visible, rear64.fr.visible], [false, false, false, false]);
  const rear16 = expectedSprites(16, 'rear');
  assert.deepEqual([rear16.rl.visible, rear16.rr.visible], [true, true]); // quirk
  assert.equal(rear16.rr.broken, false);
  const rear1 = expectedSprites(1, 'rear');
  assert.deepEqual([rear1.rl.visible, rear1.rr.visible, rear1.fl.broken, rear1.fl.visible], [true, true, true, false]);
  const front1 = expectedSprites(1, 'front');
  assert.deepEqual([front1.fl.visible, front1.fr.visible], [false, true]);
  assert.deepEqual(Object.values(expectedSprites(0, 'front')).map((l) => l.visible), [true, true, false, false]);
});

const base = [{ kind: 'base', mean: 10, name: 'b1' }, { kind: 'base', mean: 10.1, name: 'b2' }];
test('lampPixelVerdict: negatives first', () => {
  assert.equal(lampPixelVerdict([base[0]]).ok, false);
  assert.match(lampPixelVerdict([base[0]]).reasons[0], /two baseline/);
  assert.match(lampPixelVerdict([...base, { kind: 'broken', mean: 9.9, name: 'x' }]).reasons.join(), /x: drop/); // nothing dimmed
  assert.match(lampPixelVerdict([...base, { kind: 'broken', mean: 9, name: 'y' }, { kind: 'intact', mean: 7, name: 'z' }]).reasons.join(), /z: intact lamp moved/);
  assert.match(lampPixelVerdict([{ kind: 'base', mean: 10, name: 'b1' }, { kind: 'base', mean: 14, name: 'b2' }, { kind: 'broken', mean: 9, name: 'n' }]).reasons.join(), /n: drop/); // noisy baseline
  assert.match(lampPixelVerdict([...base, { kind: 'broken', mean: 8, name: 'k' }, { kind: 'intact', mean: 8.2, name: 'restored-1' }]).reasons.join(), /restored-1: recovered less/);
  assert.equal(lampPixelVerdict([...base, { kind: 'broken', mean: Number.NaN, name: 'nan' }]).ok, false);
});
test('lampPixelVerdict: positive', () => {
  const ok = lampPixelVerdict([...base, { kind: 'broken', mean: 8, name: 'b' }, { kind: 'intact', mean: 9.9, name: 'restored-1' }, { kind: 'intact', mean: 10.2, name: 'u' }]);
  assert.equal(ok.ok, true, ok.reasons.join());
  assert.ok(PIXEL.cropHalf > 0 && PIXEL.minSceneFade < PIXEL.minPixelFade);
});

test('opacityClose', () => {
  assert.equal(opacityClose(0, 0.5, 0.05), false);
  assert.equal(opacityClose(0.5, 0.52, 0.05), true);
  assert.equal(opacityClose(0.5, 0.6, 0.05), false);
  assert.ok(PIXEL.noiseFactor > 1);
});

test('angleDiff wraps', () => {
  near(angleDiff(10, 350), 20);
  near(angleDiff(350, 10), -20);
  near(angleDiff(180, 0), 180);
  near(angleDiff(0, 0), 0);
});

test('headingOfForward: three.js forward to SA heading (3 = x, y up, z = -north)', () => {
  assert.throws(() => headingOfForward([0, 1, 0]), /vertical/);
  near(headingOfForward([0, 0, -1]), 0); // north
  near(headingOfForward([-1, 0, 0]), 90); // west
  near(headingOfForward([0, 0, 1]), 180);
  near(headingOfForward([1, 0, 0]), 270);
  // consistent with headingToFace: a car at the origin whose forward points at the camera
  const camera = [-10, 4, 0]; // GTA
  const heading = headingToFace([0, 0, 0], camera);
  near(angleDiff(headingOfForward([camera[0], 0, -camera[1]]), heading), 0, 1e-9);
});

test('isUpright: roof, side and level', () => {
  assert.equal(isUpright([0, -1, 0]), false);
  assert.equal(isUpright([1, 0, 0]), false);
  assert.equal(isUpright([0, 0, 0]), false);
  assert.equal(isUpright([0, 1, 0]), true);
  assert.equal(isUpright([0.1, 0.99, 0]), true);
});

test('poseSettled: negatives first', () => {
  const sample = (t, x, heading = 90, up = [0, 1, 0]) => ({ heading, position: [x, 0, 0], t, up });
  assert.equal(poseSettled([sample(0, 0), sample(500, 0)]), false); // too few
  assert.equal(poseSettled([sample(0, 0), sample(500, 0.5), sample(1000, 0.5)]), false); // moved
  assert.equal(poseSettled([sample(0, 0), sample(500, 0.019), sample(1000, 0.038)], { speed: 0.03 }), false); // speed bound
  assert.equal(poseSettled([sample(0, 0), sample(500, 0, 91.5), sample(1000, 0, 91.5)]), false); // turning
  assert.equal(poseSettled([sample(0, 0), sample(500, 0), sample(1000, 0, 90, [1, 0, 0])]), false); // on its side
  assert.equal(poseSettled([sample(0, 0), sample(0, 0), sample(500, 0)]), false); // no elapsed time
  assert.equal(poseSettled([sample(0, 5), sample(500, 0), sample(1000, 0), sample(1500, 0)]), true); // only the tail counts
  assert.equal(poseSettled([sample(0, 0), sample(500, 0.01), sample(1000, 0.015)]), true);
});
