/** Shared harness of the trailer / plane two-client gates (docs/trailers-planes-2026-10-30). PREPARED, NOT RUN when written.
 *  Same lessons as the quad/heli gates: observer coordinates are SCENE axes (Y up: [gtaX, gtaZ, -gtaY]); every threshold is relative
 *  or a native constant; `/favicon.ico` 404 is ignored but recorded in httpErrors; `--mute-audio` is in the launch args; source files are hashed
 *  before/after (any drift fails the run); exclusive lock /tmp/samp-overnight.lock; failed attempts must be kept as attemptN-<cause>/. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));

const BAD_CONSOLE = /unavailable|failed to load(?! resource: the server responded with a status of 404)|not implemented|Driving simulation is not implemented/i;
const sceneOf = (p) => [p[0], p[2], -p[1]]; // GTA Z-up -> scene Y-up
const gtaOf = (s) => [s[0], -s[2], s[1]];
const planar = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const yawOf = (q) => Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[1] ** 2 + q[2] ** 2));
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
/** Body axes (GTA Z-up) of a quaternion [x,y,z,w]: right (+X), forward (+Y), up (+Z). */
const axesOf = (q) => {
  const [x, y, z, w] = q;
  return {
    right: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    forward: [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    up: [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
  };
};

function start(owner_label, sources, deadlineMs = 900000) {
  const output = process.env.ENGINE_PROOF_OUTPUT_DIR;
  assert.ok(output && !fs.existsSync(output), 'A fresh ENGINE_PROOF_OUTPUT_DIR is required');
  fs.mkdirSync(output, { recursive: true });
  const lock = '/tmp/samp-overnight.lock';
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner: owner_label, output }), { flag: 'wx' });
  const hashes = () => Object.fromEntries(sources.map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
  const result = { startedAt: new Date().toISOString(), steps: {}, sourceHashesBefore: hashes(), commands: [], screenshots: [], errors: [], console: [] };
  const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
  const h = { root, output, result, save, pages: {}, browser: null, deadline: null, lock };
  const who = (page) => (page === h.pages.owner ? 'owner' : 'observer');
  const oracle = () => {
    const text = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    fs.writeFileSync(path.join(output, 'server-oracle.log'), text);
    return text;
  };
  const oracleAll = (regex) => [...oracle().matchAll(new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g'))];
  const oracleLine = async (regex, label, timeout = 15000, nth = 'last') => {
    const until = Date.now() + timeout;
    for (;;) {
      const all = oracleAll(regex);
      if (all.length) return nth === 'last' ? all[all.length - 1] : all[0];
      if (Date.now() > until) throw new Error(`server oracle line missing (${label})`);
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  };
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 200 });
  const click = async (page, name) => { const button = page.getByRole('button', { name, exact: true }); await button.waitFor({ timeout: 45000 }); await button.click(); };
  const command = async (page, text) => {
    await page.bringToFront();
    await page.locator('input[placeholder^="T to chat"]').fill(text, { timeout: 3000 });
    await page.locator('input[placeholder^="T to chat"]').press('Enter');
    result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(500);
  };
  const screenshot = async (page, name) => { await page.bringToFront(); await page.screenshot({ path: path.join(output, name + '.png'), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name); save(); };
  // Playwright key taps are frame-polled: hold with down/wait/up (a bare press can be lost between frames).
  const hold = async (page, names, ms) => {
    await page.bringToFront();
    for (const name of names) await page.keyboard.down(name);
    await page.waitForTimeout(ms);
    for (const name of names.toReversed()) await page.keyboard.up(name);
  };
  async function boot(page, name) {
    page.on('pageerror', (e) => { result.errors.push({ who: who(page), message: e.message }); save(); });
    page.context().on('response', (r) => { if (r.status() >= 400) { (result.httpErrors ??= []).push({ who: who(page), status: r.status(), url: r.url().slice(0, 200) }); save(); } });
    page.on('console', (m) => {
      if (!['warning', 'error'].includes(m.type())) return;
      result.console.push({ who: who(page), type: m.type(), text: m.text().slice(0, 300) }); if (result.console.length > 256) result.console.shift(); save();
    });
    await page.goto('http://localhost:5173'); await click(page, 'Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaMp?.vitals && !!window.__opensaObjects && !!window.__opensaVehicles, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(name); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    await wait(page, () => window.__opensaMp.character().grounded);
  }
  /** The owner's active local twin (GTA Z-up) incl. the heli/plane dynamics snapshot, or null. */
  const active = (page) => page.evaluate(() => {
    const a = window.__opensaVehicles.snapshot().active;
    return a && { kind: a.kind, model: a.model, seated: a.seated, ridingClip: a.ridingClip, wheelCount: a.wheelCount, groundedWheels: a.groundedWheels,
      velocity: a.velocity, position: a.position, quaternion: a.quaternion, vehicleId: a.vehicleId, passenger: a.passenger, dynamics: a.dynamics ?? null };
  });
  /** Any streamed vehicle's wrapper in SCENE axes (Y up) with its GTA-frame axes, on either client. */
  const remote = (page, id) => page.evaluate((vehicleId) => {
    const wrapper = window.__opensaObjects.vehicleRootOf(vehicleId);
    const row = window.__opensaMp.mp.vehiclesOf().get(vehicleId);
    if (!wrapper) return { present: false, model: row?.ModelID ?? null };
    wrapper.updateWorldMatrix(true, true);
    const e = wrapper.matrixWorld.elements;
    return { present: true, model: row?.ModelID ?? null, scene: [e[12], e[13], e[14]], gta: [e[12], -e[14], e[13]],
      right: [e[0], -e[2], e[1]], forward: [e[4], -e[6], e[5]], up: [e[8], -e[10], e[9]] };
  }, id);
  const finish = async (pages) => {
    clearTimeout(h.deadline);
    for (const page of pages) { if (page) { await page.evaluate(() => window.__opensaMp?.mp.disconnect()).catch(() => {}); } }
    await h.browser?.close();
    try { oracle(); } catch (e) { result.oracleError = String(e); }
    result.sourceHashesAfter = hashes(); result.sourceDrift = Object.keys(result.sourceHashesBefore).filter((file) => result.sourceHashesBefore[file] !== result.sourceHashesAfter[file]);
    if (result.sourceDrift.length) { result.completed = false; process.exitCode = 1; }
    result.finishedAt = new Date().toISOString(); save();
    try { if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock); } catch {}
  };
  const launch = async () => {
    h.browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
      // TabFreezing suspends the background client mid-boot (2026-11-01: the observer's fetches died with
      // ERR_NETWORK_IO_SUSPENDED and the boot handles vanished — the page reloaded fresh).
      args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=TabFreezing'] });
    h.deadline = setTimeout(() => { result.deadlineExpired = true; save(); void h.browser.close(); }, deadlineMs);
    const contexts = await Promise.all([h.browser.newContext({ viewport: { width: 1280, height: 800 } }), h.browser.newContext({ viewport: { width: 1280, height: 800 } })]);
    const [owner, observer] = await Promise.all(contexts.map((context) => context.newPage()));
    h.pages = { owner, observer };
    return { owner, observer };
  };
  Object.assign(h, { oracle, oracleAll, oracleLine, wait, click, command, screenshot, hold, boot, active, remote, finish, launch });
  return h;
}

module.exports = { start, sceneOf, gtaOf, planar, yawOf, angleDiff, axesOf, BAD_CONSOLE, assert, root };
