/** Immediate cold server placement with real delayed asset responses; no freezes or physics writes. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-cold-destination-browser.cjs [--baseline]');
  console.log('Requires existing app5173/assets3001/bridge8765/derby7777; sequential shared-server use.');
  console.log('Delays actual demanded authored floor DFF by6500ms through HTTP Range routing; immediate /coldproof a..f server CreatePlayerObject+SetPlayerPos, rapid replacement, cold interior, disconnect/reconnect, failed-transfer Retry and empty/missing controls.');
  console.log('--baseline records the existing /ercol→/ercoladdon race without claiming acceptance.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/cold-destination-browser).');
  process.exit(0);
}
assert.ok(process.argv.slice(2).every((arg) => arg === '--baseline'), 'Unexpected arguments; use --help');
const baseline = process.argv.includes('--baseline');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'opensa-main/static/games/original-extend-0.2.0/manifest.json')));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/cold-destination-browser');
fs.mkdirSync(output, { recursive: true });
const result = { startedAt: new Date().toISOString(), mode: baseline ? 'baseline-diagnostic' : 'acceptance', nickname: 'cold' + Date.now().toString().slice(-8), commands: [], samples: [], traces: [], delays: [], failureRequests: [], expectedErrors: [], serverChecks: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const log = (row) => console.log(JSON.stringify(row));
const oracle = () => {
  const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text;
};
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  let connected = false, environment = null;
  let target = [2510, -1675, 37];
  let failureArmed = true, expectingFailure = false;
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 240000);
  page.on('pageerror', (error) => { (expectingFailure && /fetch|HTTP|503|asset|range/i.test(error.message) ? result.expectedErrors : result.errors).push({ message: error.message, stack: error.stack, at: new Date().toISOString() }); save(); log({ pageerror: error.message, stack: error.stack }); });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const row = { type: 'console', message: message.text(), location: message.location(), at: new Date().toISOString() };
    if (expectingFailure && /destination|fetch|HTTP|503|asset|range|load.*resource/i.test(row.message)) result.expectedErrors.push(row);
    else if (/Shader Error|VALIDATE_STATUS|WebGLProgram|shader.*error|unreachable|unsafe alias/i.test(row.message)) result.errors.push(row);
    save();
  });
  const delayNames = new Map([
    ['samp/wall027.dff', 6500], ['samp/wall028.dff', 6500], ['samp/wall029.dff', 2500],
    ['samp/wall030.dff', 6500], ['samp/wall031.dff', 6500], ['int_pizzaplace.dff', 4500],
    ['samp/wall032.dff', 1000],
  ]);
  const delayEntries = new Map([...delayNames].map(([name, delayMs]) => {
    const entry = manifest.entries[name]; assert.ok(entry, 'Missing real packed dependency ' + name);
    return [entry.chunk + ':bytes=' + entry.offset + '-' + (entry.offset + entry.bytes - 1), { name, delayMs }];
  }));
  await page.route('**/games/**', async (route) => {
    const request = route.request();
    const file = new URL(request.url()).pathname.split('/').pop();
    const delay = delayEntries.get(file + ':' + request.headers().range);
    if (delay?.name === 'samp/wall032.dff' && failureArmed) {
      result.failureRequests.push({ at: Date.now(), entry: delay.name, url: request.url(), range: request.headers().range, status: 503 }); save();
      await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Deliberate bounded cold destination proof transfer failure.' }).catch(() => {}); return;
    }
    if (delay) {
      const row = { entry: delay.name, url: request.url(), range: request.headers().range, requestedAt: Date.now(), delayMs: delay.delayMs };
      result.delays.push(row); save(); log({ delayed: row });
      await new Promise((resolve) => setTimeout(resolve, row.delayMs));
      row.releasedAt = Date.now(); save();
    }
    await route.continue().catch(() => {});
  });
  page.on('response', (response) => {
    const request = response.request(), range = request.headers().range;
    const row = [...result.delays, ...result.failureRequests].filter((row) => row.url === request.url() && row.range === range && row.responseStatus === undefined).at(-1);
    if (row) { row.responseStatus = response.status(); row.contentRange = response.headers()['content-range'] ?? null; save(); }
  });
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = (name) => page.evaluate((name) => [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === name.toLowerCase())?.click(), name);
  const command = async (text) => {
    await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: Date.now() }); save(); await page.waitForTimeout(100);
  };
  const sample = async (tag) => {
    const row = { tag, at: Date.now(), target: [...target], ...await page.evaluate((target) => {
      const character = window.__opensaMp.character();
      return { character, floor: window.__opensaMp.raycast(character.position, [0, 0, -1], 4), targetFloor: window.__opensaMp.raycast(target, [0, 0, -1], 4), collisionReadyAtTarget: window.__opensaWorld.collisionReadyAt(target), objects: window.__opensaObjects.snapshot(), world: window.__opensaWorld.snapshot(), session: window.__opensaMp.session(), vitals: window.__opensaMp.vitals(), placement: window.__opensaMp.destination?.() ?? null };
    }, target) };
    result.samples.push(row); save(); log({ tag, character: row.character, floor: row.floor, placement: row.placement }); return row;
  };
  const trace = async (tag, duration) => {
    const rows = await page.evaluate(async ({ duration, target }) => {
      const rows = [], start = performance.now();
      do {
        const character = window.__opensaMp.character();
        rows.push({ elapsed: performance.now() - start, at: Date.now(), character, floor: window.__opensaMp.raycast(character.position, [0, 0, -1], 4), targetFloor: window.__opensaMp.raycast(target, [0, 0, -1], 4), collisionReadyAtTarget: window.__opensaWorld.collisionReadyAt(target), world: window.__opensaWorld.snapshot(), objects: window.__opensaObjects.snapshot().map(({ id, modelId, position, collision }) => ({ id, modelId, position, collision })), placement: window.__opensaMp.destination?.() ?? null });
        await new Promise((resolve) => setTimeout(resolve, 50));
      } while (performance.now() - start < duration);
      return rows;
    }, { duration, target });
    result.traces.push({ tag, target: [...target], rows }); save(); return rows;
  };
  const shot = async (name) => {
    await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
    result.screenshots.push(name); save();
  };
  const check = async (tag) => {
    await command('/coldproofcheck'); await page.waitForTimeout(250);
    const line = oracle().split('\n').filter((line) => line.includes('[coldproofcheck] ' + result.nickname + ' ')).at(-1);
    assert.ok(line, tag + ': independent server check missing');
    const match = /seq=(\d+) model=(\d+) object=(\d+) interior=(\d+) state=(\d+) updates=(\d+) pos=([-\d.]+),([-\d.]+),([-\d.]+) health=([-\d.]+)/.exec(line);
    assert.ok(match, tag + ': malformed server check');
    const row = { tag, line, sequence: +match[1], model: +match[2], object: +match[3], interior: +match[4], state: +match[5], updates: +match[6], position: match.slice(7, 10).map(Number), health: +match[10] };
    result.serverChecks.push(row); save(); return row;
  };
  const waitDelay = async (name) => {
    for (let attempt = 0; attempt < 100 && !result.delays.some((row) => row.entry === name); attempt++) await page.waitForTimeout(50);
    assert.ok(result.delays.some((row) => row.entry === name), 'Real cold dependency was not requested: ' + name);
  };
  const settled = async (tag, expectedModel, interior = 0) => {
    await wait(({ target, interior }) => {
      const p = window.__opensaMp.character();
      return window.__opensaWorld.snapshot().interior === interior && window.__opensaMp.destination().state === 'ready' && p.grounded && Math.hypot(p.position[0] - target[0], p.position[1] - target[1]) < 1;
    }, { target, interior });
    const row = await sample(tag);
    assert.ok(row.floor && row.character.position[2] - row.floor.point[2] > 0.65 && row.character.position[2] - row.floor.point[2] < 1.3, tag + ': actual capsule must be supported by authored floor');
    assert.equal(row.collisionReadyAtTarget, true, tag + ': actual destination collision cell must be ready');
    if (expectedModel) {
      assert.ok(row.objects.some((object) => object.modelId === expectedModel && object.collision.status === 'ready' && object.collision.bodies > 0), tag + ': expected actual authored object collider');
      assert.ok(row.character.position[2] > target[2] - 1, tag + ': requested elevated authored floor was missed');
    }
    return row;
  };
  const safePending = (rows, tag, minimumTargetZ) => {
    assert.ok(rows.some((row) => row.placement?.state === 'preparing'), tag + ': real pending preparation must be observed');
    for (const row of rows) {
      if (Math.hypot(row.character.position[0] - target[0], row.character.position[1] - target[1]) < 2) assert.ok(row.character.position[2] >= minimumTargetZ, tag + ': capsule fell through destination before authored support was ready');
    }
  };
  const walk = async (tag, expectedModel, interior = 0) => {
    const before = await settled(tag + '-before', expectedModel, interior);
    await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
    await page.keyboard.down('KeyW');
    try { await page.waitForTimeout(400); } finally { await page.keyboard.up('KeyW'); }
    await page.waitForTimeout(150);
    const after = await sample(tag + '-after');
    assert.ok(Math.hypot(after.character.position[0] - before.character.position[0], after.character.position[1] - before.character.position[1]) > 0.2, tag + ': ordinary keyboard walking did not move');
    assert.ok(after.character.grounded && after.floor, tag + ': walking lost real floor support');
    const server = await check(tag);
    assert.equal(server.state, 1); assert.equal(server.interior, interior); assert.ok(server.updates > 0);
    assert.ok(Math.hypot(server.position[0] - after.character.position[0], server.position[1] - after.character.position[1], server.position[2] - after.character.position[2]) < 1, tag + ': ordinary on-foot packet207 must reach server');
  };
  try {
    await page.goto(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
    await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500); await click('OK');
    await wait(() => !!window.__opensaMp && !!window.__opensaObjects && !!window.__opensaWorld, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').waitFor({ timeout: 30000 });
    await page.locator('input[placeholder="nickname"]').fill(result.nickname); await click('Connect'); connected = true;
    await wait(() => [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'SPAWN')); await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    environment = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command('/wtime 12'); await command('/weather 0');
    await sample('before-immediate-cold-create-teleport');
    if (baseline) {
      await command('/ercol'); await command('/ercoladdon');
      const rows = await trace('immediate-create-and-teleport-delayed-authored-floor', 9000);
      const loaded = await sample('after-delayed-authored-floor'); await shot('delayed-authored-floor');
      assert.ok(result.delays.some((row) => row.releasedAt - row.requestedAt >= 6400), 'Actual cold dependency must be delayed');
      assert.ok(loaded.objects.some((row) => row.modelId === 19379 && row.collision.status === 'ready' && row.collision.bodies > 0), 'Real authored floor must eventually load');
      result.observation = { minPlayerZ: Math.min(...rows.map((row) => row.character.position[2])), finalPlayerZ: loaded.character.position[2], authoredFloorZ: loaded.targetFloor?.point[2], missedAuthoredFloor: loaded.character.position[2] < 34 };
      assert.ok(oracle().includes('[ercol] ' + result.nickname), 'Independent server create/teleport marker missing');
    } else {
      assert.ok(await page.evaluate(() => !!window.__opensaMp.destination), 'Read-only destination snapshot required');
      target = [2510, -1675, 37];
      await command('/coldproof a'); await waitDelay('samp/wall027.dff');
      const cold = await trace('delayed-object-a-immediate-create-and-place', 8000);
      safePending(cold, 'Cold object A', 35);
      await settled('cold-object-a-supported', 19379); await walk('cold-object-a-walking', 19379); await shot('cold-object-a-walking');

      target = [2540, -1675, 44];
      await command('/coldproof b'); await waitDelay('samp/wall028.dff');
      await sample('replacement-b-still-pending');
      target = [2570, -1675, 50];
      await command('/coldproof c'); await waitDelay('samp/wall029.dff');
      const replaced = await trace('new-c-replaces-pending-b', 8000);
      safePending(replaced, 'Replacement C', 48);
      assert.ok(replaced.every((row) => !row.objects.some((object) => object.modelId === 19380)), 'Late B completion must not resurrect destroyed/reused object');
      await settled('replacement-c-supported-after-b-finishes', 19381); await walk('replacement-c-walking', 19381); await shot('rapid-object-replacement');

      target = [2600, -1675, 57];
      await command('/coldproof d'); await waitDelay('samp/wall030.dff'); await sample('object-d-pending-before-interior');
      await command('/coldproofclear');
      target = [372.35, -131.65, 1002.5];
      await command('/erint5'); await waitDelay('int_pizzaplace.dff');
      const interiorRows = await trace('cold-native-interior-replaces-object-d', 8000);
      safePending(interiorRows, 'Cold native interior', 999);
      assert.ok(interiorRows.every((row) => !row.objects.some((object) => object.modelId === 19382)), 'Late D completion must not cross interior/cancellation lifecycle');
      await settled('cold-native-pizza-supported', null, 5); await walk('cold-native-pizza-walking', null, 5); await shot('cold-native-interior-support');
      await command('/erint0'); target = [2495, -1675, 14.2]; await settled('exterior-revisit-after-interior', null);

      target = [2630, -1675, 62];
      await command('/coldproof e'); await waitDelay('samp/wall031.dff'); await sample('object-e-pending-before-disconnect');
      await click('Disconnect'); await wait(() => window.__opensaMp.session().connection === 'closed'); connected = false;
      await wait(() => window.__opensaObjects.snapshot().length === 0 && window.__opensaMp.destination().state === 'idle');
      await sample('pending-disconnect-clears-destination-and-objects');
      await click('Connect'); connected = true;
      await wait(() => [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'SPAWN')); await click('SPAWN');
      await wait(() => window.__opensaMp.session().session === 'spawned');
      await command('/erterrain'); target = [2536, -1692, 14.8];
      const reconnect = await trace('reconnect-while-old-e-request-completes', 8000);
      assert.ok(reconnect.every((row) => !row.objects.some((object) => object.modelId === 19383)), 'Old connection must not resurrect pending object E');
      await settled('reconnected-native-ground', null); await shot('reconnect-retains-current-destination');

      target = [2660, -1675, 37]; expectingFailure = true;
      await command('/coldproof f');
      await wait(() => window.__opensaMp.destination().state === 'failed');
      const failed = await sample('real-transfer-failure-keeps-destination-controlled');
      assert.ok(result.failureRequests.length > 0, 'Real demanded DFF must have received deliberate HTTP503');
      assert.ok(failed.objects.some((row) => row.modelId === 19384 && row.collision.bodies === 0), 'Failed authored asset must not create support');
      assert.ok(await page.getByText('Could not load this area.', { exact: true }).isVisible(), 'Actual loading failure UI required');
      await shot('bounded-transfer-failure-ui');
      failureArmed = false; expectingFailure = false;
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await settled('normal-ui-retry-recovers-authored-support', 19384); await walk('normal-ui-retry-walking', 19384); await shot('normal-ui-retry-authored-support');

      for (const [kind, model] of [['missing', 32766], ['empty', 19836]]) {
        target = [2510, -1675, 37];
        await command('/coldproof ' + kind);
        await wait((model) => window.__opensaObjects.snapshot().some((row) => row.modelId === model && row.collision.status !== 'pending'), model);
        const control = await trace(kind + '-authored-control-releases-to-native-ground', 5000);
        const row = await sample(kind + '-stays-nonsolid');
        const object = row.objects.find((object) => object.modelId === model);
        assert.ok(object && object.collision.bodies === 0, kind + ': no placeholder collider');
        if (kind === 'empty') assert.equal(object.collision.status, 'empty', 'Real authored zero-shape record must remain empty');
        assert.equal(row.targetFloor, null, kind + ': no invented elevated support');
        assert.ok(row.character.grounded && row.character.position[2] < 20, kind + ': terminal missing/empty collision must release ordinary gravity');
        assert.ok(control.some((row) => !row.character.grounded), kind + ': actual falling motion must occur');
        assert.ok(row.placement.state === 'ready', kind + ': terminal non-solid asset must not leave placement hanging');
        const server = await check(kind + '-nonsolid'); assert.equal(server.model, model); assert.ok(server.position[2] < 20);
        await shot(kind + '-authored-control-nonsolid');
      }
      const logs = oracle();
      for (const model of [19379, 19380, 19381, 19382, 19383, 19384, 19836, 32766]) assert.ok(logs.split('\n').some((line) => line.includes('[coldproof] ' + result.nickname) && line.includes('model=' + model + ' ')), 'Independent server create+teleport marker missing for ' + model);
      for (const name of delayNames.keys()) assert.ok(result.delays.some((row) => row.entry === name && row.releasedAt - row.requestedAt >= row.delayMs - 100), 'Actual cold network delay missing: ' + name);
      assert.ok(logs.includes('[erint] ' + result.nickname + ' interior=5'), 'Independent cold native interior marker missing');
    }
    assert.equal(result.errors.length, 0, 'No uncaught browser errors'); result.complete = true;
    log({ complete: true, mode: result.mode, observation: result.observation, output });
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; log({ failure: result.failure });
    await sample('failure-state').catch(() => {}); await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  } finally {
    if (connected) {
      if (!baseline) await command('/coldproofclear').catch(() => {});
      await command('/ercolclear').catch(() => {}); await command('/erterrain').catch(() => {}); await command('/camoff').catch(() => {});
      if (environment) { await command('/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); await command('/weather ' + environment.weather).catch(() => {}); }
      await click('Disconnect').catch(() => {}); await wait(() => window.__opensaMp.session().connection === 'closed', null, 5000).catch(() => {}); await page.waitForTimeout(300);
    }
    try { oracle(); } catch (error) { result.oracleFailure = String(error); process.exitCode = 1; }
    clearTimeout(deadline); result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
