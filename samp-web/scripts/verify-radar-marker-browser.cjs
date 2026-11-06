/** Two-browser proof for packet-208 radar markers (docs/ENGINE_READINESS.md "packet-208 radar
 * markers drawn as edge-clamped blips, unit-tested; browser acceptance open"):
 * phase 1 baseline — both clients at the shared derby spawn, the observer's blip comes from the
 * STREAMED entity path (unclamped, rig present); phase 2 — a server-side fixture command moves the
 * marker player ~4.7 km away (real SetPlayerPos, beyond the 200 m stream_radius), so the observer
 * has NO entity and the blip must come from the packet-208 marker path: marker pool coordinates
 * (INT16 wire truncation), a rim-clamped blip at the exact projected position. The client's radar
 * behavior is driven end-to-end by real packets; the fixture command only supplies the far position. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(output && !fs.existsSync(output), 'A fresh ENGINE_PROOF_OUTPUT_DIR is required');
fs.mkdirSync(output, { recursive: true });
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: 'radar-marker-208', output }), { flag: 'wx' });
const sources = [
  'opensa-main/apps/web/src/ui/radar/radar.tsx',
  'opensa-main/apps/web/src/ui/radar/radar-state.ts',
  'opensa-main/apps/web/src/ui/radar/radar-source.ts',
  'opensa-main/apps/web/src/ui/radar/draw-radar.ts',
  'opensa-main/apps/web/src/ui/radar/radar-range.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-connection.ts',
  'samp-web/src/client/samp-session.ts',
  'samp-web/src/client/session-events.ts',
  'samp-web/src/worker/samp-client.ts',
  'samp-web/scripts/verify-radar-marker-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'omp-server/config.json',
];
const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
for (const name of sources) { const dest = path.join(output, 'source', name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
const result = { startedAt: new Date().toISOString(), sourceHashesBefore: hashes(), commands: [], samples: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), text); return text; };
let browser, observer, marker, deadline;
const pages = () => [observer, marker];
const who = (page) => page === observer ? 'observer' : 'marker';
const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
const command = async (page, text) => {
  await page.locator('input[placeholder^="T to chat"]').fill(text, { timeout: 2000 });
  await page.locator('input[placeholder^="T to chat"]').press('Enter');
  result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(220);
};
/** The observer's live radar world: the marker pool (packet 208), the player blips and the rim state. */
const read = (page) => page.evaluate(() => {
  const radar = window.__opensaRadar.snapshot();
  return {
    markerMode: window.__opensaMp.mp.playerMarkerMode(),
    markers: [...window.__opensaMp.mp.playerMarkersOf()].map(([id, m]) => ({ id, ...m })),
    localPlayerId: window.__opensaMp.mp.localPlayerId(),
    radar: {
      visible: radar.visible,
      interior: radar.interior,
      origin: radar.origin,
      cameraHeadingRadians: radar.cameraHeadingRadians,
      range: radar.range,
      playerBlips: radar.blips.filter((b) => b.kind === 'player'),
    },
    rigs: window.__opensaRigs.snapshot().players.map((r) => ({ id: r.id, clip: r.clip })),
    session: window.__opensaMp.session().session,
  };
});
const sample = async (tag) => { const row = { tag, at: new Date().toISOString(), observer: await read(observer) }; result.samples.push(row); save(); return row; };
/** Element close-up of the radar (the .sa-capture overlay is hidden the same way as the page proofs). */
const radarShot = async (page, name) => {
  const box = await page.locator('[data-testid="radar"]').boundingBox();
  await page.screenshot({ path: path.join(output, name + '.png'), clip: box, style: '.sa-capture{visibility:hidden!important}' });
  result.screenshots.push(name); save();
};
const shot = async (page, name) => { await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
const blipOf = (row, id) => row.radar.playerBlips.find((b) => b.key === 'player:' + id);
/** The same projection the radar frame computes (radar-state.ts projectInto + the -y flip in addBlip). */
const expectedRadarPos = (origin, cameraHeadingRadians, range, mx, my) => {
  const dx = (mx - origin.x) / range;
  const dy = (my - origin.y) / range;
  const distance = Math.hypot(dx, dy);
  const scale = distance > 1 ? 1 / distance : 1;
  const cos = Math.cos(cameraHeadingRadians);
  const sin = Math.sin(cameraHeadingRadians);
  const x = (cos * dx + sin * dy) * scale;
  const y = (-sin * dx + cos * dy) * scale;
  return { clamped: distance > 1, x, y: -y };
};
async function boot(page, name) {
  console.log('boot ' + name);
  page.on('pageerror', (e) => { result.errors.push({ who: who(page), message: e.message }); save(); });
  page.on('console', (m) => {
    if (!['warning', 'error'].includes(m.type())) return;
    (result.console ??= []).push({ who: who(page), type: m.type(), text: m.text().slice(0, 400) });
    if (result.console.length > 256) result.console.shift();
    save();
  });
  await page.goto('http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
  const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
  await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaRadar?.snapshot, null, 180000);
  await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
  await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
  await wait(page, () => window.__opensaMp.session().session === 'spawned');
  await page.waitForTimeout(1200);
}
(async () => {
  try {
    browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    const child = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map((s) => s.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)?.slice(1)).find((r) => r && +r[1] === process.pid && r[2]?.includes('Brave'));
    result.browserPid = child ? +child[0] : null;
    result.browserProfile = child?.[2].match(/--user-data-dir=(\S+)/)?.[1] ?? null;
    deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 420000);
    const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 800 } }), browser.newContext({ viewport: { width: 1280, height: 800 } })]);
    [observer, marker] = await Promise.all(contexts.map((context) => context.newPage()));
    const suffix = Date.now().toString().slice(-6);
    await boot(observer, 'RadO' + suffix); await boot(marker, 'RadM' + suffix);
    result.observerId = (await read(observer)).localPlayerId;
    result.markerId = (await read(marker)).localPlayerId;
    assert.notEqual(result.observerId, result.markerId, 'The two clients have distinct ids');

    // ---- Phase 1: baseline, both at the shared derby spawn. Packet 208 lists the marker player
    // regardless of distance (global mode, no limit in this fixture), but with an entity streamed
    // the radar-source SUPPRESSES the marker blip, so the unclamped centre blip proves the streamed
    // entity path.
    await wait(observer, (id) => window.__opensaMp.mp.playerMarkersOf().has(id), result.markerId, 15000);
    const baseline = await sample('baseline-shared-spawn');
    assert.equal(baseline.observer.markerMode, 1, 'PlayerMarkerMode_Global (packet 208 active)');
    assert.equal(baseline.observer.radar.visible, true, 'The observer radar is visible');
    assert.equal(baseline.observer.radar.interior, 0, 'The observer is outdoors');
    assert.equal(baseline.observer.radar.range, 180, 'The on-foot radar range is the native 180 m');
    const baseMarker = baseline.observer.markers.find((m) => m.id === result.markerId);
    assert.ok(baseMarker, 'Packet 208 lists the marker player');
    assert.ok([baseMarker.x, baseMarker.y, baseMarker.z].every(Number.isInteger), 'Marker coordinates are the INT16 wire values');
    assert.ok(Math.hypot(baseMarker.x - baseline.observer.radar.origin.x, baseMarker.y - baseline.observer.radar.origin.y) < 60, 'Baseline marker is at the shared spawn');
    const baseBlip = blipOf(baseline.observer, result.markerId);
    assert.ok(baseBlip, 'Baseline: the marker player has a radar blip');
    assert.equal(baseBlip.clamped, false, 'Baseline blip is unclamped (streamed entity path)');
    assert.ok(baseline.observer.rigs.some((r) => r.id === result.markerId), 'Baseline: the marker player is STREAMED (rig present), so the blip is not from packet 208');
    await shot(observer, '01-baseline-observer');
    await radarShot(observer, '01b-baseline-radar');

    // ---- Phase 2: a server-side SetPlayerPos (the fixture's own /vcsetup teleport, ~4.7 km away)
    // moves the marker player beyond the 200 m stream_radius. No entity can stream, so the ONLY
    // path to a blip is the packet-208 marker: pool coords arrive (INT16), the rig disappears and
    // the blip re-appears CLAMPED to the rim at the exact projected position.
    await command(marker, '/vcsetup');
    let far = null;
    for (let tick = 0; tick < 40 && far === null; tick += 1) {
      await observer.waitForTimeout(500);
      const row = await read(observer);
      const m = row.markers.find((x) => x.id === result.markerId);
      const blip = blipOf(row, result.markerId);
      const streamed = row.rigs.some((r) => r.id === result.markerId);
      if (m && m.x === 2450 && m.y === -1655 && m.z === 13 && !streamed && blip && blip.clamped) far = { row, m, blip, tick };
    }
    assert.ok(far, 'Far phase: pool coords 2450/-1655/13, rig gone, blip clamped within 20 s');
    result.farTick = far.tick;
    const farSample = await sample('far-marker-only');
    const farMarker = farSample.observer.markers.find((m) => m.id === result.markerId);
    const separation = Math.hypot(2450 - farSample.observer.radar.origin.x, -1655 - farSample.observer.radar.origin.y);
    result.farSeparationM = separation;
    assert.ok(separation > 4000, `The marker player is truly far (${Math.round(separation)} m), far beyond stream_radius 200`);
    assert.ok(!farSample.observer.rigs.some((r) => r.id === result.markerId), 'Far: NO streamed entity for the marker player');
    assert.equal(farMarker.x, 2450); assert.equal(farMarker.y, -1655); assert.equal(farMarker.z, 13);
    const farBlip = blipOf(farSample.observer, result.markerId);
    assert.ok(farBlip, 'Far: the marker player still has a radar blip (packet-208 path)');
    assert.equal(farBlip.clamped, true, 'Far blip is edge-clamped');
    const rimRadius = Math.hypot(farBlip.x, farBlip.y);
    result.farRimRadius = rimRadius;
    assert.ok(Math.abs(rimRadius - 1) < 1e-6, `Clamped blip sits exactly on the rim (radius ${rimRadius})`);
    const expected = expectedRadarPos(farSample.observer.radar.origin, farSample.observer.radar.cameraHeadingRadians, farSample.observer.radar.range, farMarker.x, farMarker.y);
    result.farExpectedPos = expected;
    assert.ok(Math.abs(farBlip.x - expected.x) < 1e-6 && Math.abs(farBlip.y - expected.y) < 1e-6, 'The blip is at the exact projected marker position (right rim direction, not just somewhere on the rim)');
    await shot(observer, '02-far-observer');
    await radarShot(observer, '02b-far-radar');
    await shot(marker, '03-marker-view');

    // ---- Native oracle: the fixture logged the teleport command for the marker player id.
    const logText = oracle();
    const teleport = [...logText.matchAll(new RegExp('\\[vcsetup\\] player=(\\d+)', 'g'))].map((m) => +m[1]);
    result.oracleVcsetupPlayers = teleport;
    assert.ok(teleport.includes(result.markerId), 'Server oracle: the /vcsetup teleport ran for the marker player');
    assert.equal(result.errors.length, 0);
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); process.exitCode = 1; console.error(result.failure);
    for (const page of pages()) { if (page) { try { await shot(page, 'failure-' + who(page)); result['failureState-' + who(page)] = await read(page); } catch {} } }
  } finally {
    clearTimeout(deadline);
    for (const page of pages()) { if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
    await browser?.close();
    if (result.browserPid) { try { process.kill(result.browserPid, 0); result.browserStillRunning = true; } catch { result.browserStillRunning = false; } }
    result.browserProfileRemoved = result.browserProfile ? !fs.existsSync(result.browserProfile) : null;
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
