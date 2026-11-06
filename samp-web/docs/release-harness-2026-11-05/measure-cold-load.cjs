/**
 * Cold-load measurement of the production preview with a real GTA folder. PREPARED, NOT RUN.
 *
 * Uses the persistent profile (--profile-dir) in which verify-real-folder-picker.cjs already stored the
 * FileSystemDirectoryHandle. Each run starts a NEW Brave process on that profile (cold process, same IndexedDB),
 * opens the production preview, goes Menu -> Run San Andreas -> (restore | Choose game folder) and waits for the
 * game state "playing" (`.sa-game.sa-fade-in`, boot phase 'playing' = world ready). It only MEASURES and reports
 * numbers with units; it draws no conclusion about "fast"/"slow".
 *
 * Measurement instruments (NOT game logic substitutions; disclosed in proof.instruments):
 *  - addInitScript: (a) a 50 ms interval that stamps performance.now() when DOM/window markers first appear,
 *    (b) capture-phase click stamps, (c) disk-read probe: wrappers on FileSystemFileHandle.getFile,
 *        Blob.prototype.slice/arrayBuffer/text/bytes/stream and FileReader.readAs* that COUNT bytes of Blobs derived
 *        from getFile() and then call the original unchanged. (--instrument=off disables (c) for an overhead check.)
 *  - CDP Network (cache disabled so the shell's transfer is counted), Performance, Memory, Runtime.getHeapUsage.
 *  - launch flag --enable-precise-memory-info (so performance.memory is not quantised).
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const C = require('./common.cjs');

const args = C.parseArgs();
const out = process.env.ENGINE_PROOF_OUTPUT_DIR;
const mode = args.mode ?? 'human';
const SELF = path.relative(C.ROOT, __filename);
const SCRIPT_FILES = [SELF, path.relative(C.ROOT, path.join(__dirname, 'common.cjs'))];

C.assert(['human', 'osascript'].includes(mode), 'use --mode=human or --mode=osascript (only used if the profile has no usable handle)');
C.assertFreshOut(out);
C.assertNoLocks();
const gta = C.validateGtaDir(process.env.GTA_DIR, { required: true });
const profile = C.prepareProfile({ dir: args['profile-dir'], gtaDir: gta.dir, requireExisting: true });
C.assert(!profile.auto, '--profile-dir is required (persistent profile)');
const runs = C.intArg(args, 'runs', 1);
C.assert(runs >= 1 && runs <= 5, '--runs must be 1..5');
const instrument = (args.instrument ?? 'on') === 'on';
const loadTimeoutMs = C.intArg(args, 'load-timeout-s', 1800) * 1000;
const pickTimeoutMs = C.intArg(args, 'pick-timeout-s', mode === 'human' ? 900 : 240) * 1000;
const settleMs = C.intArg(args, 'settle-ms', 3000);
const sampleEveryMs = C.intArg(args, 'sample-every-s', 5) * 1000;

const proof = {
  script: SELF,
  startedAt: new Date().toISOString(),
  headless: false,
  mode,
  args: { ...args },
  units: {
    '*_ms': 'milliseconds',
    '*_bytes': 'bytes',
    '*_kib': 'KiB (1024 bytes)',
    'du_sk': 'KiB blocks as printed by du -sk',
    'marks': 'performance.now() of the page (ms since navigation start), first time the marker was seen by a 50 ms poll',
  },
  profile: { dir: profile.dir, persistent: true, removedByScript: false },
  instruments: {
    initScriptMarks: true,
    diskProbe: instrument,
    cdpNetworkCacheDisabled: true,
    preciseMemoryFlag: '--enable-precise-memory-info',
    caveats: [
      'CDP Network/performance resource entries cover the main page only; dedicated-worker requests are not included.',
      'The disk probe counts main-thread Blob reads derived from FileSystemFileHandle.getFile(); reads inside workers, createImageBitmap(blob) or URL.createObjectURL(blob) are not counted.',
      'macOS file cache is not purged (no sudo): the second and later runs read gta3.img possibly from the OS cache. Run 1 after a reboot is the closest to "cold disk".',
      'Marker timestamps come from a 50 ms interval and are late by up to 50 ms, more while the main thread is busy.',
      'Time spent waiting for a human (permission bubble / dialog) is reported separately and included in click-to-playing.',
    ],
  },
  gta: {
    basename: gta.basename,
    gta3Img_bytes: gta.gta3Bytes,
    installDir_du_sk: Number(execFileSync('du', ['-sk', gta.dir], { encoding: 'utf8' }).split(/\s+/)[0]),
  },
  errors: [],
  ignored: [],
  screenshots: [],
  runs: [],
  completed: false,
};
let releaseLock = () => {};
let handle = null;
let page = null;
const save = () => fs.writeFileSync(path.join(out, 'proof.json'), JSON.stringify(proof, null, 2));

/** Injected into every document (measurement only). */
function initProbe({ diskProbe }) {
  if (window.__marks) return;
  const marks = (window.__marks = {});
  const mark = (k) => {
    if (!(k in marks)) marks[k] = performance.now();
  };
  document.addEventListener(
    'click',
    (e) => {
      const b = e.target && e.target.closest ? e.target.closest('button') : null;
      if (b) mark('click:' + (b.textContent || '').trim());
    },
    true,
  );
  setInterval(() => {
    const btns = [...document.querySelectorAll('button')].map((b) => (b.textContent || '').trim());
    if (btns.some((t) => /^Run San Andreas/.test(t))) mark('menu');
    if (btns.includes('Choose game folder')) mark('folderPrompt');
    if (document.querySelector('.sa-preloader')) mark('loading');
    if (document.querySelector('.sa-game')) mark('gameMounted');
    if (document.querySelector('.sa-game.sa-hidden')) mark('warmup');
    if (document.querySelector('.sa-game.sa-fade-in')) mark('playing');
    if (window.__opensaAssets) mark('assetsApi');
    if (window.__opensaMp && window.__opensaMp.mp) mark('mpApi');
    if (document.querySelector('.sa-panel--error')) mark('error');
  }, 50);
  if (!diskProbe) return;
  const tagged = new WeakSet();
  const names = new Set();
  const st = { getFileCalls: 0, readCalls: 0, bytesRequested: 0, largestRead: 0, byMethod: {}, firstReadAt: null, lastReadAt: null };
  const note = (method, size) => {
    const now = performance.now();
    st.readCalls++;
    st.bytesRequested += size;
    if (size > st.largestRead) st.largestRead = size;
    st.byMethod[method] = (st.byMethod[method] || 0) + size;
    if (st.firstReadAt === null) st.firstReadAt = now;
    st.lastReadAt = now;
  };
  const wrap = (proto, name, make) => {
    const orig = proto && proto[name];
    if (typeof orig !== 'function') return;
    Object.defineProperty(proto, name, { value: make(orig), configurable: true, writable: true });
  };
  wrap(window.FileSystemFileHandle && FileSystemFileHandle.prototype, 'getFile', (orig) =>
    function (...a) {
      const p = Reflect.apply(orig, this, a);
      const nm = this && this.name;
      return p.then((f) => {
        tagged.add(f);
        st.getFileCalls++;
        names.add(nm);
        return f;
      });
    },
  );
  wrap(Blob.prototype, 'slice', (orig) =>
    function (...a) {
      const r = Reflect.apply(orig, this, a);
      if (tagged.has(this)) tagged.add(r);
      return r;
    },
  );
  for (const m of ['arrayBuffer', 'text', 'bytes', 'stream']) {
    wrap(Blob.prototype, m, (orig) =>
      function (...a) {
        if (tagged.has(this)) note(m, this.size);
        return Reflect.apply(orig, this, a);
      },
    );
  }
  for (const m of ['readAsArrayBuffer', 'readAsText', 'readAsDataURL', 'readAsBinaryString']) {
    wrap(window.FileReader && FileReader.prototype, m, (orig) =>
      function (blob, ...a) {
        if (blob && tagged.has(blob)) note('FileReader.' + m, blob.size);
        return Reflect.apply(orig, this, [blob, ...a]);
      },
    );
  }
  window.__diskProbe = { snapshot: () => ({ ...st, byMethod: { ...st.byMethod }, uniqueFilesOpened: names.size }) };
}

/** Collects numeric leaves whose key looks like one of the fields another agent is adding to the snapshot. */
function inspectSnapshot(snap) {
  const exact = ['bytesRead', 'filesRead', 'peakResidentBytes'];
  const found = {};
  const walk = (v, p, depth) => {
    if (v == null || depth > 6) return;
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k, depth + 1);
      return;
    }
    const key = p.split('.').pop();
    if (exact.includes(key) || /^(prepare|init|load)([A-Z_].*|)$/i.test(key)) (found[p] ??= v);
  };
  walk(snap, '', 0);
  const keys = Object.keys(found).map((k) => k.split('.').pop());
  return {
    found,
    missingExact: exact.filter((k) => !keys.includes(k)),
    timingFieldsPresent: {
      prepare: keys.some((k) => /^prepare/i.test(k)),
      init: keys.some((k) => /^init/i.test(k)),
      load: keys.some((k) => /^load/i.test(k)),
    },
  };
}

async function oneRun(n) {
  const dir = path.join(out, `run-${n}`);
  fs.mkdirSync(dir);
  const run = { n, startedAt: new Date().toISOString(), errors: [], screenshots: [], samples: [], requests: [] };
  proof.runs.push(run);
  const shot = async (name) => {
    const file = `run-${n}/${name}`;
    await page.screenshot({ path: path.join(out, file) });
    run.screenshots.push(file);
    proof.screenshots.push(file);
    save();
  };
  handle = await C.launchBrave({ profileDir: profile.dir, extraArgs: ['--enable-precise-memory-info'] });
  run.browser = { pid: handle.pid, version: handle.version, args: handle.args, headless: false };
  run.powerAssertions = execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' });
  page = await C.openPage(handle);
  page.on('pageerror', (e) => run.errors.push({ pageerror: e.message }));
  page.on('requestfailed', (r) => run.errors.push({ request: r.url(), error: r.failure()?.errorText }));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const u = m.location().url || '';
    if (u === new URL('/favicon.ico', C.PREVIEW_URL).href) {
      proof.ignored.push({ run: n, console: m.text(), url: u, reason: 'automatic favicon request' });
      return;
    }
    run.errors.push({ console: m.text(), url: u });
  });
  await handle.context.addInitScript(initProbe, { diskProbe: instrument });
  const cdp = await handle.context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Performance.enable');
  const reqs = new Map();
  let netEncoded = 0;
  cdp.on('Network.requestWillBeSent', (e) => reqs.set(e.requestId, { url: e.request.url, type: e.type }));
  cdp.on('Network.responseReceived', (e) => {
    const r = reqs.get(e.requestId);
    if (r) Object.assign(r, { status: e.response.status, mime: e.response.mimeType, fromDiskCache: !!e.response.fromDiskCache, fromServiceWorker: !!e.response.fromServiceWorker });
  });
  cdp.on('Network.loadingFinished', (e) => {
    netEncoded += e.encodedDataLength;
    const r = reqs.get(e.requestId);
    if (r) r.encoded_bytes = e.encodedDataLength;
  });
  const bytesAt = {};
  const seen = new Set();
  const t0 = Date.now();
  const observe = (st) => {
    const keys = [`state:${st.state}`];
    if (st.assetsApi === 'object') keys.push('assetsApi');
    if (st.mpApi) keys.push('mpApi');
    for (const k of keys) {
      if (!seen.has(k)) {
        seen.add(k);
        bytesAt[k] = { network_encoded_bytes: netEncoded, observedAt_ms: Date.now() - t0 };
      }
    }
  };
  const sample = async () => {
    const s = { observedAt_ms: Date.now() - t0 };
    s.browserTree = C.treeRssKiB(handle.pid);
    s.network_encoded_bytes = netEncoded;
    try {
      const h = await cdp.send('Runtime.getHeapUsage');
      s.cdpHeap = { used_bytes: h.usedSize, total_bytes: h.totalSize };
    } catch (e) {
      s.cdpHeapError = String(e.message ?? e);
    }
    try {
      s.page = await page.evaluate(() => ({
        perfMemory: performance.memory ? { used_bytes: performance.memory.usedJSHeapSize, total_bytes: performance.memory.totalJSHeapSize, limit_bytes: performance.memory.jsHeapSizeLimit } : null,
        disk: window.__diskProbe ? window.__diskProbe.snapshot() : null,
        state: window.__marks ? Object.keys(window.__marks).length : null,
      }));
    } catch (e) {
      s.pageError = String(e.message ?? e);
    }
    run.samples.push(s);
  };

  // ---- navigate (cold process, cache disabled)
  const navT = Date.now();
  await page.goto(C.PREVIEW_URL, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).waitFor({ timeout: 60000 });
  run.navToMenuVisible_ms = Date.now() - navT;
  bytesAt.menu = { network_encoded_bytes: netEncoded };
  await shot('01-menu.png');
  run.beforeFlow = await C.readHandleInfo(page, { probeFiles: false });
  run.storedHandleOnMenu = !!run.beforeFlow.isFileSystemDirectoryHandle;

  // ---- flow (restore or prompt), with the sampler running in parallel
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      await sample();
      await C.sleep(sampleEveryMs);
    }
  })();
  let flowRec;
  try {
    // observe states from a tight poll started before the click so milestones are not missed
    const watcher = (async () => {
      while (sampling) {
        const st = await C.bootState(page);
        observe(st);
        await C.sleep(250);
      }
    })();
    flowRec = await C.chooseFolderFlow(page, { mode, gtaDir: gta.dir, out: dir, shot, pickTimeoutMs, tag: `run${n}-` });
    run.flow = flowRec;
    const r = await C.pollState(page, ['playing'], { timeoutMs: loadTimeoutMs, intervalMs: 250, label: `run-${n}-load`, tickMs: 15000, onSample: observe });
    C.assert(r.ok, `run ${n} did not reach playing: ${JSON.stringify(r.state)}`);
    await C.sleep(settleMs);
    observe(await C.bootState(page));
    sampling = false;
    await watcher;
  } finally {
    sampling = false;
    await sampler.catch(() => {});
  }
  await sample();
  await shot('02-playing.png');
  run.measurementKind = flowRec.pickerKind?.startsWith('none-restored')
    ? flowRec.restore === 'auto-load-without-dialog'
      ? 'restore-path, no dialog and no permission prompt'
      : 'restore-path, includes a browser permission prompt answered by a human/osascript'
    : 'INCLUDES a new folder selection (profile had no usable handle); times contain human/dialog wait';

  // ---- final collection
  const fin = await page.evaluate(() => {
    const r = {};
    r.marks = window.__marks ? { ...window.__marks } : null;
    r.disk = window.__diskProbe ? window.__diskProbe.snapshot() : null;
    try {
      r.assetsSnapshot = window.__opensaAssets && typeof window.__opensaAssets.snapshot === 'function' ? window.__opensaAssets.snapshot() : null;
    } catch (e) {
      r.assetsSnapshot = { error: String(e) };
    }
    r.assetsApiKeys = window.__opensaAssets ? Object.keys(window.__opensaAssets) : null;
    r.perfMemory = performance.memory
      ? { used_bytes: performance.memory.usedJSHeapSize, total_bytes: performance.memory.totalJSHeapSize, limit_bytes: performance.memory.jsHeapSizeLimit }
      : null;
    r.resources = performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      initiatorType: e.initiatorType,
      transferSize_bytes: e.transferSize,
      encodedBodySize_bytes: e.encodedBodySize,
      decodedBodySize_bytes: e.decodedBodySize,
      startTime_ms: e.startTime,
      responseEnd_ms: e.responseEnd,
    }));
    const nav = performance.getEntriesByType('navigation')[0];
    r.navigation = nav ? nav.toJSON() : null;
    r.paint = performance.getEntriesByType('paint').map((e) => ({ name: e.name, startTime_ms: e.startTime }));
    r.env = { hardwareConcurrency: navigator.hardwareConcurrency, deviceMemory_GiB: navigator.deviceMemory ?? null, devicePixelRatio: window.devicePixelRatio };
    return r;
  });
  const m = fin.marks ?? {};
  const d = (a, b) => (a in m && b in m ? Math.round((m[b] - m[a]) * 10) / 10 : null);
  run.marks_ms = m;
  run.derived_ms = {
    navigationStart_to_menu: m.menu ?? null,
    runClick_to_folderPrompt: d('click:Run San Andreas [local only]', 'folderPrompt'),
    runClick_to_loading: d('click:Run San Andreas [local only]', 'loading'),
    chooseClick_to_loading: d('click:Choose game folder', 'loading'),
    loading_to_assetsApi: d('loading', 'assetsApi'),
    loading_to_warmup: d('loading', 'warmup'),
    loading_to_playing: d('loading', 'playing'),
    assetsApi_to_playing: d('assetsApi', 'playing'),
    mpApi_to_playing: d('mpApi', 'playing'),
    runClick_to_playing: d('click:Run San Andreas [local only]', 'playing'),
    navigationStart_to_playing: m.playing ?? null,
    note: 'null = marker not observed. Time before "loading" includes any human wait in the permission prompt.',
  };
  run.network = {
    totalEncoded_bytes: netEncoded,
    atMilestones: bytesAt,
    requestCount: reqs.size,
    requests: [...reqs.values()].slice(0, 400),
    requestsTruncated: reqs.size > 400,
  };
  const resSum = (k) => fin.resources.reduce((s, e) => s + (e[k] || 0), 0);
  run.resourceTiming = {
    count: fin.resources.length,
    transferSizeSum_bytes: resSum('transferSize_bytes'),
    encodedBodySizeSum_bytes: resSum('encodedBodySize_bytes'),
    decodedBodySizeSum_bytes: resSum('decodedBodySize_bytes'),
    entries: fin.resources.slice(0, 400),
    truncated: fin.resources.length > 400,
  };
  run.navigationTiming = fin.navigation;
  run.paint = fin.paint;
  run.env = fin.env;
  run.diskProbe = instrument ? fin.disk : 'disabled (--instrument=off)';
  run.assets = {
    apiKeys: fin.assetsApiKeys,
    snapshotPresent: fin.assetsSnapshot != null,
    inspect: fin.assetsSnapshot ? inspectSnapshot(fin.assetsSnapshot) : null,
  };
  const snapJson = JSON.stringify(fin.assetsSnapshot ?? null);
  run.assets.snapshot = snapJson.length > 200000 ? { truncated: true, bytes: snapJson.length, head: snapJson.slice(0, 200000) } : fin.assetsSnapshot;
  run.performanceMemory = fin.perfMemory;
  run.cdp = {
    performanceMetrics: (await cdp.send('Performance.getMetrics')).metrics,
    domCounters: await cdp.send('Memory.getDOMCounters'),
    heapUsage: await cdp.send('Runtime.getHeapUsage'),
  };
  run.sampledPeaks = {
    note: 'maxima of the periodic samples (every ' + sampleEveryMs / 1000 + ' s), not true peaks',
    perfMemoryUsed_bytes: Math.max(0, ...run.samples.map((s) => s.page?.perfMemory?.used_bytes ?? 0)),
    cdpHeapUsed_bytes: Math.max(0, ...run.samples.map((s) => s.cdpHeap?.used_bytes ?? 0)),
    browserTreeRss_kib: Math.max(0, ...run.samples.map((s) => s.browserTree?.rssKiB ?? 0)),
  };
  run.errorsCount = run.errors.length;
  C.assert(run.errors.length === 0, `run ${n} errors: ${JSON.stringify(run.errors)}`);
  run.reachedPlaying = true;
  run.finishedAt = new Date().toISOString();
  save();
  run.browserStop = await C.stopBrave(handle);
  handle = null;
}

(async () => {
  try {
    proof.preview = await C.checkPreview({ allowStaleDist: !!args['allow-stale-dist'] });
    fs.mkdirSync(out, { recursive: true });
    releaseLock = C.acquireLock('release-measure-cold-load', out);
    proof.before = C.sourceHashes(SCRIPT_FILES);
    save();
    for (let n = 1; n <= runs; n++) {
      C.log(`=== run ${n}/${runs}`);
      await oneRun(n);
      await C.sleep(3000);
    }
    proof.completed = proof.runs.every((r) => r.reachedPlaying);
  } catch (e) {
    proof.failure = e.stack || String(e);
    console.error('FAILED:', proof.failure);
    process.exitCode = 1;
    const cur = proof.runs[proof.runs.length - 1];
    if (cur && page && fs.existsSync(out)) {
      await page.screenshot({ path: path.join(out, `run-${cur.n}/failure.png`) }).catch(() => {});
      cur.errors?.length && (proof.errors = proof.errors.concat(cur.errors));
    }
  } finally {
    if (handle) {
      const cur = proof.runs[proof.runs.length - 1];
      const r = await C.stopBrave(handle).catch((e) => ({ error: String(e) }));
      if (cur) cur.browserStop = r;
    }
    try {
      if (fs.existsSync(out)) {
        proof.after = C.sourceHashes(SCRIPT_FILES);
        proof.drift = C.diffHashes(proof.before ?? {}, proof.after);
        if (proof.drift.length) proof.completed = false;
      }
    } catch (e) {
      proof.hashError = String(e);
    }
    proof.finishedAt = new Date().toISOString();
    if (fs.existsSync(out)) save();
    releaseLock();
    if (!proof.completed) process.exitCode = 1;
  }
})();
