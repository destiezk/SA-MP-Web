/** Four bounded synthetic wire shots -> real server -> real browser victim health.
 * This is packet206/victim-mapping evidence, not mouse aiming, hit zones or lag compensation acceptance.
 * Requires the normal local stack, current client combat mapping, /erterrain and /erterrainview.
 * Starts one local client-combat-peer.ts helper, accepts four shots, then cleans up. Run sequentially.
 * Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/verify-client-combat-browser.cjs');
  console.log('Requires local app/assets/bridge/derby and __opensaMp.vitals(). Starts one local bounded peer; run proofs sequentially.');
  console.log('Exactly four synthetic packet206 shots: silenced23, M4=31, rifle33, shotgun25; expected browser losses13.2/9.9/24.75 and a 3.3×pellet-count multiple for the shotgun.');
  console.log('Overrides: OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE, ENGINE_PROOF_OUTPUT_DIR (default /tmp/client-combat-browser). Entire run bounded to120seconds.');
  process.exit(0);
}
if (process.argv.length > 2) throw new Error('Unexpected arguments; use --help');
const appUrl = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['http:', 'https:'].includes(appUrl.protocol), 'OPENSA_PROOF_URL must use http: or https:');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const dir = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/client-combat-browser');
fs.mkdirSync(dir, { recursive: true });
const shots = [{ weapon: 23, name: 'silenced', damage: 13.2 }, { weapon: 31, name: 'M4', damage: 9.9 }, { weapon: 33, name: 'rifle', damage: 24.75 }, { weapon: 25, name: 'shotgun', pellets: 15, perPellet: 3.3 }];
const result = { startedAt: new Date().toISOString(), nickname: 'ercmbvict' + Date.now().toString().slice(-6), scope: 'synthetic wire packet206 to actual browser victim; not mouse aiming, hit zones, anticheat or lag compensation accuracy', commands: [], samples: [], expectedShots: shots, peerShots: [], errors: [] };
const out = (value) => console.log(JSON.stringify(value));
const save = () => fs.writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(result, null, 2));
const captureOracle = () => {
  const args = ['logs', '--since', result.startedAt, 'omp-server'];
  const stdout = execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(dir, 'server-oracle.log'), stdout);
  result.serverOracle = { executable: 'docker', args };
  return stdout;
};
(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  let peer = null, peerLog = null, peerFailure = null, peerClosed = false, allowPeerExit = false;
  const bound = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 120000);
  const peerAlive = () => {
    if (peerFailure) throw peerFailure;
    if (!allowPeerExit && (peerClosed || peer?.exitCode !== null && peer?.exitCode !== undefined)) throw new Error('Combat peer exited before all observations: ' + JSON.stringify(result.peerExit));
  };
  page.on('pageerror', (error) => { result.errors.push(error.message); out({ pageerror: error.message }); });
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 15000 });
  const click = async (text) => {
    await wait((text) => [...document.querySelectorAll('button')].some((button) => button.textContent.trim().toLowerCase() === text.toLowerCase() && !button.disabled && button.getClientRects().length > 0), text);
    await page.evaluate((text) => {
      const button = [...document.querySelectorAll('button')].find((button) => button.textContent.trim().toLowerCase() === text.toLowerCase() && !button.disabled && button.getClientRects().length > 0);
      if (!button) throw new Error('Rendered enabled button disappeared: ' + text);
      button.click();
    }, text);
  };
  const command = async (text) => {
    await page.locator('input[placeholder^="chat"]').fill(text);
    await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ text, at: new Date().toISOString() });
    await page.waitForTimeout(300);
  };
  const sample = async (tag) => {
    const data = await page.evaluate(() => ({ vitals: window.__opensaMp.vitals(), localId: window.__opensaMp.mp.localPlayerId(), session: window.__opensaMp.session(), character: window.__opensaMp.character(), appearance: window.__opensaMp.appearance(), incoming: window.__clientCombatObservation?.incoming ?? [] }));
    const row = { tag, at: new Date().toISOString(), ...data };
    result.samples.push(row);
    out(row);
    save();
    return row;
  };
  try {
    await page.goto(appUrl.href);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.includes('Run Extended SA')).click());
    await page.waitForTimeout(500);
    await click('OK');
    await page.waitForFunction(() => !!window.__opensaMp?.vitals && !!window.__opensaWorld?.snapshot && !!window.__opensaRadar?.snapshot, null, { timeout: 90000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.evaluate((name) => {
      const input = document.querySelector('input[placeholder="nickname"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, result.nickname);
    await page.waitForTimeout(100);
    await click('Connect');
    await click('SPAWN');
    await wait(() => window.__opensaMp.session().session === 'spawned');
    await command('/erterrain');
    // The chat fill can race page UI focus: verify the teleport actually landed
    // before waiting on grounded (arena collision streams only after the move).
    const atArena = () => {
      const p = window.__opensaMp.character().position;
      return Math.hypot(p[0] - 2536, p[1] + 1692) < 8;
    };
    if (!(await page.waitForFunction(atArena, null, { timeout: 10000 }).then(() => true, () => false))) {
      await command('/erterrain');
      await wait(atArena);
    }
    await page.waitForFunction(() => window.__opensaMp.character().grounded, null, { timeout: 60000 });
    await page.evaluate(() => {
      window.__clientCombatObservation = { incoming: [] };
      window.__clientCombatUnsubscribe = window.__opensaMp.mp.onRemoteUpdate((event) => {
        if (event.type === 'incomingBullet') window.__clientCombatObservation.incoming.push({ at: performance.now(), playerId: event.playerId, data: event.data });
      });
    });
    const initial = await sample('browser-victim-before-shots');
    result.victimId = initial.localId;
    assert.equal(initial.vitals.health, 100, 'victim must start healthy');
    assert.equal(initial.vitals.armour, 0, 'armour would change the expected health observations');
    peerLog = fs.createWriteStream(path.join(dir, 'peer.log'));
    peerLog.on('error', (error) => { peerFailure = error; });
    peer = spawn(process.execPath, ['--import', 'tsx', path.join(__dirname, 'client-combat-peer.ts'), String(initial.localId), '90'], { cwd: path.join(root, 'samp-web'), stdio: ['pipe', 'pipe', 'pipe'] });
    peer.on('error', (error) => { peerFailure = error; });
    peer.stdin.on('error', (error) => { peerFailure = error; });
    peer.on('close', (code, signal) => { peerClosed = true; result.peerExit = { code, signal }; });
    let partial = '';
    peer.stdout.on('data', (chunk) => {
      peerLog.write(chunk);
      partial += chunk.toString();
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        try {
          if (line.startsWith('READY ')) result.peer = JSON.parse(line.slice(6));
          if (line.startsWith('SHOT ')) result.peerShots.push(JSON.parse(line.slice(5)));
        } catch (error) { peerFailure = error; }
      }
    });
    peer.stderr.on('data', (chunk) => peerLog.write(chunk));
    const readyDeadline = Date.now() + 20000;
    while (!result.peer) {
      peerAlive();
      if (Date.now() > readyDeadline) throw new Error('Combat peer READY timed out; see peer.log');
      await page.waitForTimeout(50);
    }
    let expected = 100;
    const shotLosses = [];
    for (const [index, shot] of shots.entries()) {
      peerAlive();
      peer.stdin.write(shot.weapon + '\n');
      if (shot.pellets) {
        // Receiver-side pellet regeneration (accepted 2026-10-20): the browser
        // independently regenerates 1..pellets pellets, so only the count range
        // and per-pellet damage integrality are assertable here.
        const before = expected;
        await wait(([before, per]) => window.__opensaMp.vitals().health <= before - per + 0.025, [before, shot.perPellet]);
        peerAlive();
        const observed = await sample('received-' + shot.name + '-' + shot.weapon);
        const count = Math.round((before - observed.vitals.health) / shot.perPellet);
        assert.ok(count >= 1 && count <= shot.pellets, 'shotgun pellet count out of range: ' + count);
        assert.ok(Math.abs(before - observed.vitals.health - count * shot.perPellet) < 0.03, 'shotgun damage must be an exact pellet multiple');
        expected = Math.round(observed.vitals.health * 100) / 100;
        shotLosses[index] = Math.round((before - observed.vitals.health) * 100) / 100;
        assert.equal(observed.incoming.length, index + 1, 'unexpected duplicate/missing real incoming bullet');
        assert.equal(observed.incoming[index].data.WeaponID, shot.weapon);
        assert.equal(observed.incoming[index].data.HitID, initial.localId);
        assert.equal(observed.incoming[index].playerId, result.peer.id);
        assert.equal(observed.session.session, 'spawned', 'bounded damage unexpectedly killed the victim');
        continue;
      }
      expected = Math.round((expected - shot.damage) * 100) / 100;
      await wait((expected) => Math.abs(window.__opensaMp.vitals().health - expected) < 0.025, expected);
      peerAlive();
      const observed = await sample('received-' + shot.name + '-' + shot.weapon);
      assert.equal(observed.incoming.length, index + 1, 'unexpected duplicate/missing real incoming bullet');
      assert.equal(observed.incoming[index].data.WeaponID, shot.weapon);
      assert.equal(observed.incoming[index].data.HitID, initial.localId);
      assert.equal(observed.incoming[index].playerId, result.peer.id);
      assert.equal(observed.session.session, 'spawned', 'bounded damage unexpectedly killed the victim');
      assert.ok(Math.abs(observed.vitals.health - expected) < 0.025);
      shotLosses[index] = shot.damage;
    }
    const shotLogDeadline = Date.now() + 2000;
    while (result.peerShots.length < 4 && Date.now() < shotLogDeadline) { peerAlive(); await page.waitForTimeout(25); }
    assert.equal(result.peerShots.length, 4);
    allowPeerExit = true;
    peer.stdin.end('done\n');
    const closeDeadline = Date.now() + 5000;
    while (!peerClosed && Date.now() < closeDeadline) await page.waitForTimeout(50);
    assert.equal(result.peerExit?.code, 0, 'bounded combat peer did not complete cleanly');
    await command('/erterrainview');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(dir, 'browser-victim-four-weapons.png'), style: '.sa-capture{visibility:hidden!important}' });
    await command('/camoff');
    const oracle = captureOracle();
    for (const [index, shot] of shots.entries()) {
      const record = oracle.split('\n').map((line) => line.match(/\[dmg\] take (\d+) from (\d+) amount=([\d.]+) weapon=(\d+) bodypart=(\d+)/)).find((match) => match && Number(match[1]) === initial.localId && Number(match[2]) === result.peer.id && Number(match[4]) === shot.weapon);
      assert.ok(record, 'independent server take-damage marker missing for weapon' + shot.weapon);
      // Pawn's %.1f log can truncate a float32 just below its decimal boundary.
      // Browser health above checks the exact loss; this oracle has 0.1 precision.
      assert.ok(Math.abs(Number(record[3]) - shotLosses[index]) < 0.101, 'server-observed damage report differs from browser damage beyond its printed precision');
    }
    assert.equal(result.errors.length, 0);
    await click('Disconnect');
    await wait(() => window.__opensaMp.session().connection === 'closed');
    result.completed = true;
    result.completedAt = new Date().toISOString();
    result.finalHealth = expected;
    save();
    out({ completed: true, outputDir: dir, finalHealth: expected, shots: result.peerShots.length, scope: result.scope });
  } catch (error) {
    result.failure = error.stack || String(error);
    await sample('failure-state').catch(() => {});
    await page.screenshot({ path: path.join(dir, 'failure.png'), style: '.sa-capture{visibility:hidden!important}' }).catch(() => {});
    try { captureOracle(); } catch (oracleError) { result.serverOracleFailure = String(oracleError); }
    save();
    out({ failure: result.failure });
    process.exitCode = 1;
  } finally {
    clearTimeout(bound);
    await page.evaluate(() => window.__clientCombatUnsubscribe?.()).catch(() => {});
    if (peer && !peerClosed) {
      peer.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => peer.once('close', resolve)), new Promise((resolve) => setTimeout(resolve, 1500))]);
      if (!peerClosed) peer.kill('SIGKILL');
    }
    peerLog?.end();
    await browser.close();
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(error); process.exitCode = 1; });
