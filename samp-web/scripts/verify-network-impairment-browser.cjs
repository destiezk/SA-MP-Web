/** Prepared isolated browser acceptance gate. Run only after runtime freeze and
 * the shared server/browser proof slot is released. No packets or poses injected.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const CASES = Object.freeze([
  { name: 'direct', profile: 'direct' },
  { name: 'loss1', profile: 'loss1' },
  { name: 'reorder2', profile: 'reorder2' },
  { name: 'jitter80', profile: 'jitter80' },
  // Explicit custom timing: default burst200 stays at +1000ms in socket tests.
  { name: 'burstMoving200', profile: 'burst200', burstStartMs: 60000 },
  { name: 'duplicate1', profile: 'duplicate1' },
]);
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
function followMetrics(row) {
  const d = row.driver.active, p = row.passenger.active;
  assert.ok(d && p && row.passenger.twin?.passenger === true, 'both chassis and passenger authority required');
  assert.ok(row.driver.twin?.passenger === false, 'driver authority required');
  const values = [...d.position, ...p.position, ...row.passenger.rider, ...row.passenger.camera, ...d.quaternion, ...p.quaternion];
  assert.ok(values.every(Number.isFinite), 'finite actual displayed/body/rider/camera poses required');
  return {
    bodyGap: distance(d.position, p.position), riderGap: distance(row.passenger.rider, p.position),
    characterGap: distance(row.passenger.character.position, p.position), cameraGap: distance(row.passenger.camera, p.position),
    renderedGap: Math.min(...row.passenger.rendered.filter((car) => car.model === 'sultan').map((car) => distance(car.position, p.position))),
    rotationDot: Math.abs(d.quaternion.reduce((sum, v, i) => sum + v * p.quaternion[i], 0)),
  };
}
function assertFollow(row, converged = false) {
  const m = followMetrics(row);
  assert.ok(m.bodyGap < (converged ? 1.3 : 6), 'actual passenger chassis must follow driver within bounded delay');
  assert.ok(m.riderGap < 2.5 && m.characterGap < 2.5 && m.cameraGap < 16, 'actual rider/character/camera follow chassis');
  assert.ok(m.renderedGap < .04, 'actual rendered Sultan follows physical body');
  assert.ok(m.rotationDot > (converged ? .98 : .8), 'actual passenger chassis follows driver rotation');
  return m;
}
function assertNativeCallbacks(logs, driverId, passengerId, vehicleId) {
  const count = (regex) => [...logs.matchAll(regex)].length;
  assert.equal(count(new RegExp(`\\[enter\\] ${driverId} vehicle=${vehicleId} passenger=0$`, 'gm')), 1, 'native driver enter callback exactly once');
  assert.equal(count(new RegExp(`\\[enter\\] ${passengerId} vehicle=${vehicleId} passenger=1$`, 'gm')), 1, 'native passenger enter callback exactly once');
  assert.equal(count(new RegExp(`\\[exit\\] ${passengerId} vehicle=${vehicleId}$`, 'gm')), 1, 'native passenger exit callback exactly once');
}
function assertReliableCommands(logs, commands) {
  const counts = new Map();
  for (const { text } of commands) counts.set(text, (counts.get(text) ?? 0) + 1);
  const lines = logs.split(/\r?\n/);
  for (const [text, expected] of counts)
    assert.equal(lines.filter((line) => line.endsWith('[cmd] ' + text)).length, expected, 'native reliable command callback count: ' + text);
}
function burstPlan(connections, startMs) {
  assert.equal(connections.length, 2);
  const starts = connections.map((row) => row.openedAtMs + startMs);
  assert.ok(Math.max(...starts) - Math.min(...starts) < 2000, 'browser connections too far apart for a bounded road trace');
  // openedAtMs precedes direction construction by a small synchronous interval.
  // Actual loss sample timestamps are captured separately; these are planning times.
  return { approximateStartsMs: starts, driveAtMs: Math.min(...starts) - 600,
    driveForMs: Math.max(...starts) - Math.min(...starts) + 1700, observeAtMs: Math.max(...starts) + 400 };
}
function assertActiveInput(witness) {
  assert.ok(witness.inputAvailable === true && witness.hidden === false && witness.hasFocus === true,
    'keyboard phase requires visible focused gameplay with input available');
}
function assertProfileEffects(name, network) {
  const fixture = CASES.find((c) => c.name === name); assert.ok(fixture, 'known independent profile required');
  assert.equal(network.connections.length, 2);
  assert.ok(network.connections.every((row) => row.profile === fixture.profile), 'relay route must match the independent profile');
  const expected = { delayMs: 0, jitterMs: 0, lossRate: 0, duplicateRate: 0, reorderRate: 0, reorderHoldMs: 100,
    ...(name === 'loss1' ? { lossRate: .01 } : {}),
    ...(name === 'reorder2' ? { reorderRate: .02 } : {}),
    ...(name === 'duplicate1' ? { duplicateRate: .01 } : {}),
    ...(name === 'jitter80' ? { delayMs: 80, jitterMs: 30 } : {}),
    ...(name === 'burstMoving200' ? { lossBurst: { startMs: 60000, durationMs: 200 } } : {}),
  };
  const directions = network.connections.flatMap((row) => [row.clientToBridge, row.bridgeToClient]);
  assert.ok(directions.length === 4 && directions.every((d) => d.received > 100 && d.written > 50), 'both real links/directions must carry sufficient datagrams');
  for (const d of directions) {
    assert.deepEqual(d.profile, expected, 'actual scheduler configuration must match the independent profile');
    for (const key of ['modifiedPayloads', 'writeFailures', 'forwardFailures', 'rejected']) assert.equal(d[key], 0, key + ' must remain zero');
    if (name !== 'loss1') assert.equal(d.lost, 0, 'unexpected random loss');
    if (name !== 'burstMoving200') assert.equal(d.burstLost, 0, 'unexpected burst loss');
    if (name !== 'reorder2') { assert.equal(d.selectedHolds, 0, 'unexpected reorder hold'); assert.equal(d.reorderedDeliveries, 0, 'unexpected actual inversion'); }
    if (name !== 'duplicate1') { assert.equal(d.selectedDuplicates, 0, 'unexpected selected duplication'); assert.equal(d.duplicatesForwarded, 0, 'unexpected actual duplicate'); }
  }
  const sum = (key) => directions.reduce((n, d) => n + d[key], 0);
  if (name === 'loss1') assert.ok(sum('lost') > 0, 'actual datagram loss must occur');
  if (name === 'reorder2') assert.ok(sum('reorderedDeliveries') > 0, 'actual inversions required, selected holds alone are insufficient');
  if (name === 'duplicate1') assert.ok(sum('duplicatesForwarded') > 0, 'actual complete duplicate copies required');
  if (name === 'burstMoving200') assert.ok(directions.every((d) => d.burstLost > 0), 'moving burst must drop actual traffic on every direction');
  const jitterTiming = [];
  if (name === 'jitter80') for (const [direction, d] of directions.entries()) {
    const samples = d.samples.filter((s) => s.kind === 'forwarded' &&
      [s.receivedMs, s.scheduledMs, s.deliveredMs, s.requestedDelayMs].every(Number.isFinite) &&
      s.requestedDelayMs >= 50 && s.requestedDelayMs <= 110 &&
      s.scheduledMs + 1e-6 >= s.receivedMs + s.requestedDelayMs && s.deliveredMs + 1e-6 >= s.scheduledMs);
    assert.ok(samples.length > 0, 'actual scheduled and elapsed jitter delay witness required on every direction');
    // FIFO clamping and timer overshoot may increase elapsed time; neither has a 110ms ceiling.
    const elapsed = samples.map((s) => s.deliveredMs - s.receivedMs);
    jitterTiming.push({ direction, samples: samples.length, minimumElapsedMs: Math.min(...elapsed), maximumElapsedMs: Math.max(...elapsed) });
  }
  return { jitterTiming };
}
function assertClosed(network) {
  for (const key of ['pendingBytes', 'pendingDatagrams', 'ownedTimers', 'serverClients', 'activeSocketPeers', 'incomingTcpSockets', 'incomingHandshakes']) assert.equal(network[key], 0, `${key} must drain`);
  assert.equal(network.mode, 'closed'); assert.deepEqual(network.errors, []);
  assert.ok(network.connections.every((row) => row.clientClosed && row.upstreamClosed));
}
async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage (after runtime freeze and exclusive proof slot): caffeinate -d -i -s node scripts/verify-network-impairment-browser.cjs [--profile direct|loss1|reorder2|jitter80|burstMoving200|duplicate1]');
    console.log('Default: independent profiles in that order, fresh relay and two browser clients for each. Ordinary join/spawn, driver/passenger motion, reliable native markers, callbacks and disconnect. No packet/state injection.');
    console.log('Requires existing local app/assets/bridge8765/open.mp7777 and derby /vcsetup /vcpeer /voinit /vcdriver /vopass /pmtrace /pmcheck. Overrides: ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE.');
    return;
  }
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--profile' && CASES.some((c) => c.name === args[1])), 'unexpected arguments; use --help');
  const cases = args.length ? CASES.filter((c) => c.name === args[1]) : CASES;
  const root = path.resolve(__dirname, '../..');
  const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/network-impairment-browser');
  const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
  assert.ok(['http:', 'https:'].includes(appUrl.protocol));
  const { require: tsxRequire } = require('tsx/cjs/api');
  const { createDatagramImpairmentRelay } = tsxRequire('./datagram-impairment-relay.ts', __filename);
  const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
  const sources = [];
  const collect = (folder) => {
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const name = folder + '/' + entry.name;
      if (entry.isDirectory()) collect(name);
      else if (/\.(?:ts|tsx|js|jsx|cjs)$/.test(name)) sources.push(name);
    }
  };
  for (const folder of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) collect(folder);
  sources.push('omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json', 'samp-web/scripts/datagram-impairment.ts', 'samp-web/scripts/datagram-impairment-relay.ts', 'samp-web/scripts/verify-network-impairment-browser.cjs', 'samp-web/scripts/combat-latency-relay.cjs');
  const hashes = () => Object.fromEntries(sources.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
  fs.mkdirSync(output, { recursive: true });
  const result = { startedAt: new Date().toISOString(), preparedOnly: false, scope: 'Two actual clients per independent loopback datagram profile; ordinary UI/native commands; bounded chassis/rider/camera follow and convergence, reliable native actions once, graceful disconnect and relay resource cleanup. No bullet/211 latest-exact/WAN fidelity claim.', sourceHashesBefore: hashes(), profiles: [], errors: [] };
  const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
  let browser = null, relay = null, contexts = [], activeCase = null;
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser?.close(); void relay?.close(); }, 20 * 60 * 1000);
  const oracle = (row) => {
    const args = ['logs', '--since', row.startedAt, 'omp-server'];
    const logs = execFileSync('docker', args, { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    fs.writeFileSync(path.join(output, row.name, 'server-oracle.log'), logs);
    row.serverOracle = { executable: 'docker', args }; return logs;
  };
  try {
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true, args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    for (const fixture of cases) {
      const suffix = Date.now().toString().slice(-7);
      const row = { name: fixture.name, relayProfile: fixture.profile, seed: 4200 + CASES.indexOf(fixture) * 10, startedAt: new Date().toISOString(), driverName: 'nid' + suffix, passengerName: 'nip' + suffix, commands: [], samples: [], inputPhases: [], serverChecks: [], networks: [], errors: [] };
      activeCase = row; result.profiles.push(row); fs.mkdirSync(path.join(output, row.name), { recursive: true }); save();
      contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
      const [driver, passenger] = await Promise.all(contexts.map((c) => c.newPage()));
      const who = (page) => page === driver ? 'driver' : 'passenger';
      const wait = (page, fn, arg, timeout = 45000) => page.waitForFunction(fn, arg, { timeout });
      const click = async (page, name) => { const b = page.getByRole('button', { name, exact: true }); await b.waitFor({ timeout: 45000 }); await b.click(); };
      const command = async (page, text) => {
        await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter');
        row.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(350);
      };
      const preload = async (page) => {
        page.on('pageerror', (error) => { row.errors.push({ who: who(page), message: error.message, stack: error.stack }); save(); });
        page.on('console', (message) => { if (message.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram|shader.*error/i.test(message.text())) { row.errors.push({ who: who(page), message: message.text() }); save(); } });
        await page.goto(appUrl.href); await click(page, 'Run Extended SA [local only]');
        const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
        await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaVehicles && !!window.__opensaPlayerAttachments?.localRoot && !!window.__opensaMarkers?.camera, null, 180000);
        await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
      };
      // Expensive asset boot completes before the relay's bounded lifetime begins.
      await Promise.all([preload(driver), preload(passenger)]);
      relay = await createDatagramImpairmentRelay({ seed: row.seed, ...(fixture.burstStartMs ? { profileOverrides: { burst200: { lossBurst: { startMs: fixture.burstStartMs, durationMs: 200 } } } } : {}) });
      row.configuredProfile = fixture.burstStartMs ? { name: 'burstMoving200', lossBurst: { startMs: fixture.burstStartMs, durationMs: 200 } } : fixture.name;
      const connect = async (page, name) => {
        await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connection settings ▾');
        await page.getByTestId('mp-bridge-url').fill(relay.url(fixture.profile)); await page.getByTestId('mp-transport').selectOption('websocket');
        await click(page, 'Connect'); await click(page, 'SPAWN'); await wait(page, () => window.__opensaMp.session().session === 'spawned');
        await command(page, page === driver ? '/vcsetup' : '/vcpeer'); await command(page, '/voinit');
        await wait(page, () => window.__opensaMp.character().grounded && window.__opensaMp.vitals().health === 100 && window.__opensaMp.vitals().armour === 50);
      };
      const read = (page) => page.evaluate(() => {
        const mp = window.__opensaMp, camera = window.__opensaMarkers.camera;
        return { input: { inputAvailable: mp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus() }, localId: mp.mp.localPlayerId(), session: mp.session(), character: mp.character(), vitals: mp.vitals(), twin: mp.twin(), enterState: mp.enterState(), seating: mp.localSeating(), active: window.__opensaVehicles.snapshot().active,
          rider: window.__opensaPlayerAttachments.localRoot.position.toArray(), camera: [camera.position.x, -camera.position.z, camera.position.y],
          rendered: window.__opensaImportedVehicles.snapshot().vehicles.map((car) => ({ model: car.model, position: car.position })), pool: [...mp.mp.vehiclesOf().values()] };
      });
      const sample = async (tag, alignment = true, converged = false) => {
        const [d, p] = await Promise.all([read(driver), read(passenger)]);
        const network = relay.snapshot();
        if (fixture.burstStartMs) {
          row.burstObservedTimes ??= network.connections.map((c) => ({ id: c.id, clientToBridge: [], bridgeToClient: [] }));
          for (const c of network.connections) for (const direction of ['clientToBridge', 'bridgeToClient']) {
            const observed = row.burstObservedTimes.find((entry) => entry.id === c.id)[direction];
            for (const entry of c[direction].samples.filter((s) => s.kind === 'burst')) {
              if (!observed.some((s) => s.sequence === entry.sequence) && observed.length < 256)
                observed.push({ sequence: entry.sequence, receivedMs: entry.receivedMs, sha256: entry.sha256 });
            }
          }
        }
        const s = { tag, at: new Date().toISOString(), relayElapsedMs: network.elapsedMs, driver: d, passenger: p };
        row.samples.push(s); if (alignment) s.metrics = assertFollow(s, converged); save(); return s;
      };
      const check = async (page, tag) => {
        await command(page, '/pmcheck ' + tag);
        let found;
        for (let n = 0; n < 50 && !found; n++) {
          const logs = oracle(row); const expression = /\[pmcheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) interior=(\d+) pos=([^ ]+) car=([^ ]+) quat=([^ ]+) velocity=([^ ]+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) updates=(\d+),(\d+),(\d+)/g;
          const matches = [...logs.matchAll(expression)].filter((m) => +m[1] === (page === driver ? row.driverId : row.passengerId) && m[2] === tag);
          assert.ok(matches.length <= 1, 'reliable tagged server action duplicated');
          found = matches[0]; if (!found) await page.waitForTimeout(100);
        }
        assert.ok(found, 'reliable tagged native server action missing: ' + tag);
        const vector = (v) => v.split(',').map(Number);
        const state = { who: who(page), tag, playerId: +found[1], state: +found[3], vehicleId: +found[4], seat: +found[5], interior: +found[6], position: vector(found[7]), car: vector(found[8]), quaternion: vector(found[9]), velocity: vector(found[10]), keys: +found[11], upDown: +found[12], leftRight: +found[13], driverUpdates: +found[14], passengerUpdates: +found[15], footUpdates: +found[16] };
        row.serverChecks.push(state); save(); return state;
      };
      const inputPhase = async (page, phase, names) => {
        const witness = await page.evaluate(() => ({ inputAvailable: window.__opensaMp.inputAvailable(), hidden: document.hidden, hasFocus: document.hasFocus(), at: Date.now() }));
        row.inputPhases.push({ who: who(page), phase, names: [...names], ...witness }); save();
        assertActiveInput(witness); return witness;
      };
      const keys = async (names, duration) => {
        await driver.bringToFront();
        await wait(driver, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
        await driver.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
        await inputPhase(driver, 'before-keydown', names);
        for (const name of names) await driver.keyboard.down(name);
        try { await driver.waitForTimeout(duration); await inputPhase(driver, 'held-before-keyup', names); }
        finally { for (const name of names.toReversed()) await driver.keyboard.up(name); }
        await inputPhase(driver, 'after-keyup', names);
      };
      const trace = async (tag, names, duration) => {
        await Promise.all([keys(names, duration), (async () => {
          const end = Date.now() + duration;
          while (Date.now() < end) { await passenger.waitForTimeout(150); await sample(tag); }
        })()]);
      };
      const waitRelay = async (timeMs) => {
        while (relay.snapshot().elapsedMs < timeMs) await driver.waitForTimeout(Math.min(250, timeMs - relay.snapshot().elapsedMs));
      };
      await Promise.all([connect(driver, row.driverName), connect(passenger, row.passengerName)]);
      let state = await sample('spawned', false); row.driverId = state.driver.localId; row.passengerId = state.passenger.localId;
      await wait(driver, () => [...window.__opensaMp.mp.vehiclesOf().values()].some((v) => v.ModelID === 560));
      await wait(passenger, () => [...window.__opensaMp.mp.vehiclesOf().values()].some((v) => v.ModelID === 560));
      row.vehicleId = (await read(driver)).pool.find((v) => v.ModelID === 560).VehicleID;
      await command(driver, '/vcdriver ' + row.driverId); await wait(driver, () => window.__opensaMp.twin()?.passenger === false && window.__opensaMp.enterState().seated);
      await command(passenger, '/vopass ' + row.driverId); await wait(passenger, () => window.__opensaMp.twin()?.passenger === true && window.__opensaMp.enterState().seated);
      await passenger.waitForTimeout(1000); const initial = await sample('seated', true, true);
      const tag = fixture.name + suffix;
      const seatedDriver = await check(driver, tag + 'd0'), seatedPassenger = await check(passenger, tag + 'p0');
      assert.equal(seatedDriver.state, 2); assert.equal(seatedDriver.seat, 0); assert.equal(seatedPassenger.state, 3); assert.equal(seatedPassenger.seat, 1);
      assert.equal(seatedDriver.vehicleId, row.vehicleId); assert.equal(seatedPassenger.vehicleId, row.vehicleId);
      await command(driver, '/pmtrace'); await command(passenger, '/pmtrace');
      if (fixture.burstStartMs) {
        row.burstPlan = burstPlan(relay.snapshot().connections, fixture.burstStartMs);
        assert.ok(relay.snapshot().elapsedMs < row.burstPlan.driveAtMs - 1000, 'setup missed the custom moving burst window');
        await waitRelay(row.burstPlan.driveAtMs);
        await trace('moving-through-custom-burst', ['KeyW'], row.burstPlan.driveForMs);
        row.burstObservation = relay.snapshot();
        // Preserve actual bounded samples now, before the rolling diagnostics age out.
        // sample() retained unique actual loss timestamps/hashes during the trace.
        assert.ok(row.burstObservedTimes.every((c) => c.clientToBridge.length > 0 && c.bridgeToClient.length > 0), 'actual per-direction burst timestamps missing');
      } else {
        await trace('accelerating', ['KeyW'], 1000); await trace('turning', ['KeyW', 'KeyA'], 300);
      }
      await trace('braking', ['Space'], 1400); await driver.waitForTimeout(1000);
      state = await sample('post-network-convergence', true, true);
      row.motion = { driverTravel: distance(initial.driver.active.position, state.driver.active.position), passengerTravel: distance(initial.passenger.active.position, state.passenger.active.position),
        maxBodyGap: Math.max(...row.samples.filter((s) => s.metrics).map((s) => s.metrics.bodyGap)), finalBodyGap: state.metrics.bodyGap };
      assert.ok(row.motion.driverTravel > 5 && row.motion.passengerTravel > 5, 'real throttle must move both displayed chassis more than 5m');
      const movedDriver = await check(driver, tag + 'd1'), movedPassenger = await check(passenger, tag + 'p1');
      assert.equal(movedDriver.state, 2); assert.equal(movedDriver.seat, 0); assert.equal(movedPassenger.state, 3); assert.equal(movedPassenger.seat, 1);
      assert.equal(movedDriver.vehicleId, row.vehicleId); assert.equal(movedPassenger.vehicleId, row.vehicleId);
      assert.ok(movedDriver.driverUpdates > 15 && movedPassenger.passengerUpdates > 15, 'native server receives ordinary role-specific updates');
      assert.equal(movedPassenger.driverUpdates, 0, 'passenger never assumes driver simulation authority'); assert.equal(movedPassenger.footUpdates, 0);
      // Compare native seat/body to a converged render; unreliable 211 is deliberately
      // not required to contain the exact latest rider payload under packet loss.
      assert.ok(distance(movedDriver.car, state.driver.active.position) < 1.3 && distance(movedPassenger.car, state.passenger.active.position) < 1.3);
      // Fresh bounded native trace makes the first post-exit207 independently observable
      // even if the earlier moving trace reached its250-update cap.
      await command(passenger, '/pmtrace');
      await passenger.bringToFront();
      await wait(passenger, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
      await passenger.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
      await inputPhase(passenger, 'before-passenger-exit-keydown', ['Enter']);
      await passenger.keyboard.down('Enter'); try { await passenger.waitForTimeout(90); } finally { await passenger.keyboard.up('Enter'); }
      await inputPhase(passenger, 'after-passenger-exit-keyup', ['Enter']);
      await wait(passenger, () => window.__opensaMp.twin() === null && !window.__opensaMp.enterState().busy);
      row.exitCompleted = await read(passenger); save();
      // Local task completion can precede the first delayed207 at the native server.
      // Observe actual received on-foot sync before asking the reliable getter;
      // neither a local flag nor the154 callback substitutes for that packet.
      for (let n = 0; n < 100 && !row.nativeExitReceived; n++) {
        const logs = oracle(row), lines = logs.split(/\r?\n/);
        const start = lines.findLastIndex((line) => line.includes(`[pmcheck] player=${row.passengerId} tag=trace-start `));
        assert.ok(start >= 0, 'fresh native exit trace marker required');
        row.nativeExitReceived = lines.slice(start + 1).find((line) => line.includes(`[pmcheck] player=${row.passengerId} tag=received-sync state=1 vehicle=0 seat=-1 `));
        if (!row.nativeExitReceived) await passenger.waitForTimeout(100);
      }
      assert.ok(row.nativeExitReceived, 'native first207 must arrive after actual passenger exit'); save();
      const exited = await check(passenger, tag + 'exit'); assert.equal(exited.state, 1); assert.equal(exited.seat, -1);
      await passenger.screenshot({ path: path.join(output, row.name, 'passenger-after-network-motion.png'), style: '.sa-capture{visibility:hidden!important}' });
      // Give duplicate/retransmitted reliable datagrams time to expose extra callbacks.
      await driver.waitForTimeout(1000);
      assertNativeCallbacks(oracle(row), row.driverId, row.passengerId, row.vehicleId);
      row.networkBeforeDisconnect = relay.snapshot(); row.profileEffects = assertProfileEffects(fixture.name, row.networkBeforeDisconnect);
      await Promise.all([click(driver, 'Disconnect'), click(passenger, 'Disconnect')]);
      await Promise.all([wait(driver, () => window.__opensaMp.session().connection === 'closed'), wait(passenger, () => window.__opensaMp.session().connection === 'closed')]);
      // RakNet's graceful disconnect is itself impaired. Wait for independent native
      // part markers before draining WS work; premature drain could drop responses.
      let logs = '';
      for (let n = 0; n < 100; n++) { logs = oracle(row); if ([row.driverName, row.passengerName].every((name) => logs.includes('[part] ' + name + ' has left the server'))) break; await driver.waitForTimeout(100); }
      for (const name of [row.driverName, row.passengerName]) assert.equal(logs.split('\n').filter((line) => line.includes('[part] ' + name + ' has left the server')).length, 1, 'native disconnect marker exactly once: ' + name);
      assertNativeCallbacks(logs, row.driverId, row.passengerId, row.vehicleId); assertReliableCommands(logs, row.commands);
      await relay.drain(); row.networkAfterDrain = relay.snapshot(); assertClosed(row.networkAfterDrain); relay = null;
      assert.deepEqual(row.errors, []); row.completed = true; row.completedAt = new Date().toISOString(); save();
      await Promise.all(contexts.map((c) => c.close())); contexts = [];
      assert.deepEqual(hashes(), result.sourceHashesBefore, 'runtime/fixture/proof source changed during acceptance');
      console.log(JSON.stringify({ profile: row.name, completed: true, motion: row.motion, output: path.join(output, row.name) })); activeCase = null;
    }
    result.sourceHashesAfter = hashes(); assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore);
    result.completed = true; result.completedAt = new Date().toISOString(); save();
  } catch (error) {
    result.failure = error.stack || String(error); if (activeCase) activeCase.failure = result.failure;
    result.errors.push(result.failure); process.exitCode = 1; save();
  } finally {
    clearTimeout(deadline);
    if (relay) { await relay.close(); if (activeCase) activeCase.networkAfterAbort = relay.snapshot(); }
    await Promise.allSettled(contexts.map((c) => c.close())); await browser?.close(); save();
  }
}
module.exports = { CASES, assertActiveInput, followMetrics, assertFollow, assertNativeCallbacks, assertReliableCommands, burstPlan, assertProfileEffects, assertClosed };
if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
