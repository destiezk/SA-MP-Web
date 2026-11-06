/**
 * Real folder picker gate (production preview, HEADED Brave). PREPARED, NOT RUN.
 *
 *   --mode=human      a person chooses the folder in the NATIVE dialog (the script prints instructions and waits)
 *   --mode=osascript  after the click the script drives the native macOS open panel through System Events
 *                     (needs Accessibility permission, explicit GTA_DIR)
 *
 * What it records (proof.json): the UI path Menu -> "Run San Andreas [local only]" -> "Choose game folder" -> native
 * dialog; then indexedDB opensa-loader/handles/gameDir (instanceof FileSystemDirectoryHandle, name, queryPermission
 * 'read'); then a page RELOAD and optionally a full browser RESTART (--restart-check) to record what the restore path
 * ACTUALLY does (auto load without a dialog, or a permission prompt). It never writes to the GTA folder.
 *
 * proof.pickerKind: 'native-human' | 'native-osascript' | 'native-human-after-osascript-failure'. Only these may be
 * reported as "real folder choice". Nothing in this script replaces showDirectoryPicker or any game function.
 */
const fs = require('node:fs');
const path = require('node:path');
const C = require('./common.cjs');

const args = C.parseArgs();
const out = process.env.ENGINE_PROOF_OUTPUT_DIR;
const mode = args.mode;
const gtaDirEnv = process.env.GTA_DIR;
const SELF = path.relative(C.ROOT, __filename);
const SCRIPT_FILES = [SELF, path.relative(C.ROOT, path.join(__dirname, 'common.cjs'))];

C.assert(['human', 'osascript'].includes(mode), 'use --mode=human or --mode=osascript');
C.assertFreshOut(out);
C.assertNoLocks();
const gta = C.validateGtaDir(gtaDirEnv, { required: mode === 'osascript' });
const pickTimeoutMs = C.intArg(args, 'pick-timeout-s', mode === 'human' ? 900 : 240) * 1000;
const loadTimeoutMs = C.intArg(args, 'load-timeout-s', 1800) * 1000;
const waitLoad = !!args['wait-load'];
const restartCheck = !!args['restart-check'];
const keepProfile = !!args['keep-profile'];
const profile = C.prepareProfile({ dir: args['profile-dir'], gtaDir: gta?.dir });

const proof = {
  script: SELF,
  startedAt: new Date().toISOString(),
  headless: false,
  mode,
  pickerKind: 'none',
  realFolderChoiceClaimAllowed: false,
  args: { ...args },
  gtaDirGiven: !!gta,
  gtaBasename: gta?.basename ?? null,
  profile: { dir: profile.dir, auto: profile.auto, persistentKept: profile.persistent || keepProfile },
  errors: [],
  ignored: [],
  screenshots: [],
  phases: [],
  completed: false,
};
let releaseLock = () => {};
let handle = null;
let page = null;
const save = () => fs.writeFileSync(path.join(out, 'proof.json'), JSON.stringify(proof, null, 2));
const shotAs = (prefix) => async (name) => {
  const file = `${prefix}${name}`;
  await page.screenshot({ path: path.join(out, file) });
  proof.screenshots.push(file);
  save();
};
const phase = (name, data = {}) => {
  proof.phases.push({ name, at: new Date().toISOString(), ...data });
  save();
};

async function openBrowserAndPage() {
  handle = await C.launchBrave({ profileDir: profile.dir });
  proof.browser = { pid: handle.pid, port: handle.port, version: handle.version, args: handle.args, headless: false };
  proof.powerAssertionsAtLaunch = require('node:child_process').execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' });
  page = await C.openPage(handle);
  page.on('pageerror', (e) => proof.errors.push({ pageerror: e.message }));
  page.on('requestfailed', (r) => proof.errors.push({ request: r.url(), error: r.failure()?.errorText }));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const u = m.location().url || '';
    if (u === new URL('/favicon.ico', C.PREVIEW_URL).href) {
      proof.ignored.push({ console: m.text(), url: u, reason: 'automatic browser favicon request' });
      return;
    }
    proof.errors.push({ console: m.text(), url: u });
  });
}

(async () => {
  try {
    // ---- preflight (read-only)
    proof.preview = await C.checkPreview({ allowStaleDist: !!args['allow-stale-dist'] });
    if (gta) proof.gta = { basename: gta.basename, gta3ImgBytes: gta.gta3Bytes }; // path itself is not recorded
    fs.mkdirSync(out, { recursive: true });
    releaseLock = C.acquireLock('release-real-folder-picker', out);
    proof.before = C.sourceHashes(SCRIPT_FILES);
    phase('preflight', { previewOk: true, mode });
    if (profile.auto) C.log('ВНИМАНИЕ: --profile-dir не задан — профиль временный и будет удалён; п.2/п.3 не смогут им воспользоваться.');

    // ---- 1. open the production menu in HEADED Brave
    await openBrowserAndPage();
    const shot = shotAs('');
    await page.goto(C.PREVIEW_URL, { waitUntil: 'load' });
    proof.userAgent = await page.evaluate(() => navigator.userAgent);
    await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).waitFor({ timeout: 60000 });
    await C.sleep(1000);
    await shot('01-menu.png');
    phase('menu-open', { headless: false });

    // ---- 2. real picker (or restored handle if the profile already has one)
    const pre = await C.readHandleInfo(page, { probeFiles: false });
    proof.nativeApiCheck = pre.native;
    C.assert(pre.native?.showDirectoryPickerIsNative, 'window.showDirectoryPicker is not native code (overridden?) - this would not be a real picker');
    proof.idbBeforePick = pre;
    if (pre.isFileSystemDirectoryHandle) {
      C.log('ПРЕДУПРЕЖДЕНИЕ: профиль уже содержит handle gameDir; диалог выбора папки может не появиться (проверьте pickerKind).');
    }
    const flow = await C.chooseFolderFlow(page, { mode, gtaDir: gta?.dir, out, shot, pickTimeoutMs });
    proof.pickerKind = flow.pickerKind;
    proof.pick = flow;
    phase('picker-flow', { pickerKind: flow.pickerKind, restore: flow.restore, waitForPickMs: flow.waitForPickMs ?? null });
    await shot('02-after-pick.png');
    if (waitLoad) {
      const r = await C.pollState(page, ['warmup', 'playing'], { timeoutMs: loadTimeoutMs, intervalMs: 1000, label: 'first-load', tickMs: 15000 });
      C.assert(r.ok, `first load did not finish: ${JSON.stringify(r.state)}`);
      phase('first-load-finished', { state: r.state.state, ms: r.ms });
      await shot('03-after-first-load.png');
    } else {
      phase('first-load-not-awaited', { note: 'use --wait-load to wait for warmup/playing before the reload' });
    }

    // ---- 3. IndexedDB evidence
    const idb = await C.readHandleInfo(page, { probeFiles: true });
    proof.idbAfterPick = idb;
    phase('indexeddb-after-pick', { idb });
    C.assert(idb.dbExists === true && idb.storeExists === true && idb.hasKey === true, `indexedDB opensa-loader/handles/gameDir missing: ${JSON.stringify(idb)}`);
    C.assert(idb.isFileSystemDirectoryHandle === true, 'stored value is not a FileSystemDirectoryHandle');
    C.assert(idb.kind === 'directory' && typeof idb.name === 'string' && idb.name.length > 0, 'handle kind/name unexpected');
    C.assert(idb.queryPermissionRead === 'granted', `queryPermission(read) = ${idb.queryPermissionRead}`);
    if (gta) {
      proof.pickedNameMatchesGtaDir = idb.name === gta.basename;
      C.assert(proof.pickedNameMatchesGtaDir, `picked folder name "${idb.name}" differs from basename(GTA_DIR) "${gta.basename}"`);
      if (idb.gta3ImgSizeBytes != null) C.assert(idb.gta3ImgSizeBytes === gta.gta3Bytes, 'gta3.img size via handle differs from stat of GTA_DIR');
    }

    // ---- 4. RELOAD (restore path)
    const restoreProbe = async (label) => {
      const rec = { label };
      rec.idbOnMenu = await C.readHandleInfo(page, { probeFiles: false });
      await shotAs(`${label}-`)('menu.png');
      rec.flow = await C.chooseFolderFlow(page, { mode, gtaDir: gta?.dir, out, shot: shotAs(`${label}-`), pickTimeoutMs, tag: `${label}-` });
      await shotAs(`${label}-`)('after-restore.png');
      rec.outcome =
        rec.flow.restore === 'auto-load-without-dialog'
          ? 'loaded WITHOUT a new dialog or permission prompt (restore() granted the stored handle)'
          : rec.flow.pickerKind === 'none-restored-handle-permission-reprompt'
            ? 'folder prompt shown; requestPermission() browser prompt needed (stored handle kept, no folder re-selection)'
            : `folder prompt shown; ${rec.flow.pickerKind}`;
      return rec;
    };
    await page.reload({ waitUntil: 'load' });
    await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).waitFor({ timeout: 60000 });
    proof.reload = await restoreProbe('reload');
    phase('reload-restore', { outcome: proof.reload.outcome });

    // ---- 5. optional full browser restart on the same profile
    if (restartCheck) {
      C.log('Перезапуск Brave на том же профиле (restart-check)...');
      await C.sleep(3000);
      proof.restartBrowserStop = await C.stopBrave(handle);
      handle = null;
      await openBrowserAndPage();
      await page.goto(C.PREVIEW_URL, { waitUntil: 'load' });
      await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).waitFor({ timeout: 60000 });
      proof.restart = await restoreProbe('restart');
      phase('restart-restore', { outcome: proof.restart.outcome });
    }

    C.assert(proof.errors.length === 0, JSON.stringify(proof.errors));
    C.assert(proof.pickerKind.startsWith('native-'), `no native picker was used (pickerKind=${proof.pickerKind}); cannot claim a real folder choice`);
    proof.realFolderChoiceClaimAllowed = true;
    proof.completed = true;
  } catch (e) {
    proof.failure = e.stack || String(e);
    console.error('FAILED:', proof.failure);
    process.exitCode = 1;
    if (page && fs.existsSync(out)) await shotAs('')('failure.png').catch(() => {});
  } finally {
    if (handle) proof.browserStop = await C.stopBrave(handle).catch((e) => ({ error: String(e) }));
    try {
      if (fs.existsSync(out)) {
        proof.after = C.sourceHashes(SCRIPT_FILES);
        proof.drift = C.diffHashes(proof.before ?? {}, proof.after);
        if (proof.drift.length) {
          proof.completed = false;
          proof.realFolderChoiceClaimAllowed = false;
          process.exitCode = 1;
        }
      }
    } catch (e) {
      proof.hashError = String(e);
    }
    // Only a profile created by this run in os.tmpdir() named opensa-release-* may be removed; --profile-dir never.
    try {
      proof.profileCleanup = keepProfile ? { removed: false, reason: '--keep-profile' } : C.removeOwnedProfile(profile);
    } catch (e) {
      proof.profileCleanup = { error: String(e) };
    }
    proof.finishedAt = new Date().toISOString();
    if (fs.existsSync(out)) save();
    releaseLock();
    if (!proof.completed) process.exitCode = 1;
  }
})();
