'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { require: tsxRequire } = require('tsx/cjs/api');
const { initRapier } = tsxRequire('../../opensa-main/packages/game/src/physics/rapier.ts', __filename);
const { assertOfflineJump, assertCeiling, assertGravityWitness, assertMomentumTransition, assertNative, assertScriptFrozen, assertSupported, assertTrajectory, nativeRows } = require('./verify-character-gravity-predicates.cjs');
const clone = (value) => structuredClone(value);
async function scene(wire = .008, actualAcceleration = -9.81 * wire / .008, initialZ = 30, ceiling = false) {
  const R = await initRapier(), world = new R.World({ x: 0, y: 0, z: actualAcceleration }); world.timestep = 1 / 60;
  const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0, initialZ).setCanSleep(false));
  world.createCollider(R.ColliderDesc.capsule(.6, .3).setRotation({ x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }), body);
  let floorBody, ceilingBody;
  if (ceiling) {
    floorBody = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 0, -.5)); world.createCollider(R.ColliderDesc.cuboid(10, 10, .5), floorBody);
    ceilingBody = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 0, 5.5)); world.createCollider(R.ColliderDesc.cuboid(10, 10, .5), ceilingBody);
  }
  let frames = 0;
  const read = () => { const p = body.translation(), v = body.linvel(); return { atMs: frames * 1000 / 60, simulationSeconds: frames / 60,
    character: { bodyPosition: [p.x, p.y, p.z], bodyVelocity: [v.x, v.y, v.z], halfExtents: [.3, .3, .9], grounded: false },
    gravity: { wire, accelerationZ: -9.81 * wire / .008 }, receivedGravity: wire,
    controlsEnabled: true, enter: { busy: false }, twin: null, input: { available: true, focused: true, hidden: false }, wire: { keys: 0, upDown: 0, leftRight: 0 } }; };
  const step = (count = 1) => { for (let i = 0; i < count; i++) { world.step(); frames++; } };
  const trace = (count = 60, sampleEvery = 3) => { const rows = [read()]; for (let i = 0; i < count; i++) { step(); if ((i + 1) % sampleEvery === 0) rows.push(read()); } return rows; };
  const setGravity = (value) => { wire = value; world.gravity = { x: 0, y: 0, z: -9.81 * value / .008 }; };
  return { body, ceilingBody, floorBody, free: () => world.free(), read, setGravity, step, trace, world };
}
async function characterCeiling() {
  const { PhysicsWorld } = tsxRequire('../../opensa-main/packages/game/src/physics/physics-world.ts', __filename);
  const { CharacterControllerSystem } = tsxRequire('../../opensa-main/packages/game/src/character/character-controller.system.ts', __filename);
  const { createEcsWorld } = tsxRequire('../../opensa-main/packages/game/src/ecs/world.ts', __filename);
  const { PlayerControlled, RigidBody, Transform, Velocity } = tsxRequire('../../opensa-main/packages/game/src/ecs/components.ts', __filename);
  const { addEntity, addComponent } = require('../../opensa-main/node_modules/bitecs');
  const { PerspectiveCamera } = require('../../opensa-main/node_modules/three');
  const physics = new PhysicsWorld(await initRapier());
  const floorBody = physics.createStaticBox([0, 0, -.5], [10, 10, .5]);
  const ceilingBody = physics.createStaticBox([0, 0, 5.5], [10, 10, .5]);
  const capsule = physics.createKinematicCapsule([0, 0, 1.2], .3, .6), world = createEcsWorld(), eid = addEntity(world);
  for (const c of [PlayerControlled, RigidBody, Transform, Velocity]) addComponent(world, eid, c);
  RigidBody.handle[eid] = capsule.body; RigidBody.collider[eid] = capsule.collider;
  Velocity.x[eid] = 0; Velocity.y[eid] = 0; Velocity.z[eid] = 0; Velocity.grounded[eid] = 0;
  const config = { gameState: 'play', movement: { accel: 20, airControl: .3, deceleration: 25, jumpSpeed: 6, runSpeed: 10, walkSpeed: 3 } };
  let jump = false;
  const input = { isActive: (action) => jump && action === 'jump', move: () => ({ x: 0, y: 0 }), consumeLook: () => ({ x: 0, y: 0 }), consumeZoom: () => 0 };
  const controller = new CharacterControllerSystem(world, physics, input, config, physics.createCharacterController(), new PerspectiveCamera());
  let wire = -.004, frame = 0, controls = true; controller.configureControlPermission(() => controls); controller.configureGravity(() => -9.81 * wire / .008); physics.step(1 / 60);
  const read = () => ({ atMs: frame * 1000 / 60, simulationSeconds: frame / 60, character: { bodyPosition: physics.readBody(capsule.body).position,
    bodyVelocity: physics.getLinvel(capsule.body), halfExtents: [.3, .3, .9], grounded: !!Velocity.grounded[eid] },
    gravity: { wire, accelerationZ: -9.81 * wire / .008 }, receivedGravity: wire, controlsEnabled: controls,
    enter: { busy: false }, twin: null, input: { available: true, focused: true, hidden: false }, wire: { keys: 0, upDown: 0, leftRight: 0 } });
  const step = (count) => { for (let i = 0; i < count; i++) { controller.fixedUpdate(1 / 60); physics.step(1 / 60); frame++; } };
  const trace = (count) => { const rows = [read()]; for (let i = 0; i < count; i++) { step(1); if ((i + 1) % 3 === 0) rows.push(read()); } return rows; };
  return { read, step, trace, setJump: (value) => { jump = value; }, physics, playerBody: capsule.body, floorBody, ceilingBody, setGravity: (g) => { wire = g; }, freeze: () => { controls = false; }, free: () => physics.dispose() };
}
function nativeFixture(rows) {
  const before = rows[5], after = rows[8], sampled = rows[6];
  const row = { playerId: 4, tag: 'low', gravity: .004, state: 1, interior: 0, controllable: true,
    position: sampled.character.bodyPosition, velocity: sampled.character.bodyVelocity.map((v) => v / 50), keys: 0, upDown: 0, leftRight: 0 };
  return { row, expected: { playerId: 4, wire: .004, before, after } };
}
describe('prepared character gravity verifier decisions (offline, no sockets)', () => {
  describe('negative cases', () => {
    it('rejects unchanged default physics mislabeled as half/zero/inverted server gravity', async () => {
      for (const wire of [.004, 0, -.004]) { const s = await scene(wire, -9.81);
        try { assert.throws(() => assertTrajectory(s.trace(), { wire })); } finally { s.free(); } }
    });
    it('rejects stationary physics as a normal fall and a grounded sample as airborne', async () => {
      const s = await scene(.008, 0);
      try { const rows = s.trace(); assert.throws(() => assertTrajectory(rows, { wire: .008 })); rows[4].character.grounded = true; assert.throws(() => assertTrajectory(rows, { wire: .008 })); }
      finally { s.free(); }
    });
    it('rejects fabricated displacement, velocity resets and missing/sparse clocks', async () => {
      const s = await scene();
      try { const rows = s.trace(), moved = clone(rows), reset = clone(rows), stale = clone(rows);
        for (const row of moved.slice(8)) row.character.bodyPosition[2] += 2;
        for (const row of reset.slice(8)) row.character.bodyVelocity[2] = 0;
        stale[5].atMs = stale[4].atMs;
        const silent = clone(rows); for (const row of silent) row.simulationSeconds = 0;
        for (const bad of [moved, reset, stale, silent, rows.slice(0, 9), rows.filter((_, i) => i % 8 === 0)]) assert.throws(() => assertTrajectory(bad, { wire: .008 }));
      } finally { s.free(); }
    });
    it('rejects unavailable/hidden/unfocused input and incorrect gravity ownership', async () => {
      const s = await scene(.004);
      try { const row = s.read();
        for (const patch of [{ input: { available: false, focused: true, hidden: false } }, { input: { available: true, focused: false, hidden: false } },
          { input: { available: true, focused: true, hidden: true } }, { receivedGravity: null },
          { gravity: { wire: .004, accelerationZ: -20 } }, { gravity: { wire: null, accelerationZ: -4.905 } }])
          assert.throws(() => assertGravityWitness({ ...row, ...patch }, .004));
      } finally { s.free(); }
    });
    it('rejects reset/teleport at a midair receipt instead of claiming momentum continuity', async () => {
      const s = await scene();
      try { s.step(40); const before = s.read(); s.step(); const middle = s.read();
        const event = { kind: 'gravity', gravity: 0, atMs: middle.atMs, simulationSeconds: middle.simulationSeconds, velocity: middle.character.bodyVelocity, position: middle.character.bodyPosition };
        s.setGravity(0); s.step(); const after = s.read();
        assert.throws(() => assertMomentumTransition(before, { ...event, velocity: [0, 0, 0] }, after, 0));
        const teleported = clone(after); teleported.character.bodyPosition[2] += 3; assert.throws(() => assertMomentumTransition(before, event, teleported, 0));
      } finally { s.free(); }
    });
    it('rejects wrong/missing native gravity, authority, keys and missing50Hz conversion', async () => {
      const s = await scene(.004);
      try { const f = nativeFixture(s.trace());
        for (const patch of [{ gravity: .008 }, { state: 2 }, { playerId: 5 }, { keys: 8 }, { controllable: false },
          { velocity: f.row.velocity.map((v) => v * 50) }, { position: [0, 0, 0] }]) assert.throws(() => assertNative({ ...f.row, ...patch }, f.expected));
        assert.throws(() => assertNative(null, f.expected));
      } finally { s.free(); }
    });
    it('does not permit frozen displacement or conflate RPC15 with input unavailability', async () => {
      const s = await scene(.004);
      try { const rows = s.trace(); for (const row of rows) row.controlsEnabled = false; assert.throws(() => assertScriptFrozen(rows, .004)); }
      finally { s.free(); }
    });
    it('rejects missing support and an invented/penetrated ceiling', async () => {
      const s = await scene(-.004);
      try { const rows = s.trace(132), end = rows.at(-1);
        assert.throws(() => assertSupported({ ...end, character: { ...end.character, grounded: true }, floor: null }));
        assert.throws(() => assertCeiling(rows, null)); assert.throws(() => assertCeiling(rows, { body: 4, point: [0, 0, 32] }));
      } finally { s.free(); }
    });
  });
  describe('positive cases', () => {
    it('fits actual Rapier default/half/zero/inverted acceleration', async () => {
      for (const wire of [.008, .004, 0, -.004]) { const s = await scene(wire);
        try { const verdict = assertTrajectory(s.trace(), { wire }); assert.ok(Math.abs(verdict.acceleration - verdict.expected) < .001); } finally { s.free(); } }
    });
    it('accepts nonuniform real sampling without assuming exact timer cadence', async () => {
      const s = await scene(.004);
      try { const rows = [s.read()]; for (let i = 0; i < 15; i++) { s.step(i % 2 ? 5 : 3); rows.push(s.read()); }
        rows.forEach((row, index) => { row.atMs += index * 13; });
        assertTrajectory(rows, { wire: .004 }); } finally { s.free(); }
    });
    it('preserves measured actual midair velocity across a gravity-only change', async () => {
      const s = await scene();
      try { s.step(40); const before = s.read(); s.step(); const middle = s.read();
        const event = { kind: 'gravity', gravity: 0, atMs: middle.atMs, simulationSeconds: middle.simulationSeconds, velocity: middle.character.bodyVelocity, position: middle.character.bodyPosition };
        s.setGravity(0); s.step(); assertMomentumTransition(before, event, s.read(), 0); assertTrajectory(s.trace(), { wire: 0 });
      } finally { s.free(); }
    });
    it('accepts actual kinematic character/controller floor support and inverted ceiling stopping', async () => {
      const s = await characterCeiling();
      try { const rows = s.trace(132); assertCeiling(rows, { body: s.ceilingBody, point: [0, 0, 5] });
        s.setGravity(.008); s.step(180); const supported = s.read();
        // Actual query excludes only this capsule and must identify the real floor body.
        supported.floor = s.physics.raycast(supported.character.bodyPosition, [0, 0, -1], 5, s.playerBody);
        assert.equal(supported.floor.body, s.floorBody); assertSupported(supported);
      } finally { s.free(); }
    });
    it('compares native raw velocity/gravity with actual physical states', async () => {
      const s = await scene(.004);
      try { const f = nativeFixture(s.trace()); assertNative(f.row, f.expected);
        const text = `[gproofcheck] player=4 tag=low gravity=0.00400000 state=1 interior=0 controllable=1 pos=${f.row.position.join(',')} velocity=${f.row.velocity.join(',')} keys=0 ud=0 lr=0`;
        assertNative(nativeRows(text)[0], f.expected);
      } finally { s.free(); }
    });
    it('preserves the actual character control-permission physical freeze while gravity policy changes', async () => {
      const s = await characterCeiling();
      try { s.step(10); s.freeze(); s.setGravity(.004); s.step(2); assertScriptFrozen(s.trace(60), .004); }
      finally { s.free(); }
    });
    it('requires offline null ownership with restored default physical acceleration', async () => {
      const s = await scene(.008);
      try { const rows = s.trace(); for (const row of rows) { row.gravity.wire = null; row.receivedGravity = 0; } assertTrajectory(rows, { wire: null, offline: true }); }
      finally { s.free(); }
    });
  });
});

async function offlineJumpFixture() {
  const scene = await characterCeiling();
  scene.setGravity(.008); scene.step(180); scene.setJump(true); scene.step(1); scene.setJump(false);
  const rows = scene.trace(90), settled = scene.read();
  settled.floor = scene.physics.raycast(settled.character.bodyPosition, [0, 0, -1], 5, scene.playerBody);
  for (const row of [...rows, settled]) row.gravity.wire = null;
  return { scene, rows, settled };
}
describe('offline jump initial-flight and real landing contract', () => {
  it('rejects a grounded gap/re-entry instead of filtering it out, and missing landing', async () => {
    const { scene, rows, settled } = await offlineJumpFixture();
    try {
      const gap = clone(rows); gap[11].character.grounded = true;
      assert.throws(() => assertOfflineJump(gap, settled), /Grounded gap\/re-entry/);
      const missing = clone(rows); for (const row of missing) row.character.grounded = false;
      assert.throws(() => assertOfflineJump(missing, settled), /landing tail/);
      const unstable = clone(settled); unstable.character.bodyVelocity[2] = .5;
      assert.throws(() => assertOfflineJump(rows, unstable), /settle vertically/);
    } finally { scene.free(); }
  });
  it('fits the actual character initial flight and accepts actual supported settled landing', async () => {
    const { scene, rows, settled } = await offlineJumpFixture();
    try {
      const result = assertOfflineJump(rows, settled);
      assert.ok(result.trajectory.duration >= .5 && result.airborneSamples >= 10 && result.landingSamples > 0);
      assert.ok(Math.abs(result.trajectory.acceleration + 9.81) < .01);
    } finally { scene.free(); }
  });
});
