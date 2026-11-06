/** Real native-floor falls through ordinary UI and server teleports.
 * Run sequentially under caffeinate -d -i -s; never writes engine/session state.
 * Requires the compiled additive /fallproof fixture on the existing derby server.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-falling-browser.cjs');
  console.log('Requires app5173/assets3001/bridge8765/existing derby with /fallproof, /fallproofwater, /fallproofcheck and /fallproofclear.');
  console.log('Checks native-floor short/jump/injured/fatal landings, armour bypass, once-only cause54 reports, mid-fall teleport reset, native-water entry and ordinary respawn.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/falling-browser). One browser, bounded300s; Docker access required.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use HTTP(S)');
if (process.env.OPENSA_BROWSER_EXECUTABLE) assert.ok(fs.existsSync(process.env.OPENSA_BROWSER_EXECUTABLE), 'OPENSA_BROWSER_EXECUTABLE does not exist');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/falling-browser');
fs.mkdirSync(output, { recursive: true });
const result = {
  startedAt: new Date().toISOString(), nickname: 'fallproof' + Date.now().toString().slice(-7),
  scope: 'Bounded on-foot impact-speed injury on real native floor, once-only environmental54 reporting, armour bypass, teleport reset, native-water cancellation and normal death/respawn. Native PLAYER1 vertical damage curve adapted to SI; full native tasks, animations, ragdoll and horizontal impact parity remain separate.',
  floor: { position: [2536, -1692, 12.874263], capsuleOffset: 0.922719 },
  commands: [], samples: [], traces: [], screenshots: [], serverChecks: [], errors: [],
};
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const log = (row) => console.log(JSON.stringify(row));
const oracle = () => {
  const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), text);
  return text;
};
const eventsAfter = (row, before) => row.falling.damageEvents.filter((event) => event.sequence > Math.max(0, ...before.falling.damageEvents.map((old) => old.sequence)));
const assertNoDamage = (row, before, tag) => {
  assert.equal(eventsAfter(row, before).length, 0, tag + ': unexpected fall damage event');
  assert.equal(row.vitals.health, 100, tag + ': health must remain100');
  assert.equal(row.vitals.armour, 50, tag + ': armour must remain50');
};

(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  let connected = false;
  let environment = null;
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 300000);
  page.on('pageerror', (error) => { result.errors.push(error.message); save(); });
  page.on('console', (message) => {
    if (message.type() === 'error' && /Shader Error|VALIDATE_STATUS|WebGLProgram|shader.*error/i.test(message.text())) { result.errors.push(message.text()); save(); }
  });
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = async (name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const command = async (text) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() }); save();
    await page.waitForTimeout(100);
  };
  const read = () => page.evaluate(() => ({
    falling: window.__opensaMp.falling(), character: window.__opensaMp.character(),
    swimming: window.__opensaMp.swimming(), vitals: window.__opensaMp.vitals(),
    session: window.__opensaMp.session(), seating: window.__opensaMp.localSeating(),
    world: window.__opensaWorld.snapshot(),
    floor: window.__opensaMp.raycast([2536, -1692, 15], [0, 0, -1], 4),
  }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), ...await read() };
    result.samples.push(row); save(); log({ tag, falling: row.falling, character: row.character, vitals: row.vitals }); return row;
  };
  const trace = async (tag, milliseconds) => {
    const rows = await page.evaluate(async (milliseconds) => {
      const rows = [], start = performance.now();
      do {
        rows.push({ elapsedMs: performance.now() - start, falling: window.__opensaMp.falling(), character: window.__opensaMp.character(), swimming: window.__opensaMp.swimming(), vitals: window.__opensaMp.vitals() });
        await new Promise((resolve) => setTimeout(resolve, 40));
      } while (performance.now() - start < milliseconds);
      return rows;
    }, milliseconds);
    result.traces.push({ tag, rows }); save(); return rows;
  };
  const screenshot = async (name, terrain = false) => {
    if (terrain) await command('/erterrainview');
    try {
      await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
      await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' });
      result.screenshots.push(name); save();
    } finally { if (terrain) await command('/camoff'); }
  };
  const check = async (tag) => {
    await command('/fallproofcheck'); await page.waitForTimeout(250);
    const lines = oracle().split('\n').filter((line) => line.includes('[fallproofcheck] ' + result.nickname + ' '));
    const line = lines.at(-1);
    assert.ok(line, tag + ': independent server check missing');
    const match = /state=(\d+) updates=(\d+) pos=([-\d.]+),([-\d.]+),([-\d.]+) health=([-\d.]+) armour=([-\d.]+) hits=(\d+) deaths=(\d+) cause=(\d+) killer=(\d+)/.exec(line);
    assert.ok(match, tag + ': malformed server oracle');
    const row = { tag, line, state: +match[1], updates: +match[2], position: match.slice(3, 6).map(Number), health: +match[6], armour: +match[7], hits: +match[8], deaths: +match[9], cause: +match[10], killer: +match[11] };
    result.serverChecks.push(row); save(); return row;
  };
  const supported = (row) => {
    assert.equal(row.character.grounded, true, 'Actual capsule must be grounded');
    assert.ok(row.floor && Math.abs(row.floor.point[2] - result.floor.position[2]) < 0.05, 'Real native landhub04 floor required');
    assert.ok(Math.abs(row.character.position[2] - result.floor.position[2] - result.floor.capsuleOffset) < 0.12, 'Capsule must settle over actual floor');
  };
  const drop = async (height, tag) => {
    const before = await sample(tag + '-before');
    await command('/fallproof ' + height);
    await wait(() => window.__opensaMp.falling().active && !window.__opensaMp.character().grounded);
    const airborne = await sample(tag + '-airborne');
    assert.ok(airborne.character.position[2] > result.floor.position[2] + result.floor.capsuleOffset + 0.2, 'Real elevated airborne character required');
    await wait((landings) => window.__opensaMp.falling().landings > landings, before.falling.landings);
    await wait(() => window.__opensaMp.character().grounded);
    const landed = await sample(tag + '-landed');
    supported(landed); assert.equal(landed.falling.landings, before.falling.landings + 1, 'Exactly one physical landing');
    return { before, airborne, landed };
  };
  const injury = async (tag) => {
    const { before, landed } = await drop(15, tag);
    const event = eventsAfter(landed, before);
    assert.equal(event.length, 1, 'One injury event for one real landing');
    const hit = event[0], landing = landed.falling.lastLanding;
    assert.ok(landing.impactSpeed > 12.5 && landing.impactSpeed < 30, 'Injured fall must exercise ordinary native vertical curve');
    assert.ok(Math.abs(landing.damage - (landing.impactSpeed - 12.5) * 8 * 0.33) < 0.00001, 'Native PLAYER1 vertical curve and0.33 final health factor adapted to SI');
    assert.equal(hit.weaponId, 54); assert.equal(hit.playerId, 65535);
    assert.equal(hit.healthBefore, 100); assert.equal(hit.armourBefore, 50); assert.equal(hit.armourAfter, 50);
    assert.ok(hit.applied > 0 && hit.applied < 100); assert.ok(Math.abs(hit.healthAfter - (100 - hit.applied)) < 0.001);
    assert.equal(landed.vitals.armour, 50);
    const stable = await trace(tag + '-once-only-standing', 1600);
    assert.ok(stable.every((row) => row.falling.landings === landed.falling.landings && eventsAfter(row, before).length === 1 && row.vitals.health === landed.vitals.health), 'Standing must not repeat an impact');
    const server = await check(tag);
    assert.equal(server.state, 1); assert.ok(server.updates > 0); assert.equal(server.hits, 1); assert.equal(server.deaths, 0);
    assert.equal(server.armour, 50); assert.ok(Math.abs(server.health - landed.vitals.health) <= 1.1, 'Normal on-foot sync must carry reduced health');
    return landed;
  };
  try {
    await page.goto(appUrl.href);
    await click('Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => Boolean(window.__opensaMp?.falling && window.__opensaWorld), null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.nickname);
    await click('Connect'); connected = true; await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    environment = await page.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command('/weather 0'); await command('/wtime 12'); await command('/camoff');
    await command('/fallproof 0');
    await wait(() => window.__opensaMp.character().grounded && window.__opensaMp.vitals().health === 100 && window.__opensaMp.vitals().armour === 50);
    const initial = await sample('native-floor-baseline'); supported(initial);

    const short = await drop(2, 'safe-short-drop');
    assertNoDamage(short.landed, short.before, 'Short drop');
    assert.ok(short.landed.falling.lastLanding.impactSpeed <= 12.5); assert.equal(short.landed.falling.lastLanding.damage, 0);
    assert.equal((await check('safe-short-drop')).hits, 0);
    await screenshot('native-floor-safe-landing', true);

    const beforeJump = await sample('ordinary-jump-before');
    await page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
    await page.keyboard.down('Space');
    try { await wait(() => !window.__opensaMp.character().grounded); await sample('ordinary-keyboard-jump-airborne'); } finally { await page.keyboard.up('Space'); }
    await wait((landings) => window.__opensaMp.character().grounded && window.__opensaMp.falling().landings > landings, beforeJump.falling.landings);
    const jumped = await sample('ordinary-keyboard-jump-landed'); supported(jumped); assertNoDamage(jumped, beforeJump, 'Ordinary jump');
    assert.equal((await check('ordinary-keyboard-jump')).hits, 0);

    await injury('injured-native-floor-drop'); await screenshot('native-floor-armour-bypassed', true);

    const beforeReset = await sample('teleport-reset-before');
    await command('/fallproof 55');
    await wait(() => window.__opensaMp.falling().active && window.__opensaMp.falling().peakDownwardSpeed > 15);
    await sample('teleport-reset-real-fast-descent');
    await command('/fallproof 0');
    await wait(() => window.__opensaMp.character().grounded && !window.__opensaMp.falling().active);
    const resetTrace = await trace('teleport-reset-stable', 2000);
    for (const row of resetTrace) assertNoDamage(row, beforeReset, 'Mid-fall server teleport');
    const reset = await sample('teleport-reset-grounded'); supported(reset);
    assert.equal((await check('teleport-reset')).hits, 0);
    await injury('fresh-drop-after-teleport-reset');

    const beforeWater = await sample('native-water-entry-before');
    await command('/fallproofwater 15');
    await wait(() => window.__opensaMp.falling().active && !window.__opensaMp.swimming().active);
    await sample('native-water-airborne-descent');
    await wait(() => window.__opensaMp.swimming().active);
    await page.waitForTimeout(1200);
    const water = await sample('native-water-cancels-fall');
    assert.equal(water.falling.active, false); assertNoDamage(water, beforeWater, 'Water entry');
    assert.equal(water.falling.landings, beforeWater.falling.landings, 'Water entry is not a collision landing');
    const waterServer = await check('native-water-entry'); assert.equal(waterServer.state, 1); assert.equal(waterServer.hits, 0); assert.equal(waterServer.health, 100); assert.equal(waterServer.armour, 50);
    await screenshot('native-water-entry-without-fall-hit');

    const beforeFatal = await sample('fatal-drop-before');
    await command('/fallproof 55');
    await wait(() => window.__opensaMp.falling().active);
    await sample('fatal-drop-airborne');
    await wait((count) => window.__opensaMp.falling().damageEvents.some((event) => event.sequence > count && event.healthAfter === 0), Math.max(0, ...beforeFatal.falling.damageEvents.map((event) => event.sequence)));
    const fatal = await sample('fatal-native-floor-landing');
    const fatalEvents = eventsAfter(fatal, beforeFatal); assert.equal(fatalEvents.length, 1);
    const fatalHit = fatalEvents[0];
    assert.equal(fatalHit.playerId, 65535); assert.equal(fatalHit.weaponId, 54); assert.equal(fatalHit.applied, 100); assert.equal(fatalHit.armourBefore, 50); assert.equal(fatalHit.armourAfter, 50);
    assert.ok(fatal.falling.lastLanding.impactSpeed > 30); assert.equal(fatal.falling.lastLanding.damage, 165);
    await wait(() => window.__opensaMp.session().session === 'wasted');
    await page.getByText('WASTED', { exact: true }).waitFor();
    await page.waitForTimeout(800);
    const wasted = await sample('fatal-fall-wasted');
    assert.equal(wasted.session.session, 'wasted'); assert.equal(wasted.vitals.health, 0);
    await screenshot('fatal-fall-normal-death');
    await wait(() => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, null, 45000);
    await sample('fatal-fall-normal-respawn');
    const respawn = await check('fatal-normal-respawn');
    assert.equal(respawn.hits, 1); assert.equal(respawn.deaths, 1); assert.equal(respawn.cause, 54); assert.equal(respawn.killer, 65535);
    const logs = oracle().split('\n').filter((line) => line.includes(result.nickname)).join('\n');
    assert.ok(/\[fallproofdamage\].*issuer=65535.*weapon=54/.test(logs), 'Independent server must receive cause54 NO_KILLER damage');
    assert.ok(/\[fallproofdeath\].*killer=65535 reason=54/.test(logs), 'Independent server must receive cause54 NO_KILLER death');
    assert.ok(/\[fallproofspawn\].*deaths=1 cause=54 killer=65535/.test(logs), 'Normal server spawn callback must follow fatal environmental hit');
    assert.ok(logs.includes('[fallproofsync]'), 'Independent ordinary on-foot updates required');
    assert.equal(result.errors.length, 0, 'No uncaught browser or shader exceptions');
    result.complete = true; log({ complete: true, samples: result.samples.length, traces: result.traces.length, output });
  } catch (error) {
    result.failure = error.stack || String(error); log({ failure: result.failure }); process.exitCode = 1;
    await sample('failure-state').catch(() => {}); await screenshot('failure').catch(() => {});
  } finally {
    if (connected) {
      await command('/fallproofclear').catch(() => {});
      if (environment) { await command('/weather ' + environment.weather).catch(() => {}); await command('/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
      await click('Disconnect').catch(() => {});
      await wait(() => window.__opensaMp.session().connection === 'closed' &&
        window.__opensaMp.falling().damageEvents.length === 0 && !window.__opensaMp.falling().active &&
        window.__opensaObjects.snapshot().length === 0 && window.__opensaWorld.snapshot().interior === 0).catch((error) => {
          result.cleanupResetFailure = String(error); process.exitCode = 1;
        });
      await sample('ordinary-ui-disconnect').catch(() => {});
    }
    try { oracle(); } catch (error) { result.cleanupOracleFailure = String(error); process.exitCode = 1; }
    clearTimeout(bound); result.finishedAt = new Date().toISOString(); save(); await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
