'use strict';
/**
 * Shared helpers for the release-path harness (2026-11-05). PREPARED, NOT RUN.
 *
 * Nothing here changes game code. The only things this module may write are: the fresh ENGINE_PROOF_OUTPUT_DIR of
 * the calling script, the lock /tmp/samp-overnight.lock, and a Brave profile directory (see prepareProfile).
 * The GTA install folder is never written to; it is only read (stat / du -sk / the browser's own read-only handle).
 *
 * Browser model: we spawn Brave ourselves (so we own the pid), with --remote-debugging-port, and attach Playwright
 * with chromium.connectOverCDP. Brave is always started HEADED (the native folder picker and the permission
 * bubble do not exist headless) and always with --mute-audio.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFileSync, execFile } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');
const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const PREVIEW_URL = 'http://127.0.0.1:4174/';
const LOCKS = ['/tmp/samp-overnight.lock', '/tmp/verify-public-run.lock'];
const PROFILE_MARKER = '.opensa-release-profile';
const MENU_FIXTURE = {
  pwn: '02c8a57b2a6c51ea5e7207f930fcbba0e29ca86914db07578b2f7cb2fe4dfca1',
  amx: 'c5996c7ceb939552d6119ae0ef9591c6699db43f8a7c216009666b2d1bde32ba',
  v6Pwn: 'ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65',
  v6Amx: '39693c4bacaa12677648b3b0afd182b305092a4468822b4c7c2039d04ddbb927',
};
const SOURCE_DIRS = [
  'opensa-main/packages/game/src',
  'opensa-main/packages/loaders/src',
  'opensa-main/apps/web/src',
  'samp-web/src',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...m) => console.log(new Date().toISOString(), ...m);
const digestBuf = (b) => crypto.createHash('sha256').update(b).digest('hex');
const digest = (f) => digestBuf(fs.readFileSync(f));

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function parseArgs(argv = process.argv.slice(2)) {
  const a = {};
  for (const t of argv) {
    const m = /^--([A-Za-z0-9-]+)(?:=(.*))?$/.exec(t);
    assert(m, `unrecognised argument: ${t}`);
    a[m[1]] = m[2] === undefined ? true : m[2];
  }
  return a;
}
function intArg(args, key, def) {
  if (args[key] === undefined) return def;
  const n = Number(args[key]);
  assert(Number.isFinite(n) && n >= 0, `--${key} must be a non-negative number`);
  return n;
}

// ---------------------------------------------------------------- output dir + lock
function assertFreshOut(out) {
  assert(out && path.isAbsolute(out), 'ENGINE_PROOF_OUTPUT_DIR must be set to an absolute path');
  assert(!fs.existsSync(out), `ENGINE_PROOF_OUTPUT_DIR already exists (fresh dir required): ${out}`);
}
function assertNoLocks() {
  for (const f of LOCKS) assert(!fs.existsSync(f), `${f} exists (another gate is running or a stale lock)`);
}
/** Creates /tmp/samp-overnight.lock with flag 'wx'; the returned function removes it only if it is ours. */
function acquireLock(owner, out) {
  const lock = LOCKS[0];
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, owner, output: out }), { flag: 'wx' });
  return () => {
    try {
      if (JSON.parse(fs.readFileSync(lock, 'utf8')).pid === process.pid) fs.unlinkSync(lock);
    } catch {}
  };
}

// ---------------------------------------------------------------- source hashes
function walk(rel, acc) {
  for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
    const n = path.join(rel, e.name);
    if (e.isDirectory()) walk(n, acc);
    else if (e.isFile()) acc.push(n);
  }
}
/** SHA-256 of all sources + the production bundle + any extra files (relative to ROOT). */
function sourceHashes(extraFiles = []) {
  const files = [];
  for (const d of SOURCE_DIRS) walk(d, files);
  if (fs.existsSync(path.join(ROOT, 'opensa-main/dist'))) walk('opensa-main/dist', files);
  files.push(...extraFiles);
  return Object.fromEntries(files.sort().map((n) => [n, digest(path.join(ROOT, n))]));
}
function diffHashes(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => before[k] !== after[k]);
}
function newestSourceMtime() {
  let best = { mtimeMs: 0, file: null };
  const files = [];
  for (const d of SOURCE_DIRS) walk(d, files);
  for (const f of files) {
    const m = fs.statSync(path.join(ROOT, f)).mtimeMs;
    if (m > best.mtimeMs) best = { mtimeMs: m, file: f };
  }
  return best;
}

// ---------------------------------------------------------------- preview / services (read-only checks)
async function fetchWithTimeout(url, ms = 5000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}
/**
 * The script never starts a build or a preview. It checks that 127.0.0.1:4174 answers, that it serves the
 * production bundle (no /@vite/client), and that the served index.html is byte-identical to opensa-main/dist.
 */
async function checkPreview({ allowStaleDist = false } = {}) {
  const info = { url: PREVIEW_URL };
  let res;
  try {
    res = await fetchWithTimeout(PREVIEW_URL);
  } catch (e) {
    throw new Error(
      `nothing answers on ${PREVIEW_URL} (${e.message}). Start it yourself: cd opensa-main && npm run build:prod && node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4174 --strictPort`,
    );
  }
  const body = Buffer.from(await res.arrayBuffer());
  info.status = res.status;
  info.servedIndexSha256 = digestBuf(body);
  assert(res.ok, `preview returned HTTP ${res.status}`);
  const text = body.toString('utf8');
  assert(!text.includes('/@vite/client'), 'the server on 4174 looks like a dev server (/@vite/client present), not vite preview of dist');
  const distIndex = path.join(ROOT, 'opensa-main/dist/index.html');
  assert(fs.existsSync(distIndex), 'opensa-main/dist/index.html missing: run npm run build:prod first');
  info.distIndexSha256 = digest(distIndex);
  assert(info.distIndexSha256 === info.servedIndexSha256, 'index.html served on 4174 differs from opensa-main/dist/index.html (preview of another build/dir?)');
  const newest = newestSourceMtime();
  info.distIndexMtime = new Date(fs.statSync(distIndex).mtimeMs).toISOString();
  info.newestSource = { file: newest.file, mtime: new Date(newest.mtimeMs).toISOString() };
  info.distOlderThanSources = fs.statSync(distIndex).mtimeMs < newest.mtimeMs;
  if (info.distOlderThanSources && !allowStaleDist) {
    throw new Error(
      `dist is older than the newest source (${newest.file}). Rebuild (npm run build:prod) so the bundle contains the current loader/boot changes, or pass --allow-stale-dist`,
    );
  }
  return info;
}
function tcpOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
    s.setTimeout(3000, () => (s.destroy(), resolve(false)));
  });
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------- GTA dir (read-only)
function validateGtaDir(dir, { required }) {
  if (!dir) {
    assert(!required, 'GTA_DIR must be set explicitly (absolute path to the GTA San Andreas install; there is no default)');
    return null;
  }
  assert(path.isAbsolute(dir), 'GTA_DIR must be an absolute path');
  const real = fs.realpathSync(dir);
  assert(fs.statSync(real).isDirectory(), 'GTA_DIR is not a directory');
  const gta3 = path.join(real, 'models', 'gta3.img');
  assert(fs.existsSync(gta3), `GTA_DIR does not look like an install: ${gta3} missing`);
  return { dir: real, gta3, gta3Bytes: fs.statSync(gta3).size, basename: path.basename(real) };
}

// ---------------------------------------------------------------- Brave profile
/**
 * - no `dir`: a fresh os.tmpdir()/opensa-release-XXXXXX owned by this run (auto:true) - the ONLY kind that is ever removed.
 * - explicit `dir`: created if absent (marker file written), reused only if empty or carrying our marker.
 *   An explicit profile is persistent and is NEVER removed by the scripts.
 * Refuses a profile that is inside / contains the GTA install folder.
 */
function prepareProfile({ dir, gtaDir, requireExisting = false }) {
  let prof;
  if (!dir) {
    assert(!requireExisting, 'this script needs --profile-dir=<absolute path of the profile created by verify-real-folder-picker.cjs>');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'opensa-release-'));
    fs.writeFileSync(path.join(d, PROFILE_MARKER), 'created by release-harness 2026-11-05\n');
    prof = { dir: fs.realpathSync(d), auto: true, created: true, persistent: false };
  } else {
    assert(path.isAbsolute(dir), '--profile-dir must be an absolute path');
    assert(path.resolve(dir).split(path.sep).filter(Boolean).length >= 2, '--profile-dir is too shallow');
    if (fs.existsSync(dir)) {
      assert(fs.statSync(dir).isDirectory(), '--profile-dir is not a directory');
      const entries = fs.readdirSync(dir);
      assert(
        entries.length === 0 || entries.includes(PROFILE_MARKER),
        `--profile-dir exists, is not empty and has no ${PROFILE_MARKER} marker: refusing to point a browser at it`,
      );
      if (entries.length === 0) fs.writeFileSync(path.join(dir, PROFILE_MARKER), 'created by release-harness 2026-11-05\n');
      prof = { dir: fs.realpathSync(dir), auto: false, created: false, persistent: true };
    } else {
      assert(!requireExisting, `--profile-dir does not exist: ${dir} (run verify-real-folder-picker.cjs with the same --profile-dir first)`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, PROFILE_MARKER), 'created by release-harness 2026-11-05\n');
      prof = { dir: fs.realpathSync(dir), auto: false, created: true, persistent: true };
    }
  }
  if (gtaDir) {
    const g = fs.realpathSync(gtaDir);
    const inside = (a, b) => a === b || a.startsWith(b + path.sep);
    assert(!inside(prof.dir, g) && !inside(g, prof.dir), 'profile directory and GTA directory must not contain one another');
  }
  return prof;
}
/** Removes ONLY a profile this process created under os.tmpdir() whose name starts with opensa-release-. */
function removeOwnedProfile(prof) {
  if (!prof || !prof.auto || !prof.created) return { removed: false, reason: 'not an auto profile' };
  const real = fs.realpathSync(prof.dir);
  const tmp = fs.realpathSync(os.tmpdir());
  assert(real.startsWith(tmp + path.sep), 'refusing to remove a profile outside os.tmpdir()');
  assert(path.basename(real).startsWith('opensa-release-'), 'refusing to remove a profile not named opensa-release-*');
  assert(fs.existsSync(path.join(real, PROFILE_MARKER)), 'refusing to remove a directory without the profile marker');
  fs.rmSync(real, { recursive: true, force: true });
  return { removed: true, path: real };
}

// ---------------------------------------------------------------- Brave launch / teardown (owned pid)
const aborters = new Set();
function onAbort(fn) {
  aborters.add(fn);
  return () => aborters.delete(fn);
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const fn of aborters) {
      try {
        fn();
      } catch {}
    }
    process.exit(130);
  });
}

async function launchBrave({ profileDir, extraArgs = [] }) {
  assert(fs.existsSync(BRAVE), `Brave not found at ${BRAVE}`);
  try {
    fs.lstatSync(path.join(profileDir, 'SingletonLock'));
    throw new Error(`profile already in use (SingletonLock present): ${profileDir}`);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const port = await freePort();
  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--window-size=1360,900',
    '--window-position=40,40',
    ...extraArgs,
    'about:blank',
  ];
  const proc = spawn(BRAVE, args, { stdio: 'ignore' });
  const h = { proc, pid: proc.pid, port, args, profileDir, headless: false };
  h.exited = new Promise((res) => {
    proc.once('exit', (code, sig) => res({ code, sig }));
    proc.once('error', (e) => res({ error: String(e) }));
  });
  h.abort = () => {
    try {
      proc.kill('SIGTERM');
    } catch {}
  };
  h.unregister = onAbort(h.abort);
  let version = null;
  for (let i = 0; i < 240; i++) {
    const ex = await Promise.race([h.exited, sleep(250).then(() => null)]);
    if (ex) throw new Error(`Brave exited during start-up: ${JSON.stringify(ex)} (profile in use by another Brave?)`);
    try {
      version = await (await fetchWithTimeout(`http://127.0.0.1:${port}/json/version`, 2000)).json();
      break;
    } catch {}
  }
  assert(version, 'Brave did not expose the CDP endpoint within 60 s');
  h.version = { browser: version.Browser, userAgent: version['User-Agent'], protocol: version['Protocol-Version'] };
  const { chromium } = require(path.join(ROOT, 'opensa-main/node_modules/playwright'));
  h.browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
  h.context = h.browser.contexts()[0] ?? (await h.browser.newContext());
  return h;
}
async function openPage(h, { viewport = { width: 1280, height: 800 } } = {}) {
  const page = await h.context.newPage();
  for (const p of h.context.pages()) if (p !== page) await p.close().catch(() => {});
  if (viewport) await page.setViewportSize(viewport);
  await page.bringToFront().catch(() => {});
  return page;
}
/** Graceful Browser.close over CDP, then SIGTERM, then SIGKILL; resolves with what actually happened. */
async function stopBrave(h) {
  if (!h) return null;
  const r = { pid: h.pid };
  try {
    const s = await h.browser.newBrowserCDPSession();
    await s.send('Browser.close').catch(() => {});
  } catch {}
  let ex = await Promise.race([h.exited, sleep(20000).then(() => null)]);
  if (!ex) {
    r.sigterm = true;
    h.proc.kill('SIGTERM');
    ex = await Promise.race([h.exited, sleep(15000).then(() => null)]);
  }
  if (!ex) {
    r.sigkill = true;
    h.proc.kill('SIGKILL');
    ex = await Promise.race([h.exited, sleep(10000).then(() => null)]);
  }
  r.exit = ex;
  try {
    await h.browser.close();
  } catch {}
  h.unregister?.();
  return r;
}
/** RSS (KiB) summed over the process tree rooted at pid; read-only `ps`. */
function treeRssKiB(pid) {
  try {
    const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
      .split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number))
      .filter((r) => r.length === 3 && r.every(Number.isFinite));
    const kids = new Map();
    for (const [p, pp, rss] of rows) kids.set(p, { pp, rss });
    const members = new Set([pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [p, v] of kids) if (!members.has(p) && members.has(v.pp)) (members.add(p), (grew = true));
    }
    let sum = 0;
    for (const p of members) sum += kids.get(p)?.rss ?? 0;
    return { processes: members.size, rssKiB: sum };
  } catch (e) {
    return { error: String(e) };
  }
}
/** Best effort whole-screen capture (needs Screen Recording permission for window content). Never throws. */
function nativeScreenshot(file) {
  try {
    execFileSync('screencapture', ['-x', file], { timeout: 15000 });
    return { ok: true, file: path.basename(file) };
  } catch (e) {
    return { ok: false, error: String(e.message ?? e) };
  }
}

// ---------------------------------------------------------------- page state (DOM-based; no game code touched)
/** Evaluated in the page. States follow apps/web/src/ui/shell/boot-machine.ts phases. */
const BOOT_STATE_FN = () => {
  const buttons = [...document.querySelectorAll('button')].map((b) => (b.textContent || '').trim());
  const game = document.querySelector('.sa-game');
  const r = { buttons: buttons.slice(0, 16) };
  if (document.querySelector('.sa-panel--error')) {
    r.state = 'error';
    r.detail = (document.querySelector('.sa-panel__body')?.textContent || '').trim().slice(0, 500);
  } else if (document.querySelector('.sa-preloader')) {
    r.state = 'loading';
    const v = document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow');
    r.percent = v == null ? null : Number(v);
  } else if (game) {
    r.state = game.classList.contains('sa-hidden') ? 'warmup' : buttons.includes('Continue') ? 'paused' : 'playing';
  } else if (buttons.includes('Choose game folder')) r.state = 'folder';
  else if (buttons.some((t) => /^Run /.test(t))) r.state = 'menu';
  else r.state = 'unknown';
  r.assetsApi = typeof window.__opensaAssets;
  r.mpApi = !!(window.__opensaMp && window.__opensaMp.mp);
  return r;
};
async function bootState(page) {
  return page.evaluate(BOOT_STATE_FN).catch((e) => ({ state: 'evaluate-failed', detail: String(e.message ?? e) }));
}
async function pollState(page, accept, { timeoutMs, intervalMs = 500, label = 'wait', tickMs = 10000, onSample } = {}) {
  const t0 = Date.now();
  let lastTick = t0;
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await bootState(page);
    onSample?.(last);
    if (accept.includes(last.state)) return { ok: true, state: last, ms: Date.now() - t0 };
    if (last.state === 'error') return { ok: false, error: true, state: last, ms: Date.now() - t0 };
    if (Date.now() - lastTick >= tickMs) {
      lastTick = Date.now();
      log(`  [${label}] ${Math.round((Date.now() - t0) / 1000)} s, state=${last.state}${last.percent != null ? ` ${last.percent}%` : ''}`);
    }
    await sleep(intervalMs);
  }
  return { ok: false, timeout: true, state: last, ms: Date.now() - t0 };
}

// ---------------------------------------------------------------- IndexedDB handle probe (read-only)
/**
 * Reads indexedDB `opensa-loader` / store `handles` / key `gameDir` WITHOUT creating anything: it first checks
 * indexedDB.databases(); opening a database that does not exist would create an empty v1 DB and break the app's
 * own upgrade path. probeFiles=true also opens models/gta3.img (getFile only reads metadata, no bytes).
 */
const READ_HANDLE_FN = async ({ probeFiles }) => {
  const out = { native: {} };
  out.native.showDirectoryPickerSource = String(window.showDirectoryPicker).slice(0, 80);
  out.native.showDirectoryPickerIsNative = /\[native code\]/.test(String(window.showDirectoryPicker));
  if (typeof indexedDB.databases !== 'function') return { ...out, dbExists: null, note: 'indexedDB.databases() unavailable; not opening blindly' };
  const dbs = await indexedDB.databases();
  out.databases = dbs;
  if (!dbs.some((d) => d.name === 'opensa-loader')) return { ...out, dbExists: false };
  out.dbExists = true;
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('opensa-loader');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('blocked'));
  });
  let value;
  try {
    out.dbVersion = db.version;
    out.storeExists = db.objectStoreNames.contains('handles');
    if (out.storeExists) {
      value = await new Promise((res, rej) => {
        const q = db.transaction('handles', 'readonly').objectStore('handles').get('gameDir');
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
    }
  } finally {
    db.close();
  }
  out.hasKey = value !== undefined;
  if (value === undefined) return out;
  out.objectTag = Object.prototype.toString.call(value);
  out.isFileSystemDirectoryHandle = value instanceof FileSystemDirectoryHandle;
  if (!out.isFileSystemDirectoryHandle) return out;
  out.kind = value.kind;
  out.name = value.name;
  try {
    out.queryPermissionRead = await value.queryPermission({ mode: 'read' });
  } catch (e) {
    out.queryPermissionError = String(e);
  }
  if (probeFiles && out.queryPermissionRead === 'granted') {
    try {
      const models = await value.getDirectoryHandle('models');
      const f = await (await models.getFileHandle('gta3.img')).getFile();
      out.gta3ImgSizeBytes = f.size;
    } catch (e) {
      out.gta3ImgError = String(e);
    }
  }
  return out;
};
async function readHandleInfo(page, { probeFiles = true } = {}) {
  return page.evaluate(READ_HANDLE_FN, { probeFiles }).catch((e) => ({ error: String(e.message ?? e) }));
}

// ---------------------------------------------------------------- native picker helpers (osascript)
const PICK_APPLESCRIPT = `-- Generated by release-harness common.cjs. Drives the NATIVE macOS open panel that Brave shows for
-- showDirectoryPicker. Requires Accessibility permission for the process running node (System Settings >
-- Privacy & Security > Accessibility) and Automation permission for "System Events" / "Brave Browser".
-- Safe by construction: it only types into Brave while Brave is frontmost, only presses Cmd+Shift+G (Go to
-- folder), types the given path, Return, and clicks the panel's confirm button. No delete/move/save actions.
on run argv
  set targetPath to item 1 of argv
  tell application "Brave Browser" to activate
  delay 1.0
  tell application "System Events"
    if not (exists process "Brave Browser") then error "Brave process not found"
    tell process "Brave Browser"
      if not frontmost then error "Brave is not frontmost; refusing to send keystrokes"
      set found to false
      repeat 40 times
        if (exists sheet 1 of window 1) then
          set found to true
          exit repeat
        end if
        if (count of windows) > 1 then
          set found to true
          exit repeat
        end if
        delay 0.5
      end repeat
      if not found then error "native folder panel not detected (no sheet / second window)"
      delay 0.6
      keystroke "g" using {command down, shift down}
      delay 1.0
      keystroke targetPath
      delay 0.8
      key code 36
      delay 1.5
      set clicked to ""
      repeat with n in {"Select Folder", "Select", "Open", "Choose", "Upload"}
        try
          click button (contents of n) of sheet 1 of window 1
          set clicked to (contents of n)
          exit repeat
        end try
        try
          click button (contents of n) of window 1
          set clicked to (contents of n)
          exit repeat
        end try
      end repeat
      if clicked is "" then error "confirm button not found in the native panel"
      return "confirmed:" & clicked
    end tell
  end tell
end run
`;
const VIEW_FILES_APPLESCRIPT = `-- Best effort: press "View files" / "Allow this time" in Brave's permission bubble (page-level prompt after the
-- folder is chosen, or after a restart). The bubble is browser UI; whether it is reachable through accessibility
-- depends on the Brave build. Falls back to a human click if this fails. Only clicks buttons with those exact names.
on run argv
  set wanted to {"View files", "Allow this time"}
  set deadline to (current date) + 25
  tell application "System Events"
    tell process "Brave Browser"
      repeat while (current date) < deadline
        try
          set els to entire contents of window 1
          repeat with e in els
            try
              if (role of e is "AXButton") and (wanted contains (name of e)) then
                click e
                return "clicked:" & (name of e)
              end if
            end try
          end repeat
        end try
        delay 0.7
      end repeat
    end tell
  end tell
  error "permission bubble button not found"
end run
`;
function runOsascript(file, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile('osascript', [file, ...args], { timeout: timeoutMs, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: (stdout || '').trim(), stderr: (stderr || '').trim(), error: err ? String(err.message) : null });
    });
  });
}

/**
 * From the menu to "loading started" through the real UI.
 *  - `Run San Andreas [local only]` is clicked; the app restores the stored handle on its own (restore()).
 *  - If it does not start loading by itself, `Choose game folder` is clicked. With NO stored handle that opens the
 *    NATIVE folder dialog (human, or osascript); with a stored handle it calls requestPermission() -> browser bubble.
 * Returns what actually happened; it does not decide pass/fail.
 */
async function chooseFolderFlow(page, o) {
  const { mode, gtaDir, out, shot, pickTimeoutMs, restoreWindowMs = 6000, tag = '' } = o;
  const rec = { mode, startedAt: new Date().toISOString(), humanInteraction: false };
  let st = await bootState(page);
  assert(st.state === 'menu', `expected the start menu, got ${JSON.stringify(st)}`);
  rec.menuButtons = st.buttons;
  assert(!st.buttons.some((t) => /Run Extended SA/.test(t)), 'dev-only "Run Extended SA" is present: this is not the production bundle');
  assert(st.buttons.includes('Run San Andreas [local only]'), `production menu item missing: ${JSON.stringify(st.buttons)}`);
  await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).click();
  const f = await pollState(page, ['folder', 'loading', 'warmup', 'playing'], { timeoutMs: 30000, intervalMs: 250, label: 'after-run-click' });
  assert(f.ok, `no folder prompt after Run click: ${JSON.stringify(f)}`);
  rec.firstStateAfterRun = f.state.state;
  rec.handleBefore = await readHandleInfo(page, { probeFiles: false });
  if (f.state.state === 'folder') {
    await shot('folder-prompt.png');
    const auto = await pollState(page, ['loading', 'warmup', 'playing'], { timeoutMs: restoreWindowMs, intervalMs: 200, label: 'restore-window' });
    if (auto.ok) {
      rec.restore = 'auto-load-without-dialog';
      rec.pickerKind = 'none-restored-handle';
      return rec;
    }
  } else {
    rec.restore = 'auto-load-without-dialog';
    rec.pickerKind = 'none-restored-handle';
    return rec;
  }
  rec.restore = 'prompt-required';
  const stored = !!(rec.handleBefore && rec.handleBefore.isFileSystemDirectoryHandle);
  rec.storedHandleBeforeClick = stored;
  rec.permissionBeforeClick = rec.handleBefore?.queryPermissionRead ?? null;
  const clickT = Date.now();
  rec.humanInteraction = true;
  if (!stored) {
    log('>>> Сейчас откроется НАТИВНЫЙ диалог выбора папки (showDirectoryPicker).');
    if (mode === 'human') {
      log(`>>> ВАШИ ДЕЙСТВИЯ: в диалоге выберите папку установки GTA San Andreas${gtaDir ? ` (${gtaDir})` : ''} (в ней есть models/gta3.img), нажмите «Выбрать/Select», затем в окне браузера подтвердите «View files» / «Просмотр файлов».`);
    }
  } else {
    log(`>>> В хранилище есть сохранённый handle (permission=${rec.permissionBeforeClick}). Клик вызовет requestPermission: в Brave появится запрос разрешения. Нажмите «Allow this time» / «View files» (не «Allow on every visit», если не хотите менять поведение).`);
  }
  await page.getByRole('button', { name: 'Choose game folder', exact: true }).click();
  rec.chooseClickedAt = new Date().toISOString();
  await sleep(1500);
  rec.nativeScreenshot = nativeScreenshot(path.join(out, `${tag}native-dialog.png`));
  await shot('after-choose-click.png');
  let osascriptOk = false;
  if (mode === 'osascript') {
    const file = path.join(out, `${tag}${stored ? 'view-files' : 'native-pick'}.applescript`);
    fs.writeFileSync(file, stored ? VIEW_FILES_APPLESCRIPT : PICK_APPLESCRIPT);
    rec.osascript = await runOsascript(file, stored ? [] : [gtaDir], 120000);
    osascriptOk = rec.osascript.ok;
    log(`osascript: ok=${osascriptOk} ${rec.osascript.stdout || rec.osascript.error}`);
    if (!stored && osascriptOk) {
      // the page-level "View files" bubble that follows the folder choice (best effort)
      const f2 = path.join(out, `${tag}view-files.applescript`);
      fs.writeFileSync(f2, VIEW_FILES_APPLESCRIPT);
      rec.osascriptViewFiles = await runOsascript(f2, [], 60000);
      log(`osascript (permission bubble): ok=${rec.osascriptViewFiles.ok} ${rec.osascriptViewFiles.stdout || rec.osascriptViewFiles.error}`);
    }
    if (!osascriptOk || (!stored && !rec.osascriptViewFiles.ok)) {
      log('>>> osascript не справился полностью — завершите выбор/подтверждение вручную в окне Brave (скрипт продолжает ждать).');
    }
  }
  const w = await pollState(page, ['loading', 'warmup', 'playing'], { timeoutMs: pickTimeoutMs, intervalMs: 500, label: 'waiting-for-pick', tickMs: 5000 });
  rec.waitForPickMs = Date.now() - clickT;
  rec.pickResult = { ok: w.ok, state: w.state?.state, timeout: !!w.timeout };
  if (!w.ok) {
    await shot('pick-failed.png').catch(() => {});
    throw new Error(`folder was not accepted within ${Math.round(pickTimeoutMs / 1000)} s: ${JSON.stringify(w.state)}`);
  }
  if (stored) rec.pickerKind = 'none-restored-handle-permission-reprompt';
  else if (mode === 'osascript' && osascriptOk) {
    rec.pickerKind = 'native-osascript';
    rec.permissionBubble = rec.osascriptViewFiles?.ok ? 'clicked-by-osascript' : 'human-or-not-shown';
  } else if (mode === 'osascript') rec.pickerKind = 'native-human-after-osascript-failure';
  else rec.pickerKind = 'native-human';
  return rec;
}

module.exports = {
  ROOT, BRAVE, PREVIEW_URL, MENU_FIXTURE, LOCKS, PROFILE_MARKER,
  sleep, log, digest, digestBuf, assert, parseArgs, intArg,
  assertFreshOut, assertNoLocks, acquireLock,
  sourceHashes, diffHashes, newestSourceMtime,
  checkPreview, tcpOpen, freePort, fetchWithTimeout,
  validateGtaDir, prepareProfile, removeOwnedProfile,
  launchBrave, openPage, stopBrave, treeRssKiB, nativeScreenshot, onAbort,
  BOOT_STATE_FN, bootState, pollState, readHandleInfo, chooseFolderFlow,
};
