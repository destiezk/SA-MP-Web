/** Spawn-arming browser acceptance gate (SpawnArmedWeaponGate, 2026-10-22 slice):
 * single actual client on the ordinary derby fixture, class 0 (CJ + WEAPON:22 PISTOL 100).
 * S0 real boot/join/spawn with NO extra input must land PISTOL armed (the fix; pre-fix this
 * was {name: null, clip: 0}); the live ammo split is clip 34 / reserve 66 — the engine seeds
 * pistol skill 999 so PISTOL resolves to the weapon.dat colt45pro row (clip 34), 100 class
 * rounds total (attempt-1 observation, verified against the archive's weapon.dat).
 * S1 real ~150 ms Q hold — the engine's cycle wraps the granted set (single class weapon),
 * so the armed PISTOL survives the hold (scope's "cycles to fists" corrected on attempt 2);
 * S3 /armed 0 (a later script-style zero) STILL holsters — the gate protects only the
 * handshake zero; S2 /armed 22 (RPC 67 known id) then re-equips from holstered; S4 /kill ->
 * wasted -> auto respawn re-arms with no input (gate re-primed per life). Native docker-logs
 * oracle, per-phase screenshots, source-hash drift zero, owned Brave (connectOverCDP),
 * loopback-only, caffeinate held for the run and stopped in teardown. No fixture/server edits.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/verify-spawn-arming-browser.cjs');
  console.log('One actual client on the ordinary fixture. Phases: real spawn lands an armed PISTOL with the');
  console.log('with no extra input; real ~150 ms Q hold; /armed 22 re-equips; /armed 0 still holsters;');
  console.log('/kill -> auto respawn re-arms with no input. Docker-logs oracle + screenshots.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Use --help');
const root = path.resolve(__dirname, '../..');
function hashes() {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  };
  for (const directory of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(directory);
  files.push('samp-web/scripts/verify-spawn-arming-browser.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Spawn-arming proof is loopback-only');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/spawn-arming-browser');
fs.mkdirSync(output, { recursive: true });
const result = {
  startedAt: new Date().toISOString(),
  scope: 'Single actual client, ordinary derby fixture, class 0 (CJ + WEAPON:22): S0 real spawn lands armed PISTOL clip 34 / reserve 66 (colt45pro skill row; 100 class rounds) with NO extra input (SpawnArmedWeaponGate acceptance); S1 real ~150 ms Q hold leaves the single granted weapon armed (cycle wraps the granted set — corrected from the scope fists expectation on attempt-2 evidence); S3 /armed 0 still holsters (the gate protects only the handshake zero); S2 /armed 22 then re-equips from holstered (later known-id RPC 67 must act); S4 /kill -> wasted -> auto respawn re-arms with no input. Oracle: docker logs since startedAt; [spawn]/[cls]/[cmd]/[rpc] lines only.',
  sourceHashesBefore: hashes(),
  commands: [],
  samples: [],
  screenshots: [],
  errors: [],
  native: [],
};
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
save();
const oracle = () => {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs);
  return logs;
};
// Hold the display/system awake for the gate duration; stopped in teardown and on hard failure.
const caffeinate = spawn('caffeinate', ['-d', '-i', '-s'], { stdio: 'ignore' });
result.caffeinatePid = caffeinate.pid; save();
const stopCaffeinate = () => {
  if (caffeinate.exitCode !== null || caffeinate.signalCode !== null) return;
  caffeinate.kill('SIGTERM');
  caffeinate.on('exit', () => { save(); });
};

(async () => {
  const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-spawn-arm-'));
  const executable = process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : chromium.executablePath());
  const launchArgs = ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
  const owned = spawn(executable, launchArgs, { stdio: 'ignore' });
  result.ownedBrowserPid = owned.pid; save();
  owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(portFile), 'Owned proof browser must expose local CDP');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
  const browserControl = await browser.newBrowserCDPSession();
  result.launchCommand = execFileSync('ps', ['-p', String(owned.pid), '-o', 'command='], { encoding: 'utf8' }).trim();
  const timer = setTimeout(() => { result.deadlineExpired = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, 600000);
  await browser.newContext();
  const contexts = browser.contexts();
  const page = await contexts[contexts.length - 1].newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  page.on('pageerror', (error) => { result.errors.push({ page: 'client', message: error.message, stack: error.stack }); save(); });
  const wait = (fn, timeout = 30000) => page.waitForFunction(fn, null, { timeout, polling: 100 });
  const read = () => page.evaluate(() => ({
    id: window.__opensaMp.mp.localPlayerId(),
    session: window.__opensaMp.session(),
    renderedSkin: window.__opensaMp.appearance().renderedSkin,
    character: { position: window.__opensaMp.character().position, grounded: window.__opensaMp.character().grounded },
    vitals: window.__opensaMp.vitals(),
    weapon: window.__opensaCombat.snapshot().weapon,
    slots: window.__opensaCombat.snapshot().slots,
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden },
  }));
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), state: await read() };
    result.samples.push(row); save();
    return row;
  };
  const command = async (text, delay = 400) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() }); save();
    await page.waitForTimeout(delay);
  };
  const focusPage = async () => {
    await page.bringToFront();
    await wait(() => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur());
  };
  const screenshot = async (tag) => {
    const name = tag + '.png';
    await page.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' });
    result.screenshots.push(name); save();
  };
  // Sub-millisecond key taps fall between per-frame input polls; hold the edge ~150 ms (lifecycle finding 3).
  const holdKey = async (code, ms) => {
    await focusPage();
    await page.keyboard.down(code);
    await page.waitForTimeout(ms);
    await page.keyboard.up(code);
    await page.waitForTimeout(400);
  };
  const boot = async (nickname) => {
    await page.goto(url.href);
    await page.getByRole('button', { name: 'Run Extended SA [local only]' }).click({ timeout: 45000 });
    const okay = page.getByRole('button', { name: 'OK', exact: true });
    if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(() => !!window.__opensaMp?.raycast && !!window.__opensaCombat?.snapshot && !!window.__opensaMarkers?.camera, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname);
    await page.getByRole('button', { name: 'Connect', exact: true }).click({ timeout: 45000 });
    await page.getByRole('button', { name: 'SPAWN', exact: true }).click({ timeout: 45000 });
    await wait(() => window.__opensaMp.session().session === 'spawned');
  };
  // Ammo observed live (attempt 1): the engine seeds pistol skill 999
  // (weaponSkills.ensureDefaults), so PISTOL resolves to the weapon.dat `colt45pro` row
  // (clip 34, requiredStat 999) — the class's 100 rounds split 34/66, not the std row's
  // 17/83. Assert the load-bearing invariant (armed PISTOL carrying the full 100 class
  // rounds with a loaded clip) rather than a skill-row-dependent split, and record the
  // observed split in the proof.
  const armed = (state) => state.weapon.name === 'PISTOL' && state.weapon.clip > 0 && state.weapon.clip + state.weapon.reserve === 100;
  const classPistolSlots = (slots) => slots.length === 1 && slots[0].name === 'PISTOL' && slots[0].clip > 0 && slots[0].clip + slots[0].reserve === 100;
  // S0-failure triage only: prove whether the served module actually carries the gate.
  const staleCheck = async () => {
    result.staleModuleCheck = await page.evaluate(async (origin) => {
      const response = await fetch(origin + '/apps/web/src/ui/canvas-host.tsx', { cache: 'no-store' });
      const text = await response.text();
      return { status: response.status, length: text.length, hasGateInstance: text.includes('mpSpawnArmedGate'), hasGateClass: text.includes('SpawnArmedWeaponGate') };
    }, url.origin).catch((error) => ({ error: String(error) }));
    save();
  };
  try {
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    result.nickname = 'SpawnArm' + suffix; save();
    await boot(result.nickname);
    result.playerId = await page.evaluate(() => window.__opensaMp.mp.localPlayerId()); save();
    await wait(() => window.__opensaMp.appearance().renderedSkin === 0, 30000); // class 0 = CJ

    // S0 — the core acceptance: spawn settles armed through the real flow, NO extra input.
    result.spawnFirstRead = await read(); save();
    await wait(() => { const w = window.__opensaCombat.snapshot().weapon; return w.name === 'PISTOL' && w.clip > 0 && w.clip + w.reserve === 100; }, 20000);
    await page.waitForTimeout(2000); // grace: the handshake's trailing RPC 67 zero must already have been swallowed
    const s0 = await sample('s0-spawned-armed');
    assert.equal(s0.state.session.session, 'spawned', 'S0: session must be spawned');
    assert.ok(armed(s0.state), 'S0: spawned weapon must be an armed PISTOL carrying the full 100 class rounds with no extra input (got ' + JSON.stringify(s0.state.weapon) + ')');
    assert.equal(s0.state.weapon.aiming, false, 'S0: not aiming');
    assert.equal(s0.state.weapon.reloading, false, 'S0: not reloading');
    assert.ok(classPistolSlots(s0.state.slots), 'S0: slots carry exactly the class PISTOL with its full 100 rounds — got ' + JSON.stringify(s0.state.slots));
    assert.deepEqual(result.commands, [], 'S0: no chat command may precede the armed-spawn assertion');
    result.native.push({ tag: 's0-spawn-armed', weapon: s0.state.weapon, slots: s0.state.slots }); save();
    await screenshot('s0-spawned-armed');

    // S1 — real ~150 ms Q hold (attempt-2 empirical correction of the scope's "cycles to
    // fists" expectation): this engine's WeaponInventory.cycle() wraps the GRANTED set only
    // (weapon-state.ts; fists is not a cycle entry — the accepted lifecycle gate's finding
    // that Q picks the granted PISTOL up from unarmed is the same semantics). With the class
    // granting exactly one weapon, the armed PISTOL survives the Q hold: the key registers,
    // nothing holsters, grants intact. Not a gate concern — SpawnArmedWeaponGate intercepts
    // RPC 67 effects only, never local input.
    await holdKey('KeyQ', 150);
    const s1 = await sample('s1-q-hold');
    assert.equal(s1.state.weapon.name, 'PISTOL', 'S1: single-weapon Q hold keeps the granted set wrapped on PISTOL — got ' + JSON.stringify(s1.state.weapon));
    assert.ok(armed(s1.state), 'S1: weapon state unchanged through the Q hold');
    assert.equal(s1.state.weapon.aiming, false, 'S1: not aiming');
    assert.ok(classPistolSlots(s1.state.slots), 'S1: slots unchanged through the Q hold — got ' + JSON.stringify(s1.state.slots));
    result.native.push({ tag: 's1-q-hold', note: 'scope expected Q->fists; engine cycle wraps the granted set (single weapon), so the hold leaves PISTOL armed', weapon: s1.state.weapon, slots: s1.state.slots }); save();
    await screenshot('s1-q-hold');

    // S3 first (order swapped from the scope because S1 cannot holster — see above): a LATER
    // script-style /armed 0 STILL holsters, proving the gate protects only the handshake zero.
    await command('/armed 0');
    await wait(() => window.__opensaCombat.snapshot().weapon.name === null, 10000);
    const s3 = await sample('s3-armed0-holstered');
    assert.equal(s3.state.weapon.name, null, 'S3: a later /armed 0 must holster (weaponName null)');
    assert.equal(s3.state.weapon.clip, 0, 'S3: holstered clip reads 0');
    assert.ok(classPistolSlots(s3.state.slots), 'S3: grants must survive the script zero — got ' + JSON.stringify(s3.state.slots));
    result.native.push({ tag: 's3-armed0-holstered', weapon: s3.state.weapon, slots: s3.state.slots }); save();
    await screenshot('s3-armed0-holstered');

    // S2 — /armed 22 (RPC 67 known id, a LATER one) re-equips PISTOL from the holstered
    // state; the gate must not swallow it.
    await command('/armed 22');
    await wait(() => window.__opensaCombat.snapshot().weapon.name === 'PISTOL', 10000);
    const s2 = await sample('s2-armed22');
    assert.ok(armed(s2.state), 'S2: /armed 22 must re-equip the armed PISTOL with full rounds — got ' + JSON.stringify(s2.state.weapon));
    result.native.push({ tag: 's2-armed22', weapon: s2.state.weapon }); save();
    await screenshot('s2-armed22');

    // S4 — /kill -> wasted -> auto respawn re-arms with NO input (gate re-primed per life).
    await command('/kill');
    await wait(() => window.__opensaMp.session().session === 'wasted', 20000);
    const wasted = await sample('s4-wasted');
    assert.equal(wasted.state.vitals.health, 0, 'S4: /kill must zero health');
    await wait(() => window.__opensaMp.session().session === 'spawned' && window.__opensaMp.vitals().health === 100, 45000);
    await wait(() => { const w = window.__opensaCombat.snapshot().weapon; return w.name === 'PISTOL' && w.clip > 0 && w.clip + w.reserve === 100; }, 20000);
    await page.waitForTimeout(1500); // grace past the new life's handshake zero
    const s4 = await sample('s4-respawn-rearmed');
    assert.ok(armed(s4.state), 'S4: respawn must re-arm the PISTOL with full rounds and no input — got ' + JSON.stringify(s4.state.weapon));
    assert.equal(s4.state.weapon.aiming, false, 'S4: not aiming after respawn');
    assert.equal(s4.state.weapon.reloading, false, 'S4: not reloading after respawn');
    assert.ok(classPistolSlots(s4.state.slots), 'S4: slots carry exactly the class PISTOL again — got ' + JSON.stringify(s4.state.slots));
    result.native.push({ tag: 's4-respawn-rearmed', weapon: s4.state.weapon, slots: s4.state.slots }); save();
    await screenshot('s4-respawn-rearmed');

    // Oracle — native docker logs since startedAt; assert only lines derby.pwn actually prints.
    const logs = oracle();
    const lines = logs.split('\n');
    const count = (needle) => lines.filter((line) => line.includes(needle)).length;
    const oracleLines = {
      clsClass0: count(`[cls] ${result.playerId} class=0`),
      spawnSkin0: count(`[spawn] ${result.playerId} skin=0`),
      cmdArmed22: count('[cmd] /armed 22'),
      cmdArmed0: count('[cmd] /armed 0'),
      cmdKill: count('[cmd] /kill'),
      rpcArmed22: count(`[rpc] armed ${result.nickname} weapon=22`),
      rpcArmed0: count(`[rpc] armed ${result.nickname} weapon=0`),
    };
    result.native.push({ tag: 'oracle', lines: oracleLines }); save();
    assert.ok(oracleLines.clsClass0 >= 1, 'native [cls] class=0 receipt missing (' + oracleLines.clsClass0 + ')');
    assert.ok(oracleLines.spawnSkin0 >= 2, 'native [spawn] receipts missing (initial + respawn, got ' + oracleLines.spawnSkin0 + ')');
    assert.ok(oracleLines.cmdArmed22 >= 1 && oracleLines.cmdArmed0 >= 1 && oracleLines.cmdKill >= 1, 'native [cmd] receipts missing: ' + JSON.stringify(oracleLines));
    assert.equal(oracleLines.rpcArmed22, 1, 'native [rpc] armed weapon=22 receipt missing');
    assert.equal(oracleLines.rpcArmed0, 1, 'native [rpc] armed weapon=0 receipt missing');

    const disconnect = page.getByRole('button', { name: 'Disconnect', exact: true });
    if (await disconnect.isVisible().catch(() => false)) await disconnect.click({ timeout: 20000 });
    else await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === 'disconnect')?.click());
    await wait(() => window.__opensaMp.session().connection === 'closed', 20000);
    assert.deepEqual(result.errors, [], 'no page errors');
    result.passed = true; save();
  } catch (error) {
    try {
      result.failureState = await page.evaluate(() => ({
        session: window.__opensaMp?.session?.(),
        vitals: window.__opensaMp?.vitals?.(),
        weapon: window.__opensaCombat?.snapshot?.().weapon ?? null,
        slots: window.__opensaCombat?.snapshot?.().slots ?? null,
        input: { available: window.__opensaMp?.inputAvailable?.(), focused: document.hasFocus(), hidden: document.hidden },
      }));
    } catch (captureError) { result.failureStateCaptureError = String(captureError); }
    if (result.passed !== true) await staleCheck().catch(() => {});
    save();
    throw error;
  } finally {
    clearTimeout(timer);
    await page.keyboard.up('KeyQ').catch(() => {});
    stopCaffeinate();
    await browserControl.send('Browser.close').catch(() => {});
    const exited = () => owned.exitCode !== null || owned.signalCode !== null;
    if (!exited()) owned.kill('SIGTERM');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (!exited()) owned.kill('SIGKILL');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(exited(), 'Owned proof browser must exit');
    result.teardown = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode, caffeinateStopped: caffeinate.exitCode !== null || caffeinate.signalCode !== null || caffeinate.killed };
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    result.teardown.profileRemoved = !fs.existsSync(profile);
    result.sourceHashesAfter = hashes();
    save();
  }
  // Zero drift is a pass condition (fixture byte-identical, no source touched during the gate).
  const drift = [];
  for (const name of Object.keys(result.sourceHashesBefore)) {
    if (result.sourceHashesAfter[name] !== result.sourceHashesBefore[name]) drift.push(name);
  }
  result.hashDrift = drift; save();
  assert.deepEqual(drift, [], 'source drift during the gate: ' + drift.join(', '));
  assert.ok(result.passed, 'gate must pass');
  console.log('SPAWN ARMING BROWSER GATE PASSED ->', output);
})().catch((error) => {
  result.failure = String(error?.stack ?? error);
  stopCaffeinate();
  save();
  try { oracle(); } catch (oracleError) { result.oracleFailure = String(oracleError); save(); }
  console.error('FAILED:', result.failure);
  process.exitCode = 1;
});
