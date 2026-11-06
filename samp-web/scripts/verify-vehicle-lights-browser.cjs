/** Prepared bounded actual-client RPC24 lights proof. Read-only scene diagnostics
 * supplement screenshots; material/corona observations are not pixel assertions.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

function assertInput(witness) {
  assert.ok(witness && witness.inputAvailable === true && witness.hidden === false && witness.hasFocus === true,
    'Lights command/sample requires actual focused visible available input');
}
function nativeParams(logs, playerId, tag) {
  const rows = [...logs.matchAll(/\[vpcheck\] player=(\d+) tag=(\S+) vehicle=(\d+) model=(\d+) engine=(-?\d+) lights=(-?\d+) alarm=(-?\d+) doors=(-?\d+) bonnet=(-?\d+) boot=(-?\d+) objective=(-?\d+) state=(\d+) seat=(-?\d+)/g)]
    .filter((row) => +row[1] === playerId && row[2] === tag);
  assert.equal(rows.length, 1, 'One independent native /vpcheck marker required: ' + tag);
  const m = rows[0];
  return { playerId: +m[1], tag: m[2], vehicleId: +m[3], model: +m[4], engine: +m[5], lights: +m[6], alarm: +m[7],
    doors: +m[8], bonnet: +m[9], boot: +m[10], objective: +m[11], state: +m[12], seat: +m[13] };
}
function assertNative(check, vehicleId, lights, baseline) {
  assert.equal(check.vehicleId, vehicleId, 'Native getter must identify the exact carrying car');
  assert.equal(check.model, 560);
  assert.equal(check.lights, lights, 'Native Lights value');
  for (const key of ['engine', 'doors', 'alarm', 'bonnet', 'boot', 'objective'])
    assert.equal(check[key], baseline[key], 'Lights-only setter must preserve native ' + key);
}
function assertInFrame(sample) {
  const point = sample.target?.projection;
  assert.ok(Array.isArray(point) && point.length === 3 && point.every(Number.isFinite), 'Actual model camera projection required');
  assert.ok(Math.abs(point[0]) < .75 && Math.abs(point[1]) < .75 && point[2] > -1 && point[2] < 1,
    'Actual lamp-bearing car must be within the ordinary camera frame');
}
function assertFrontView(sample) {
  assertInFrame(sample);
  const camera = sample.target?.cameraLocal, front = sample.target?.headlightY;
  assert.ok(Array.isArray(camera) && camera.every(Number.isFinite) && Number.isFinite(front), 'Actual camera/model local frame required');
  assert.ok(camera[1] > front + .5, 'Actual remote observer camera must be beyond the headlamp plane');
}
function assertPresentation(sample, expected) {
  if (expected.requireFrame) assertFrontView(sample);
  assert.ok(sample.pool && sample.pool.VehicleID === expected.vehicleId, 'Concrete matching pool row required');
  assert.ok(sample.pool.Params, 'Concrete RPC24 Params required');
  assert.equal(sample.pool.Params.lights, expected.lights);
  assert.equal(sample.pool.Params.engine, 0); assert.equal(sample.pool.Params.doors, 1);
  assert.equal(sample.role, expected.role, 'Actual local driver/passenger or unclaimed remote role');
  assert.ok(sample.target && !sample.target.error, 'One actual rendered target required: ' + sample.target?.error);
  for (const type of ['head', 'tail']) {
    const materials = sample.target.materials.filter((row) => row.type === type);
    assert.ok(materials.length > 0, 'Actual native model must have tagged ' + type + ' lamp glass');
    for (const material of materials) {
      assert.equal(material.color, expected.on ? (type === 'head' ? 0xfff2d0 : 0xff1808) : 0,
        'Actual tagged ' + type + ' emission');
      assert.ok(Number.isFinite(material.intensity) && material.intensity > 0, 'Real material intensity');
    }
  }
  if (expected.role !== 'remote') {
    assert.ok(sample.remote && sample.remote.visible === false, 'Claimed duplicate wrapper must be hidden');
    assert.ok(sample.remote.materials.length > 0, 'Claimed duplicate must be an actual loaded model');
    assert.ok(sample.remote.materials.every((row) => row.color === 0), 'Claimed duplicate lamp glass must remain unlit');
  } else assert.equal(sample.remote?.visible, true, 'Unclaimed observer render must be visible');
  const visible = sample.target.coronas.filter((row) => row.visible && row.opacity > .001);
  if (expected.on) {
    assert.ok(visible.length > 0, 'Actual scene must contain a visible corona at a native model lamp dummy');
    assert.ok(visible.length <= 4, 'At most four visible coronas for this car');
    const positions = new Set();
    for (const row of visible) {
      assert.ok(Number.isFinite(row.opacity), 'Concrete corona opacity');
      assert.ok(!positions.has(row.lamp), 'No duplicate visible corona at the same target lamp dummy'); positions.add(row.lamp);
    }
  } else {
    assert.equal(visible.length, 0, 'Explicit/off fallback must suppress target coronas');
    assert.ok(Array.isArray(sample.allCoronas), 'Concrete scene corona inventory required while off');
    for (const uuid of expected.previouslyVisibleCoronas ?? []) {
      const retained = sample.allCoronas.find((row) => row.uuid === uuid);
      assert.ok(!retained || retained.visible === false, 'Previously lit target corona must turn off even if the car moved');
    }
  }
}
function assertRetired(before, after) {
  assert.equal(after.pool, null, 'Authoritative destroy must remove pool row');
  assert.equal(after.remote, null, 'Authoritative destroy must retire exact remote wrapper');
  assert.equal(after.role, 'remote', 'Authoritative destroy must end local authority');
  assert.ok(!after.sceneModelIds.includes(before.target.uuid), 'Old actual model must leave scene');
  // Observed remote lamp sprites are removed; a persistent occupied presenter may
  // retain four hidden sprites by design, so do not assert every sprite is gone.
  for (const row of before.target.coronas.filter((entry) => entry.visible)) {
    const retained = after.allCoronas.find((entry) => entry.uuid === row.uuid);
    assert.ok(!retained || retained.visible === false, 'Retired target may not retain a visible corona');
  }
}


function assertReplacement(before, after) {
  assert.ok(before.pool && after.pool && before.pool.VehicleID === after.pool.VehicleID, 'Concrete same-ID pool lifetimes required');
  for (const pool of [before.pool, after.pool]) assert.ok(Number.isInteger(pool.StreamGeneration) && pool.StreamGeneration > 0,
    'Concrete positive stream lifetime metadata required');
  assert.notEqual(after.pool.StreamGeneration, before.pool.StreamGeneration, 'Replacement must be a distinct stream lifetime');
  assert.ok(before.target?.uuid && after.target?.uuid, 'Concrete before/after model UUID required');
  assert.notEqual(after.target.uuid, before.target.uuid, 'Replacement must be a distinct actual model');
}

/** Browser-evaluated observational reads only. Existing scene hooks expose actual
 * Three objects; no renderer/material/transform/input state is changed here.
 */
function readLights(vehicleId) {
  const mp = window.__opensaMp;
  const root = window.__opensaWorld.root;
  const wrapper = window.__opensaObjects.vehicleRootOf(vehicleId);
  const camera = window.__opensaMarkers.camera;
  const pool = mp.mp.vehiclesOf().get(vehicleId) ?? null;
  const twin = mp.twin();
  const active = window.__opensaVehicles.snapshot().active;
  const role = twin?.vehicleId === vehicleId && active?.vehicleId === vehicleId && active.seated
    ? (twin.passenger ? 'passenger' : 'driver') : 'remote';
  const materialsOf = (object) => {
    const entries = new Map();
    object?.traverse((node) => {
      if (!node.isMesh) return;
      for (const mat of Array.isArray(node.material) ? node.material : [node.material]) {
        if (mat.userData.lightType === 'head' || mat.userData.lightType === 'tail')
          entries.set(mat.uuid, { uuid: mat.uuid, type: mat.userData.lightType, color: mat.emissive.getHex(), intensity: mat.emissiveIntensity });
      }
    });
    return [...entries.values()];
  };
  const remoteModels = (wrapper?.children ?? []).filter((node) => materialsOf(node).length > 0);
  let object = null, error = null;
  if (role === 'remote') {
    if (remoteModels.length === 1) object = remoteModels[0];
    else error = 'Expected exactly one remote model, got ' + remoteModels.length;
  } else {
    const candidates = window.__opensaImportedVehicles.snapshot().vehicles.filter((row) => row.model === active.model &&
      Math.hypot(...row.position.map((value, index) => value - active.position[index])) < .05);
    if (candidates.length === 1) object = root.getObjectByProperty('uuid', candidates[0].uuid) ?? null;
    else error = 'Expected exactly one occupied native model, got ' + candidates.length;
    if (!object && !error) error = 'Occupied model UUID absent from actual scene root';
  }
  const allCoronas = root.children.filter((node) => node.name === 'HeadlightCorona' && node.isSprite).map((node) => ({
    uuid: node.uuid, visible: node.visible, opacity: node.material.opacity,
    world: node.getWorldPosition(node.position.clone()).toArray(),
  }));
  const sceneModelIds = [];
  for (const sceneRoot of [root, window.__opensaMarkers.entityRoot])
    sceneRoot.traverse((node) => { if (node.userData.importedVehicle || node.userData.headlightDummy) sceneModelIds.push(node.uuid); });
  let target = null;
  if (object) {
    const head = object.userData.headlightDummy, tail = object.userData.taillightDummy;
    if (!Array.isArray(head) || !Array.isArray(tail)) error = 'Native authored lamp dummies required; no synthetic size fallback in proof';
    const points = head && tail ? [[head[0], head[1], head[2]], [-head[0], head[1], head[2]],
      [tail[0], tail[1], tail[2]], [-tail[0], tail[1], tail[2]]].map((point) =>
      object.localToWorld(object.position.clone().set(...point)).toArray()) : [];
    const coronas = allCoronas.flatMap((corona) => {
      const lamp = points.findIndex((point) => Math.hypot(...point.map((value, axis) => value - corona.world[axis])) < .08);
      return lamp < 0 ? [] : [{ ...corona, lamp }];
    });
    target = { uuid: object.uuid, materials: materialsOf(object), dummies: points, coronas, error,
      projection: object.getWorldPosition(object.position.clone()).project(camera).toArray(),
      cameraLocal: object.worldToLocal(camera.getWorldPosition(camera.position.clone())).toArray(), headlightY: head?.[1] };
  } else if (error) target = { error };
  return { at: Date.now(), pool, role, twin, seating: mp.localSeating(), enter: mp.enterState(), target,
    remote: wrapper ? { uuid: wrapper.uuid, visible: wrapper.visible, materials: materialsOf(wrapper) } : null,
    allCoronas, sceneModelIds, input: { inputAvailable: mp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus() },
    world: { ...window.__opensaWorld.snapshot(), time: mp.mp.worldTime() }, camera: camera.getWorldPosition(camera.position.clone()).toArray(),
    events: window.__vehicleLightsEvents ?? [], session: mp.session() };
}

function hashes(root) {
  const files = [];
  const collect = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = directory + '/' + entry.name;
      if (entry.isDirectory()) collect(name);
      else if (entry.isFile() && /\.(ts|tsx|js|cjs|json)$/.test(entry.name)) files.push(name);
    }
  };
  for (const directory of ['opensa-main/packages', 'opensa-main/apps/web/src', 'samp-web/src']) collect(directory);
  files.push('samp-web/scripts/verify-vehicle-lights-browser.cjs', 'samp-web/scripts/verify-vehicle-lights-browser.test.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
    'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}

async function main() {
  assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
  const root = path.resolve(__dirname, '../..');
  const fixture = fs.readFileSync(path.join(root, 'omp-server/gamemodes/derby.pwn'), 'utf8');
  assert.ok(fixture.includes('"/vplights '), 'Missing proof-only native /vplights setter; coordinate fixture owner before launching');
  for (const name of ['vehicle/vehicle-lamp.system.ts', 'plugins/mp/remote-vehicle-lights.ts'])
    assert.ok(fs.existsSync(path.join(root, 'opensa-main/packages/game/src', name)), 'Lights stage must be integrated before this gate: ' + name);
  const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Loopback-only proof');
  const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/vehicle-lights-browser'); fs.mkdirSync(output, { recursive: true });
  const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(root), commands: [], samples: [], native: [], screenshots: [], errors: [],
    scope: 'Two actual clients, sequential driver+unclaimed observer then passenger/driver claims. RPC24 explicit day-on/night-off, per-target unset fallback, engine/door preservation, interior, destroy/reuse and cleanup. Actual material/corona reads plus saved screenshots; no pixel/native parity claim.' };
  const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2)); save();
  const oracle = () => { const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs; };
  const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true,
    args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const contexts = [], pages = []; let environment = null;
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close().catch(() => {}); }, 300000);
  const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const focus = async (page) => { await page.bringToFront(); await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable()); };
  const command = async (page, text) => {
    await focus(page);
    const input = await page.evaluate(() => ({ inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus() })); assertInput(input);
    await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ who: pages.indexOf(page), text, input, at: new Date().toISOString() }); save(); await page.waitForTimeout(180);
  };
  let vehicleId;
  const seenCoronas = [new Set(), new Set()];
  const sample = async (label, expectations) => {
    const row = { label, clients: [], at: new Date().toISOString() };
    result.samples.push(row); save();
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]; await focus(page);
      // Real scene convergence is observed; no assumed exact scheduling delay.
      let state, failure;
      for (let attempt = 0; attempt < 50; attempt++) {
        state = await page.evaluate(readLights, vehicleId);
        try { assertInput(state.input); if (expectations) assertPresentation(state, { vehicleId, previouslyVisibleCoronas: [...seenCoronas[index]], ...expectations[index] }); failure = null; break; }
        catch (error) { failure = error; await page.waitForTimeout(100); }
      }
      row.clients.push(state); save(); if (failure) throw failure;
      for (const corona of state.target?.coronas ?? []) if (corona.visible) seenCoronas[index].add(corona.uuid);
    }
    console.log(JSON.stringify({ label, roles: row.clients.map((state) => state.role), lights: row.clients.map((state) => state.pool?.Params?.lights) }));
    return row;
  };
  const screenshot = async (label) => {
    for (let i = 0; i < pages.length; i++) { await focus(pages[i]); const name = `${label}-client${i}.png`; await pages[i].screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); }
  };
  const nativeCheck = async (tag, lights, baseline) => {
    await command(pages[0], '/vpcheck ' + tag);
    let check;
    for (let attempt = 0; attempt < 30; attempt++) {
      try { check = nativeParams(oracle(), result.ids[0], tag); break; } catch (error) { if (attempt === 29) throw error; await pages[0].waitForTimeout(100); }
    }
    if (baseline) assertNative(check, vehicleId, lights, baseline);
    result.native.push(check); save(); return check;
  };
  try {
    const suffix = String(Date.now()).slice(-6); result.ids = [];
    for (let i = 0; i < 2; i++) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); contexts.push(context);
      const page = await context.newPage(); pages.push(page);
      page.on('pageerror', (error) => { result.errors.push({ client: i, message: error.message, stack: error.stack }); save(); });
      page.on('console', (message) => { if (message.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram/i.test(message.text())) { result.errors.push({ client: i, message: message.text() }); save(); } });
      await page.goto(url.href); await click(page, 'Run Extended SA [local only]');
      const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
      await wait(page, () => !!window.__opensaObjects?.vehicleRootOf && !!window.__opensaWorld?.root && !!window.__opensaImportedVehicles && !!window.__opensaMp?.inputAvailable, null, 180000);
      await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
      await page.locator('input[placeholder="nickname"]').fill('lamps' + i + suffix); await click(page, 'Connect'); await click(page, 'SPAWN');
      await wait(page, () => window.__opensaMp.session().session === 'spawned');
      result.ids.push(await page.evaluate(() => window.__opensaMp.mp.localPlayerId()));
      await page.evaluate(() => {
        window.__vehicleLightsEvents = [];
        window.__vehicleLightsOff = window.__opensaMp.mp.onVehicleEvent((event) => {
          if (event.type !== 'params') return;
          window.__vehicleLightsEvents.push({ at: Date.now(), vehicleId: event.data.VehicleID, params: event.data.params });
          if (window.__vehicleLightsEvents.length > 64) window.__vehicleLightsEvents.shift();
        });
      });
    }
    const [owner, peer] = pages;
    const readReleaseWalk = async () => ({
      ...await owner.evaluate(readLights, vehicleId),
      ...await owner.evaluate(() => {
        const character = window.__opensaMp.character();
        return { character, floor: window.__opensaMp.probeGround(...character.bodyPosition) };
      }),
    });
    environment = await owner.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(owner, '/vcsetup'); await command(peer, '/vcpeer'); await command(owner, '/weather 0'); await command(owner, '/wtime 12');
    await command(owner, '/vcdriver ' + result.ids[0]);
    await wait(owner, () => window.__opensaMp.twin()?.passenger === false && window.__opensaMp.enterState().seated);
    vehicleId = await owner.evaluate(() => window.__opensaMp.twin().vehicleId); result.vehicleId = vehicleId;
    // The old /vcpeer spawn has a fence-clipped follow camera. Establish a real
    // road observer through ordinary native placement + actual walking/look input.
    await command(peer, '/ocside 1');
    await wait(peer, () => { const c = window.__opensaMp.character(); return c.grounded && Math.abs(c.bodyPosition[0] - 2450) < .15 && Math.abs(c.bodyPosition[1] + 1655) < .15; });
    await wait(peer, (id) => !!window.__opensaObjects.vehicleRootOf(id)?.children.length, vehicleId);
    const peerBody = () => peer.evaluate(() => ({ character: window.__opensaMp.character(),
      floor: window.__opensaMp.probeGround(...window.__opensaMp.character().bodyPosition) }));
    result.peerRoadView = { before: await peerBody(), walks: [], looks: [] }; save();
    await focus(peer); await peer.evaluate(() => document.activeElement?.blur());
    const roadCar = await peer.evaluate((id) => {
      const wrapper = window.__opensaObjects.vehicleRootOf(id), point = wrapper.getWorldPosition(wrapper.position.clone());
      return [point.x, -point.z, point.y];
    }, vehicleId);
    // Route beside the car before going north; live camera-relative axes can rotate
    // during a held strafe, so select an ordinary key from current world direction.
    for (const offset of [[1.8,0],[1.8,6]]) {
      const target = [roadCar[0] + offset[0], roadCar[1] + offset[1]];
      let reached = false;
      for (let step = 0; step < 80; step++) {
        const before = await peerBody();
        const delta = target.map((v,i) => v - before.character.bodyPosition[i]);
        if (Math.hypot(...delta) < .4) { reached = true; break; }
        const direction = await peer.evaluate(() => {
          const camera = window.__opensaMarkers.camera, d = camera.getWorldDirection(camera.position.clone());
          return [d.x,-d.z];
        });
        const length = Math.hypot(...direction); assert.ok(length > .01);
        const forward = direction.map(v => v / length), right = [forward[1],-forward[0]];
        const candidates = [['KeyW',forward],['KeyS',forward.map(v=>-v)],['KeyD',right],['KeyA',right.map(v=>-v)]];
        candidates.sort((a,b) => b[1].reduce((sum,v,i)=>sum+v*delta[i],0) - a[1].reduce((sum,v,i)=>sum+v*delta[i],0));
        const key = candidates[0][0]; assertInput(await peer.evaluate(() => ({inputAvailable:window.__opensaMp.inputAvailable(),hidden:document.hidden,hasFocus:document.hasFocus()})));
        await peer.keyboard.down(key); try { await peer.waitForTimeout(250); } finally { await peer.keyboard.up(key); }
        const after = await peerBody(); result.peerRoadView.walks.push({ key, duration:250, target, direction, before, after }); save();
      }
      assert.ok(reached, 'Actual ordinary road navigation must reach its clear front-view waypoint');
    }
    await wait(peer, () => window.__opensaMp.character().grounded);
    result.peerRoadView.after = await peerBody();
    const peerFrom = result.peerRoadView.before.character.bodyPosition, peerTo = result.peerRoadView.after.character.bodyPosition;
    result.peerRoadView.horizontalTravel = Math.hypot(peerTo[0] - peerFrom[0], peerTo[1] - peerFrom[1]);
    assert.ok(result.peerRoadView.horizontalTravel > 2, 'Actual observer must walk into a clear road view');
    for (let step = 0; step < 24; step++) {
      const view = await peer.evaluate((id) => {
        const wrapper = window.__opensaObjects.vehicleRootOf(id);
        const point = wrapper.getWorldPosition(wrapper.position.clone());
        const c = window.__opensaCamera.snapshot(), camera = window.__opensaMarkers.camera;
        const direction = camera.getWorldDirection(camera.position.clone());
        return { point: [point.x, -point.z, point.y + .25], pivot: c.lastQuery.origin,
          direction: [direction.x, -direction.z, direction.y], camera: c.position };
      }, vehicleId);
      const delta = view.point.map((v,i) => v - view.pivot[i]), length = Math.hypot(...delta), n = delta.map(v => v / length);
      const rawYaw = Math.atan2(-n[0],n[1]) - Math.atan2(-view.direction[0],view.direction[1]);
      const yaw = Math.atan2(Math.sin(rawYaw),Math.cos(rawYaw));
      const polar = Math.acos(Math.max(-1,Math.min(1,-n[2]))) - Math.acos(Math.max(-1,Math.min(1,-view.direction[2])));
      view.look = [Math.round(Math.max(-120,Math.min(120,-yaw/.004))), Math.round(Math.max(-120,Math.min(120,-polar/.004)))];
      result.peerRoadView.looks.push(view); save();
      if (Math.abs(yaw) < .012 && Math.abs(polar) < .012) break;
      await peer.evaluate(([movementX,movementY]) => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove',
        { bubbles:true,pointerType:'mouse',pointerId:1,isPrimary:true,button:-1,buttons:0,movementX,movementY })), view.look);
      await peer.waitForTimeout(100);
    }
    await command(owner, '/vpengine 0'); await command(owner, '/vpdoors 1');
    const baseline = await nativeCheck('lights-baseline'); assert.equal(baseline.engine, 0); assert.equal(baseline.doors, 1);
    const phase = async (label, hour, lights, roles, expectedOn) => {
      await command(owner, '/wtime ' + hour); await command(owner, '/vplights ' + lights);
      await nativeCheck(label, lights, baseline);
      const row = await sample(label, roles.map((role, i) => ({ role, lights, on: expectedOn[i], requireFrame: i === 1 && ['day-explicit-on','night-explicit-off'].includes(label) })));
      for (const state of row.clients) {
        assert.ok(state.events.some((event) => event.vehicleId === vehicleId && event.params.lights === lights), 'Actual received RPC24 event witness');
        assert.ok(Math.abs(state.world.time / 60 - hour) < .3, 'Actual received RPC94 hour');
      }
      return row;
    };
    await phase('day-explicit-on', 12, 1, ['driver', 'remote'], [true, true]); await screenshot('day-explicit-on');
    await phase('night-explicit-off', 23, 0, ['driver', 'remote'], [false, false]); await screenshot('night-explicit-off');
    await phase('night-unset', 23, -1, ['driver', 'remote'], [true, false]);
    await phase('day-unset', 12, -1, ['driver', 'remote'], [false, false]);
    await command(owner, '/pmseat ' + result.ids[0] + ' -1'); await command(peer, '/pmseat ' + result.ids[0] + ' 0'); await command(owner, '/pmseat ' + result.ids[0] + ' 1');
    await phase('passenger-claimed-day-on', 12, 1, ['passenger', 'driver'], [true, true]); await screenshot('passenger-claimed-day-on');
    await phase('passenger-claimed-night-off', 23, 0, ['passenger', 'driver'], [false, false]);
    await command(owner, '/pmseat ' + result.ids[0] + ' -1');
    await wait(owner, () => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
    await focus(owner); await owner.evaluate(() => document.activeElement?.blur());
    result.releaseWalk = { before: await readReleaseWalk(), steps: [] }; save();
    for (const [key, duration] of [['KeyD', 2500], ['KeyW', 1200]]) {
      const before = await readReleaseWalk(); assertInput(before.input);
      await owner.keyboard.down(key);
      try { await owner.waitForTimeout(duration); } finally { await owner.keyboard.up(key); }
      const after = await readReleaseWalk(); assertInput(after.input);
      result.releaseWalk.steps.push({ key, duration, before, after }); save();
    }
    await wait(owner, () => window.__opensaMp.character().grounded);
    result.releaseWalk.after = await readReleaseWalk();
    const from = result.releaseWalk.before.character.bodyPosition, to = result.releaseWalk.after.character.bodyPosition;
    result.releaseWalk.horizontalTravel = Math.hypot(to[0] - from[0], to[1] - from[1]); save();
    assert.ok(result.releaseWalk.horizontalTravel > .8, 'Actual RPC71-released capsule must walk clear of the carrying car');
    const released = result.releaseWalk.after;
    assert.equal(released.character.grounded, true, 'Released/walked capsule must be grounded');
    assert.ok(Number.isFinite(released.floor), 'Actual authored support required after release walk');
    result.releaseWalk.clearance = to[2] - released.floor;
    result.releaseWalk.expectedClearance = released.character.halfExtents[2] + .02;
    assert.ok(Math.abs(result.releaseWalk.clearance - result.releaseWalk.expectedClearance) < .12,
      'Actual released capsule clearance must match half-height plus skin after walking'); save();
    await phase('passenger-release-remote', 12, 1, ['remote', 'driver'], [true, true]);
    await command(owner, '/int 5'); await wait(owner, () => window.__opensaWorld.snapshot().interior === 5 && window.__opensaMp.twin() === null);
    const hidden = await sample('interior-hidden');
    const remote = hidden.clients[0].remote;
    assert.ok(remote === null || remote.visible === false, 'Wrong-interior remote must be absent or hidden');
    if (remote) assert.ok(remote.materials.every((material) => material.color === 0), 'Wrong-interior lamp emission suppressed');
    const hiddenBefore = result.samples.find((row) => row.label === 'passenger-release-remote').clients[0];
    for (const corona of hiddenBefore.target.coronas.filter((entry) => entry.visible))
      assert.ok(!hidden.clients[0].allCoronas.some((entry) => entry.uuid === corona.uuid && entry.visible), 'Wrong-interior old corona suppressed');
    await command(owner, '/int 0'); await phase('interior-return', 12, 1, ['remote', 'driver'], [true, true]);
    const before = await sample('before-destroy', [{ role: 'remote', lights: 1, on: true }, { role: 'driver', lights: 1, on: true }]);
    await command(owner, '/dcdestroy');
    for (const page of pages) await wait(page, (id) => !window.__opensaMp.mp.vehiclesOf().has(id) && window.__opensaObjects.vehicleRootOf(id) === null && window.__opensaMp.twin() === null, vehicleId);
    const retired = await sample('authoritative-destroy');
    for (let i = 0; i < 2; i++) assertRetired(before.clients[i], retired.clients[i]);
    await command(owner, '/pmreuse');
    const reuse = [...oracle().matchAll(/\[pmreuse\] player=(\d+) old=(\d+) new=(\d+) model=560/g)].filter((row) => +row[1] === result.ids[0]).pop();
    assert.ok(reuse, 'Native reuse marker required'); assert.equal(+reuse[3], vehicleId, 'This same-ID lifetime gate requires actual ID reuse');
    for (const page of pages) await wait(page, (id) => window.__opensaMp.mp.vehiclesOf().has(id) && !!window.__opensaObjects.vehicleRootOf(id)?.children.length, vehicleId);
    await command(owner, '/vpengine 0'); await command(owner, '/vpdoors 1'); await command(owner, '/vplights -1');
    const replacement = await sample('same-id-replacement-unset', [{ role: 'remote', lights: -1, on: false }, { role: 'remote', lights: -1, on: false }]);
    for (let i = 0; i < 2; i++) {
      assertReplacement(before.clients[i], replacement.clients[i]);
    }
    await screenshot('same-id-replacement-unset');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); console.error(result.failure); process.exitCode = 1;
    await screenshot('failure').catch(() => {});
  } finally {
    if (environment && pages[0]) {
      await command(pages[0], '/weather ' + environment.weather).catch(() => {});
      await command(pages[0], '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {});
    }
    if (pages[0]) await command(pages[0], '/voclear').catch(() => {});
    result.cleanup = [];
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      await page.evaluate(() => { window.__vehicleLightsOff?.(); delete window.__vehicleLightsOff; }).catch(() => {});
      if (await page.evaluate(() => window.__opensaMp.session().connection === 'online').catch(() => false)) {
        await click(page, 'Disconnect').catch(() => {});
        await wait(page, () => window.__opensaMp.session().connection === 'closed').catch(() => {});
      }
      await wait(page, (id) => window.__opensaMp.session().connection === 'closed' && window.__opensaMp.twin() === null &&
        window.__opensaMp.mp.vehiclesOf().size === 0 && window.__opensaObjects.vehicleRootOf(id) === null &&
        !window.__opensaWorld.root.children.some((node) => node.name === 'HeadlightCorona' && node.visible), vehicleId, 10000).catch(() => {});
      const cleanup = await page.evaluate((id) => ({ session: window.__opensaMp.session(), twin: window.__opensaMp.twin(),
        poolSize: window.__opensaMp.mp.vehiclesOf().size, hasTargetWrapper: window.__opensaObjects.vehicleRootOf(id) !== null,
        visibleCoronas: window.__opensaWorld.root.children.filter((node) => node.name === 'HeadlightCorona' && node.visible).length }), vehicleId).catch((error) => ({ error: error.message }));
      result.cleanup.push({ client: i, ...cleanup });
    }
    clearTimeout(bound);
    for (const context of contexts) await context.close().catch(() => {});
    await browser.close();
    result.finishedAt = new Date().toISOString();
    try {
      result.sourceHashesAfter = hashes(root); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'Source/fixture/asset manifest freeze');
      assert.equal(result.errors.length, 0, 'No page/shader errors');
      if (result.completed) for (const row of result.cleanup) { assert.ok(!row.error); assert.equal(row.session.connection, 'closed'); assert.equal(row.twin, null); assert.equal(row.poolSize, 0); assert.equal(row.hasTargetWrapper, false); assert.equal(row.visibleCoronas, 0); }
      oracle();
    } catch (error) { result.failure = (result.failure ? result.failure + '\n' : '') + (error.stack || String(error)); result.completed = false; process.exitCode = 1; }
    save();
  }
  if (!result.completed) throw new Error('Lights proof did not complete: ' + result.failure);
}

module.exports = { assertFrontView, assertInFrame, assertInput, nativeParams, assertNative, assertPresentation, assertRetired, assertReplacement, readLights };
if (require.main === module) {
  if (process.argv.includes('--help')) {
    console.log('Usage: caffeinate -d -i -s node scripts/verify-vehicle-lights-browser.cjs');
    console.log('Prepared only: requires integrated lights stage and compiled native /vplights <-1|0|1>, /vpengine /vpdoors /vpcheck, /vc* /pm* /int /wtime fixtures. Two actual clients, bounded300s, no source/state/transform injection.');
    console.log('Records actual tagged emission/coronas plus screenshots; screenshots need visual review, counters do not prove pixels. Overrides ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE.');
  } else main().catch((error) => { console.error(error.stack || String(error)); process.exitCode = 1; });
}
