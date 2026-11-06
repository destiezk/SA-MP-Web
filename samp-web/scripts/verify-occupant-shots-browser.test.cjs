/** Verifier-only regression using real PhysicsWorld raycast results.
 * Synthetic boxes test the diagnostic contract; no browser/native-car proof.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { require: tsxRequire } = require('tsx/cjs/api');
const { PhysicsWorld } = tsxRequire('../../opensa-main/packages/game/src/physics/physics-world.ts', __filename);
const { initRapier } = tsxRequire('../../opensa-main/packages/game/src/physics/rapier.ts', __filename);
const source = fs.readFileSync(path.join(__dirname, 'verify-occupant-shots-browser.cjs'), 'utf8');
const start = source.indexOf('function probe('), end = source.indexOf('\nasync function runCase(', start);
assert.ok(start >= 0 && end > start);
const zone = { bodypart: 9, boneId: 5, center: [0, 0, 1.6], radius: .15 };
async function scene(solidY, carryingCar) {
  const physics = new PhysicsWorld(await initRapier());
  const body = physics.createStaticBox([0, solidY, 1.6], [.5, .1, 2]);
  physics.step(1 / 60);
  let zones = [zone];
  const collider = { vehicleId: 9, body: carryingCar ? body : body + 1, authored: true, enabled: true };
  const window = {
    __opensaCombat: { snapshot: () => ({ targets: [{ playerId: 7, zones }] }) },
    __opensaCamera: { snapshot: () => ({ position: [0, -5, 1.6] }) },
    __opensaMarkers: { camera: { position: { clone: () => ({}) }, getWorldDirection: () => ({ x: 0, y: 0, z: -1 }) } },
    __opensaMp: {
      character: () => ({ position: [0, -5, .6] }),
      mp: { vehiclesOf: () => new Map([[9, { Position: { x: 0, y: 0, z: 0 } }]]) },
      raycast: (origin, direction, reach) => physics.raycast(origin, direction, reach),
    },
    __opensaVehicleCollisions: { snapshot: () => [collider] },
  };
  const context = vm.createContext({ window }); vm.runInContext(source.slice(start, end), context);
  return { physics, hidePed: () => { zones = []; }, probe: (kind = 'exposed', extra = {}) => context.probe({ victimId: 7, vehicleId: 9, bodypart: 9, kind, ...extra }) };
}
describe('prepared occupant verifier actual raycast diagnostic contract', () => {
  describe('negative cases', () => {
    it('rejects a nearer actual carrying-body hit without confusing it with a world wall', async () => {
      const s = await scene(-3, true);
      try {
        const view = s.probe(); assert.equal(view.selected, null);
        assert.ok(view.candidates[0].world.toi > 1 && view.candidates[0].world.toi < 3);
        assert.equal('distance' in view.candidates[0].world, false, 'real API has toi, not distance');
        assert.equal(s.probe('wall').selected, null);
        assert.ok(s.probe('chassis').selected, 'real carrying-body control remains selectable');
      } finally { s.physics.dispose(); }
    });
    it('rejects a nearer actual world solid as an exposed ped ray', async () => {
      const s = await scene(-3, false);
      try { assert.equal(s.probe().selected, null); assert.ok(s.probe('wall').selected, 'toi must permit the honest wall negative control'); }
      finally { s.physics.dispose(); }
    });
  });
  describe('positive cases', () => {
    it('accepts a ped before actual world geometry behind it', async () => {
      const s = await scene(2, false);
      try {
        const ray = s.probe().selected; assert.ok(ray);
        assert.ok(ray.world.toi > ray.ped.distance + .025); assert.ok(ray.clearance > 1);
      } finally { s.physics.dispose(); }
    });
    it('validates the original lethal ray against retained pre-shot zones after live target removal', async () => {
      const s = await scene(2, false);
      try {
        s.hidePed();
        const v = s.probe('exposed', { suppliedZones: [zone], actualRay: { origin: [0, -5, 1.6], hit: [0, 0, 1.6], direction: [0, 1, 0] } });
        assert.equal(v.ray.exposed, true); assert.ok(v.ray.world.toi > v.ray.ped.distance);
        assert.ok(Math.abs(v.ray.ped.distance - 4.85) < 1e-9);
      } finally { s.physics.dispose(); }
    });
  });
});

const healthStart = source.indexOf('function carryingHealthEvidence(');
const healthEnd = source.indexOf('\n/** Read-only geometric preflight', healthStart);
assert.ok(healthStart >= 0 && healthEnd > healthStart);
const healthContext = vm.createContext({ assert, close: (actual, expected, label) => assert.ok(Math.abs(actual - expected) < .035, label) });
vm.runInContext(source.slice(healthStart, healthEnd), healthContext);
const carryingHealthEvidence = healthContext.carryingHealthEvidence;
const carryingHealthResetEvidence = healthContext.carryingHealthResetEvidence;
const healthState = (driver = false, alive = true) => ({
  pool: [{ VehicleID: 9, Health: 450 }], vitals: { health: alive ? 100 : 0 },
  vehicleCombat: { local: driver ? { driver: true, vehicleId: 9, health: 450 } : null },
});
const nativeCar = () => ({ playerId: 2, vehicle: 9, health: 450 });
describe('prepared occupant verifier concrete carrying-car health evidence', () => {
  describe('negative cases', () => {
    it('rejects missing before/after pool rows and absent/nonfinite Health instead of assuming1000', () => {
      for (const phase of ['before', 'after']) for (const pool of [[], [{ VehicleID: 9 }], [{ VehicleID: 9, Health: NaN }]]) {
        const before = healthState(), after = healthState(); (phase === 'before' ? before : after).pool = pool;
        assert.throws(() => carryingHealthEvidence('passenger', 9, before, after, nativeCar(), nativeCar()));
      }
    });
    it('rejects actual native chassis damage even when unchanged cached pool rows conceal it', () => {
      assert.throws(() => carryingHealthEvidence('passenger', 9, healthState(), healthState(), nativeCar(), { ...nativeCar(), health: 442 }));
      assert.throws(() => carryingHealthEvidence('passenger', 9, healthState(), healthState(), nativeCar(), { ...nativeCar(), vehicle: 10 }));
      assert.throws(() => carryingHealthEvidence('passenger', 9, healthState(), healthState(), undefined, nativeCar()));
    });
    it('requires real driver health before every shot and after a surviving shot', () => {
      assert.throws(() => carryingHealthEvidence('driver', 9, healthState(), healthState(true), nativeCar(), nativeCar()));
      assert.throws(() => carryingHealthEvidence('driver', 9, healthState(true), healthState(), nativeCar(), nativeCar()));
      const corrupt = healthState(true); corrupt.vehicleCombat.local.health = NaN;
      assert.throws(() => carryingHealthEvidence('driver', 9, healthState(true), corrupt, nativeCar(), nativeCar()));
    });
  });
  describe('positive cases', () => {
    it('accepts concrete passenger pool/native values without inventing driver authority', () => {
      const evidence = carryingHealthEvidence('passenger', 9, healthState(), healthState(), nativeCar(), nativeCar());
      assert.equal(evidence.poolBefore, 450); assert.equal(evidence.poolAfter, 450);
      assert.equal('driverBefore' in evidence, false);
    });
    it('accepts surviving driver evidence with real local/pool/native health agreement', () => {
      const evidence = carryingHealthEvidence('driver', 9, healthState(true), healthState(true), nativeCar(), nativeCar());
      assert.equal(evidence.driverBefore, 450); assert.equal(evidence.driverAfter, 450);
    });
    it('uses surviving shooter-owner car HP after lethal ped death ends local driver authority', () => {
      const evidence = carryingHealthEvidence('driver', 9, healthState(true), healthState(false, false), nativeCar(), nativeCar());
      assert.equal(evidence.driverAfter, null); assert.equal(evidence.nativeAfter.vehicle, 9); assert.equal(evidence.nativeAfter.health, 450);
    });
  });
});

const { JSDOM } = require(path.join(__dirname, '../../opensa-main/node_modules/jsdom'));
const { MouseButtonsSource } = tsxRequire('../../opensa-main/packages/game/src/input/mouse/mouse-buttons-source.ts', __filename);
const { PointerLookSource } = tsxRequire('../../opensa-main/packages/game/src/input/pointer/pointer-look-source.ts', __filename);
const motionStart = source.indexOf('function dispatchHeldAimMotion(');
const motionEnd = source.indexOf('\n/** Read-only geometric preflight', motionStart);
assert.ok(motionStart >= 0 && motionEnd > motionStart);
function inputScene() {
  const dom = new JSDOM('<canvas></canvas>');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  const canvas = dom.window.document.querySelector('canvas');
  class PointerEvent extends dom.window.MouseEvent {
    constructor(type, options) {
      super(type, options);
      for (const key of ['pointerType', 'pointerId', 'isPrimary', 'movementX', 'movementY'])
        Object.defineProperty(this, key, { value: options[key] ?? (key === 'pointerType' ? 'mouse' : 0) });
    }
  }
  const mouse = new MouseButtonsSource(canvas), look = new PointerLookSource(canvas);
  const events = [];
  dom.window.addEventListener('pointermove', (event) => events.push({ type: event.type, buttons: event.buttons, button: event.button, pointerType: event.pointerType, pointerId: event.pointerId, isPrimary: event.isPrimary }), true);
  let downs = 0; dom.window.addEventListener('pointerdown', () => downs++);
  const context = vm.createContext({ document: dom.window.document, PointerEvent, assert });
  vm.runInContext(source.slice(motionStart, motionEnd), context);
  mouse.start(); look.start();
  return {
    mouse, look, events, downs: () => downs,
    move: context.dispatchHeldAimMotion, assertInput: context.assertOccupantInput,
    pointer: (type, button, buttons, extra = {}) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, button, buttons, pointerType: 'mouse', ...extra })),
    dispose: () => {
      mouse.stop(); look.stop(); dom.window.close();
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else delete globalThis.window;
      if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else delete globalThis.document;
    },
  };
}
const activeInput = () => ({ inputAvailable: true, hidden: false, hasFocus: true, controlsEnabled: true, aiming: true });
describe('prepared occupant verifier real mouse-mask and input witness contract', () => {
  describe('negative cases', () => {
    it('reproduces the old maskless aim-motion releasing real MouseButtonsSource aim', () => {
      const s = inputScene();
      try {
        s.pointer('pointerdown', 2, 2); assert.equal(s.mouse.isActive('aim'), true);
        s.pointer('pointermove', -1, 0, { movementX: 8, movementY: -4 });
        assert.equal(s.mouse.isActive('aim'), false, 'omitted buttons defaults to0 and must not be used while RMB is held');
      } finally { s.dispose(); }
    });
    it('does not use corrected motion to resurrect a suspended held mouse gesture', () => {
      const s = inputScene();
      try {
        s.pointer('pointerdown', 2, 2); s.mouse.setAvailable(false); s.look.setAvailable(false);
        s.mouse.setAvailable(true); s.look.setAvailable(true); s.move([8, -4]);
        assert.equal(s.mouse.isActive('aim'), false); assert.equal(s.mouse.isActive('fire'), false);
      } finally { s.dispose(); }
    });
    it('rejects unavailable, hidden, unfocused, disabled or nonaiming precise-shot witnesses', () => {
      const s = inputScene();
      try {
        for (const override of [{ inputAvailable: false }, { hidden: true }, { hasFocus: false }, { controlsEnabled: false }, { aiming: false }])
          assert.throws(() => s.assertInput({ ...activeInput(), ...override }, true));
      } finally { s.dispose(); }
    });
  });
  describe('positive cases', () => {
    it('preserves RMB aim during actual verifier raw look deltas with explicit native-consistent motion masks', () => {
      const s = inputScene();
      try {
        s.pointer('pointerdown', 2, 2); s.move([8, -4]);
        assert.equal(s.mouse.isActive('aim'), true); assert.equal(s.mouse.isActive('fire'), false);
        assert.deepEqual(s.look.consumeLook(), { x: 8, y: -4 });
        assert.deepEqual(s.events.at(-1), { type: 'pointermove', buttons: 2, button: -1, pointerType: 'mouse', pointerId: 1, isPrimary: true });
        assert.equal(s.downs(), 1, 'convergence helper never synthesizes another pointerdown');
      } finally { s.dispose(); }
    });
    it('accepts native chord transitions and partial release without a second synthetic pointerdown', () => {
      const s = inputScene();
      try {
        s.pointer('pointerdown', 2, 2); s.move([3, 1]);
        s.pointer('pointermove', 0, 3); assert.equal(s.mouse.isActive('fire'), true); assert.equal(s.mouse.isActive('aim'), true);
        s.pointer('pointermove', 0, 2); assert.equal(s.mouse.isActive('fire'), false); assert.equal(s.mouse.isActive('aim'), true);
        s.pointer('pointerup', 2, 0); assert.equal(s.mouse.isActive('fire'), false); assert.equal(s.mouse.isActive('aim'), false);
        assert.equal(s.downs(), 1); s.assertInput(activeInput(), true);
      } finally { s.dispose(); }
    });
  });
});


const optionsStart = source.indexOf('function parseOccupantOptions(');
const optionsEnd = source.indexOf("\nif (process.argv.includes('--help'))", optionsStart);
assert.ok(optionsStart >= 0 && optionsEnd > optionsStart);
const optionsContext = vm.createContext({ assert }); vm.runInContext(source.slice(optionsStart, optionsEnd), optionsContext);
describe('explicit bounded occupant model/zone scope', () => {
  it('rejects unapproved models, unknown or missing zones, duplicate flags and incomplete values', () => {
    for (const args of [['--model','429'],['--zones','torso'],['--zones',''],['--case'],['--unknown','head'],['--model','480','--model','424']])
      assert.throws(() => optionsContext.parseOccupantOptions(args));
  });
  it('keeps original424 head+torso default and never silently drops torso when selecting480', () => {
    assert.equal(optionsContext.parseOccupantOptions([]).model,424);
    assert.equal(optionsContext.parseOccupantOptions([]).zones,'head-torso');
    assert.equal(optionsContext.parseOccupantOptions(['--model','480']).zones,'head-torso');
    assert.equal(optionsContext.parseOccupantOptions(['--case','passenger']).requested,'passenger');
  });
  it('requires explicit head selection for the bounded480 head-only contract', () => {
    const options=optionsContext.parseOccupantOptions(['--model','480','--zones','head','--case','driver']);
    assert.equal(options.model,480); assert.equal(options.zones,'head'); assert.equal(options.requested,'driver');
  });
});


const attemptStart=source.indexOf('function headAttemptKind('), attemptEnd=source.indexOf('\n/** Concrete pool/driver/native evidence;',attemptStart);
const attemptContext=vm.createContext({ assert });vm.runInContext(source.slice(attemptStart,attemptEnd),attemptContext);
describe('bounded actual head shot attempt classification',()=>{
  it('rejects duplicate/missing shots, wrong weapon and unexpected ped identity/zone',()=>{
    for(const shots of [[],[{weapon:22,bodypart:9,hitId:7},{weapon:22,bodypart:9,hitId:7}],[{weapon:24,bodypart:9,hitId:7}],[{weapon:22,bodypart:3,hitId:7}],[{weapon:22,bodypart:9,hitId:8}]])
      assert.throws(()=>attemptContext.headAttemptKind(shots,7));
  });
  it('keeps a real carrying-car/world miss distinct from the required requested head hit',()=>{
    assert.equal(attemptContext.headAttemptKind([{weapon:22,bodypart:null,hitId:9}],7),'miss');
    assert.equal(attemptContext.headAttemptKind([{weapon:22,bodypart:null,hitId:null}],7),'miss');
    assert.equal(attemptContext.headAttemptKind([{weapon:22,bodypart:9,hitId:7}],7),'head');
  });
});

// The browser uses the existing native owner command, then this strict read-only
// predicate. Earlier actual chassis misses remain in their own shot evidence.
describe('bounded head attempt native carrying-car reset premise', () => {
  it('rejects cached own-pool/live-driver divergence and a reset that never reached1000', () => {
    const stale = healthState(true); stale.pool[0].Health = 1000;
    assert.throws(() => carryingHealthResetEvidence('driver', 9, stale, nativeCar()));
    assert.throws(() => carryingHealthResetEvidence('passenger', 9, healthState(), nativeCar()));
  });
  it('accepts actual synchronized pool/native/driver1000 only after the native reset', () => {
    for (const driver of [false, true]) {
      const state = healthState(driver); state.pool[0].Health = 1000;
      if (driver) state.vehicleCombat.local.health = 1000;
      const evidence = carryingHealthResetEvidence(driver ? 'driver' : 'passenger', 9, state, { ...nativeCar(), health:1000 });
      assert.equal(evidence.poolBefore,1000); assert.equal(evidence.nativeBefore.health,1000);
      if (driver) assert.equal(evidence.driverBefore,1000);
    }
  });
});
