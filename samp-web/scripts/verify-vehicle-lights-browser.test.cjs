/** Offline predicate/actual Three scene-shape regressions. No browser, socket,
 * server, native result or pixel acceptance is claimed here.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Group, Mesh, MeshStandardMaterial, BoxGeometry, Sprite, SpriteMaterial, PerspectiveCamera } = require('../../opensa-main/node_modules/three');
const { assertFrontView, assertInFrame, assertInput, nativeParams, assertNative, assertPresentation, assertRetired, assertReplacement } = require('./verify-vehicle-lights-browser.cjs');
const source = fs.readFileSync(path.join(__dirname, 'verify-vehicle-lights-browser.cjs'), 'utf8');
const start = source.indexOf('function readLights('), end = source.indexOf('\nfunction hashes(', start);
assert.ok(start >= 0 && end > start);
const baseline = { vehicleId: 9, model: 560, engine: 0, lights: -1, alarm: -1, doors: 1, bonnet: -1, boot: -1, objective: -1 };
function state(on = true, role = 'remote') {
  const materials = ['head', 'tail'].map((type) => ({ uuid: type, type, color: on ? (type === 'head' ? 0xfff2d0 : 0xff1808) : 0, intensity: 1 }));
  return { pool: { VehicleID: 9, Params: { lights: on ? 1 : 0, engine: 0, doors: 1 } }, role,
    allCoronas: [{ uuid: 'corona', visible: on, opacity: .5 }],
    target: { uuid: 'actual-model', materials, coronas: [{ uuid: 'corona', visible: on, opacity: .5, lamp: 0 }] },
    remote: { visible: role === 'remote', materials: role === 'remote' ? materials : materials.map((row) => ({ ...row, color: 0 })) } };
}
const expected = (on = true, role = 'remote', lights = on ? 1 : 0) => ({ on, role, lights, vehicleId: 9 });
function scene() {
  const root = new Group(), entityRoot = new Group(), wrapper = new Group(), object = new Group(), camera = new PerspectiveCamera();
  const sceneRoot = new Group(); sceneRoot.add(root, entityRoot); entityRoot.add(wrapper); wrapper.add(object);
  wrapper.position.set(20, 9, 1); wrapper.rotation.z = Math.PI / 2; wrapper.scale.setScalar(2);
  root.position.set(-3, 2, 4); root.rotation.x = -Math.PI / 2;
  object.userData.headlightDummy = [.8, 2, .2]; object.userData.taillightDummy = [.7, -2, .2];
  const geometry = new BoxGeometry(.1, .1, .1), materials = ['head', 'tail'].map((type) => {
    const material = new MeshStandardMaterial({ emissive: type === 'head' ? 0xfff2d0 : 0xff1808 }); material.userData.lightType = type;
    object.add(new Mesh(geometry, material)); return material;
  });
  sceneRoot.updateMatrixWorld(true);
  const corona = new Sprite(new SpriteMaterial({ opacity: .8 })); corona.name = 'HeadlightCorona';
  corona.position.copy(root.worldToLocal(object.localToWorld(object.position.clone().set(.8, 2, .2)))); root.add(corona);
  let active = null, twin = null, pool = { VehicleID: 9, Params: { lights: 1, engine: 0, doors: 1 }, StreamGeneration: 1 };
  const window = {
    __opensaMp: { mp: { vehiclesOf: () => new Map(pool ? [[9, pool]] : []), worldTime: () => 720 }, twin: () => twin,
      localSeating: () => null, enterState: () => ({ seated: !!twin }), inputAvailable: () => true, session: () => ({ connection: 'online' }) },
    __opensaWorld: { root, snapshot: () => ({ interior: 0 }) }, __opensaObjects: { vehicleRootOf: () => wrapper },
    __opensaMarkers: { camera, entityRoot }, __opensaVehicles: { snapshot: () => ({ active }) },
    __opensaImportedVehicles: { snapshot: () => ({ vehicles: active ? [{ model: 'sultan', position: active.position, uuid: object.uuid }] : [] }) },
  };
  const context = vm.createContext({ window, document: { hidden: false, hasFocus: () => true } });
  vm.runInContext(source.slice(start, end), context);
  return { read: () => context.readLights(9), wrapper, object, corona, root,
    retire: () => { pool = null; },
    occupy: () => { root.add(object); object.userData.importedVehicle = { model: 'sultan' }; active = { model: 'sultan', vehicleId: 9, seated: true, position: object.position.toArray() }; twin = { vehicleId: 9, passenger: true }; },
    close: () => { geometry.dispose(); materials.forEach((material) => material.dispose()); corona.material.dispose(); } };
}
describe('prepared lights verifier rejects missing or unrelated evidence', () => {
  it('rejects unavailable, hidden or unfocused input without requiring simultaneous two-page focus', () => {
    for (const bad of [{ inputAvailable: false, hidden: false, hasFocus: true }, { inputAvailable: true, hidden: true, hasFocus: true }, { inputAvailable: true, hidden: false, hasFocus: false }]) assert.throws(() => assertInput(bad));
    assertInput({ inputAvailable: true, hidden: false, hasFocus: true });
  });
  it('requires exactly one independent native marker from the right player/tag', () => {
    const line = '[vpcheck] player=2 tag=on vehicle=9 model=560 engine=0 lights=1 alarm=-1 doors=1 bonnet=-1 boot=-1 objective=-1 state=2 seat=0';
    const row = nativeParams(line, 2, 'on'); assertNative(row, 9, 1, baseline);
    assert.throws(() => nativeParams(line, 3, 'on')); assert.throws(() => nativeParams(line, 2, 'other')); assert.throws(() => nativeParams(line + '\n' + line, 2, 'on'));
  });
  it('rejects a native lights setter which silently resets engine, doors or other params', () => {
    for (const key of ['engine', 'doors', 'alarm', 'bonnet', 'boot', 'objective']) assert.throws(() => assertNative({ ...baseline, [key]: 7 }, 9, -1, baseline));
    assert.throws(() => assertNative({ ...baseline, vehicleId: 8 }, 9, -1, baseline));
    assert.throws(() => assertNative({ ...baseline, lights: 0 }, 9, 1, baseline));
  });
  it('rejects absent pool, wrong ID, missing Params, wrong role and synthetic material-free targets', () => {
    for (const mutate of [(s) => { s.pool = null; }, (s) => { s.pool.VehicleID = 8; }, (s) => { s.pool.Params = null; }, (s) => { s.role = 'driver'; }, (s) => { s.target = null; }, (s) => { s.target.materials = []; }]) {
      const sample = state(); mutate(sample); assert.throws(() => assertPresentation(sample, expected()));
    }
  });
  it('rejects ignored explicit day-on/night-off and vacuous unset assumptions', () => {
    const ignoredOn = state(false); ignoredOn.pool.Params.lights = 1; assert.throws(() => assertPresentation(ignoredOn, expected(true)));
    const ignoredOff = state(true); ignoredOff.pool.Params.lights = 0; assert.throws(() => assertPresentation(ignoredOff, expected(false)));
    const unset = state(false); unset.pool.Params.lights = -1; assertPresentation(unset, expected(false, 'remote', -1));
    unset.target.materials[0].color = 0xfff2d0; assert.throws(() => assertPresentation(unset, expected(false, 'remote', -1)));
  });
  it('requires hidden claimed glass and detects duplicate visible coronas', () => {
    const sample = state(true, 'passenger'); assertPresentation(sample, expected(true, 'passenger'));
    sample.remote.visible = true; assert.throws(() => assertPresentation(sample, expected(true, 'passenger'))); sample.remote.visible = false;
    sample.remote.materials[0].color = 0xfff2d0; assert.throws(() => assertPresentation(sample, expected(true, 'passenger'))); sample.remote.materials[0].color = 0;
    sample.target.coronas.push({ uuid: 'duplicate', visible: true, opacity: .8, lamp: 0 }); assert.throws(() => assertPresentation(sample, expected(true, 'passenger')));
  });
  it('requires an actually visible on corona and forbids an off corona', () => {
    const sample = state(); sample.target.coronas = []; assert.throws(() => assertPresentation(sample, expected()));
    const off = state(false); off.target.coronas[0].visible = true; assert.throws(() => assertPresentation(off, expected(false)));
  });
  it('rejects a previously lit corona left visible after moving away from the current dummy', () => {
    const sample = state(false); sample.target.coronas = [];
    sample.allCoronas = [{ uuid: 'old-lit', visible: true, opacity: .5 }];
    assert.throws(() => assertPresentation(sample, { ...expected(false), previouslyVisibleCoronas: ['old-lit'] }));
    sample.allCoronas[0].visible = false;
    assertPresentation(sample, { ...expected(false), previouslyVisibleCoronas: ['old-lit'] });
  });
  it('requires distinct concrete same-ID stream lifetimes and rendered models after recreation', () => {
    const before = { pool: { VehicleID: 9, StreamGeneration: 1 }, target: { uuid: 'old' } };
    const after = { pool: { VehicleID: 9, StreamGeneration: 2 }, target: { uuid: 'new' } };
    assertReplacement(before, after);
    for (const mutate of [(s) => { delete s.pool.StreamGeneration; }, (s) => { s.pool.StreamGeneration = 1; }, (s) => { s.pool.VehicleID = 10; }, (s) => { s.target.uuid = 'old'; }]) {
      const bad = structuredClone(after); mutate(bad); assert.throws(() => assertReplacement(before, bad));
    }
  });
  it('accepts observed retirement without claiming all persistent presenter sprites were destroyed', () => {
    const before = state(); const after = { pool: null, remote: null, role: 'remote', sceneModelIds: [], allCoronas: [{ uuid: 'corona', visible: false }] };
    assertRetired(before, after);
    for (const mutate of [(s) => { s.pool = {}; }, (s) => { s.remote = {}; }, (s) => { s.role = 'driver'; }, (s) => { s.sceneModelIds.push('actual-model'); }, (s) => { s.allCoronas[0].visible = true; }]) {
      const bad = structuredClone(after); mutate(bad); assert.throws(() => assertRetired(before, bad));
    }
  });
});
describe('prepared lights diagnostic reads actual Three API shapes', () => {
  it('locates remote tagged material and a real corona across nested rotated/scaled roots', () => {
    const h = scene();
    try {
      const read = h.read(); assert.equal(read.role, 'remote'); assert.equal(read.target.uuid, h.object.uuid);
      assert.equal(read.target.materials.length, 2); assert.equal(read.target.dummies.length, 4);
      assert.equal(read.target.coronas.length, 1); assert.equal(read.target.coronas[0].uuid, h.corona.uuid); assert.equal(read.target.coronas[0].lamp, 0);
      assert.equal(read.target.coronas[0].world.length, 3); assert.equal(read.target.materials[0].color, 0xfff2d0);
    } finally { h.close(); }
  });
  it('reads a hidden wrapper honestly rather than calling absent geometry an off pass', () => {
    const h = scene(); try { h.wrapper.visible = false; const read = h.read(); assert.equal(read.remote.visible, false); assert.equal(read.target.materials.length, 2); } finally { h.close(); }
  });
  it('selects actual occupied model UUID rather than the claimed remote root', () => {
    const h = scene(); try { h.occupy(); const read = h.read(); assert.equal(read.role, 'passenger'); assert.equal(read.target.uuid, h.object.uuid); assert.equal(read.target.error, null); } finally { h.close(); }
  });
  it('does not manufacture fallback authored dummies', () => {
    const h = scene(); try { delete h.object.userData.headlightDummy; assert.match(h.read().target.error, /authored lamp dummies/); } finally { h.close(); }
  });
});


describe('remote visual camera-frame premise', () => {
  it('rejects missing/nonfinite, behind-camera and off-frame model projections', () => {
    for (const projection of [undefined,[NaN,0,.9],[0,0,1.01],[0,0,-1.01],[.9,0,.9],[0,-.9,.9]])
      assert.throws(() => assertInFrame({ target:{ projection } }));
  });
  it('accepts an actual centered in-front projection while leaving pixel visibility to screenshot review', () => {
    assertInFrame({ target:{ projection:[.1,-.2,.98] } });
  });
});


describe('actual remote front lamp-plane premise', () => {
  it('rejects missing local camera data or a camera between/front-too-close lamp planes even when in frame', () => {
    for (const cameraLocal of [undefined,[0,0,2],[0,2.4,2],[0,NaN,2]])
      assert.throws(() => assertFrontView({ target:{ projection:[0,0,.98],headlightY:2,cameraLocal } }));
  });
  it('accepts a concrete in-frame car viewed beyond its real front lamp plane', () => {
    assertFrontView({ target:{ projection:[.1,0,.98],headlightY:2,cameraLocal:[3,7,2] } });
  });
});
