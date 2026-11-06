/**
 * Headed WebGL / GPU facts for the production preview. PREPARED, NOT RUN.
 *
 * HEADED Brave (headless:false) on a FRESH temporary profile (os.tmpdir()/opensa-release-*, removed at the end - it is
 * created by this script). Opens the production preview, goes Menu -> "Run San Andreas [local only]" -> folder prompt
 * and STOPS there (it never clicks "Choose game folder", so no folder is read). Then records:
 *   - WebGL2 and WebGL1: VERSION, masked VENDOR/RENDERER, WEBGL_debug_renderer_info unmasked vendor/renderer,
 *     MAX_TEXTURE_SIZE and related limits, context attributes, extensions, a failIfMajorPerformanceCaveat context,
 *     a clear+readPixels smoke test;
 *   - CDP SystemInfo.getInfo (gpu devices, driver, featureStatus, auxAttributes, workarounds) from the browser target;
 *   - a chrome://gpu page capture (screenshot + best-effort text);
 *   - the profile's Local State "hardware_acceleration_mode" (user setting) read after shutdown.
 * Failure flag (proof.softwareRenderingFlag = true, completed=false): SwiftShader / software / llvmpipe renderer,
 * a hardware-only context that cannot be created, or a featureStatus entry for webgl that says software/disabled.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const C = require('./common.cjs');

const args = C.parseArgs();
const out = process.env.ENGINE_PROOF_OUTPUT_DIR;
const SELF = path.relative(C.ROOT, __filename);
const SCRIPT_FILES = [SELF, path.relative(C.ROOT, path.join(__dirname, 'common.cjs'))];
const SOFT = /swiftshader|software|llvmpipe|softpipe|microsoft basic render|apple software renderer|mesa offscreen/i;
const FORBIDDEN_FLAGS = /--(disable-gpu|use-gl|use-angle|use-gpu-in-tests|ignore-gpu-blocklist|enable-unsafe-swiftshader|disable-gpu-compositing|headless)/;

C.assertFreshOut(out);
C.assertNoLocks();
C.assert(!args['profile-dir'], 'this script always uses its own fresh temporary profile (no --profile-dir)');
const profile = C.prepareProfile({ dir: null });

const proof = {
  script: SELF,
  startedAt: new Date().toISOString(),
  headless: false,
  args: { ...args },
  profile: { dir: profile.dir, auto: true },
  errors: [],
  ignored: [],
  screenshots: [],
  phases: [],
  softwareRenderingFlag: null,
  completed: false,
};
let releaseLock = () => {};
let handle = null;
let page = null;
const save = () => fs.writeFileSync(path.join(out, 'proof.json'), JSON.stringify(proof, null, 2));
const shot = async (name, p = page) => {
  await p.screenshot({ path: path.join(out, name) });
  proof.screenshots.push(name);
  save();
};
const phase = (name, data = {}) => {
  proof.phases.push({ name, at: new Date().toISOString(), ...data });
  save();
};

/** Evaluated in the page. */
const WEBGL_FN = () => {
  const res = {};
  const P = (gl, n) => {
    try {
      const v = gl.getParameter(gl[n]);
      return ArrayBuffer.isView(v) ? Array.from(v) : v;
    } catch (e) {
      return `error: ${e}`;
    }
  };
  for (const type of ['webgl2', 'webgl']) {
    const r = { type };
    res[type] = r;
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    let gl = null;
    try {
      gl = c.getContext(type, {});
    } catch (e) {
      r.error = String(e);
    }
    r.created = !!gl;
    if (!gl) continue;
    r.version = gl.getParameter(gl.VERSION);
    r.shadingLanguageVersion = gl.getParameter(gl.SHADING_LANGUAGE_VERSION);
    r.vendorMasked = gl.getParameter(gl.VENDOR);
    r.rendererMasked = gl.getParameter(gl.RENDERER);
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    r.debugRendererInfoAvailable = !!dbg;
    if (dbg) {
      r.unmaskedVendor = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL);
      r.unmaskedRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
    }
    r.limits = {};
    for (const n of ['MAX_TEXTURE_SIZE', 'MAX_RENDERBUFFER_SIZE', 'MAX_CUBE_MAP_TEXTURE_SIZE', 'MAX_VIEWPORT_DIMS', 'MAX_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_TEXTURE_IMAGE_UNITS', 'MAX_COMBINED_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_ATTRIBS', 'MAX_VARYING_VECTORS', 'MAX_VERTEX_UNIFORM_VECTORS', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'ALIASED_LINE_WIDTH_RANGE', 'ALIASED_POINT_SIZE_RANGE', 'MAX_SAMPLES', 'MAX_3D_TEXTURE_SIZE', 'MAX_ARRAY_TEXTURE_LAYERS', 'MAX_DRAW_BUFFERS', 'MAX_COLOR_ATTACHMENTS']) {
      if (gl[n] !== undefined) r.limits[n] = P(gl, n);
    }
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    r.maxAnisotropy = an ? gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : null;
    r.contextAttributes = gl.getContextAttributes();
    r.extensions = gl.getSupportedExtensions() || [];
    r.extensionCount = r.extensions.length;
    r.hasS3tc = r.extensions.some((e) => /s3tc/.test(e));
    r.hasFloatTextures = r.extensions.some((e) => /float/.test(e));
    // smoke test: draw-free clear + readback
    gl.clearColor(1, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    r.clearReadbackRGBA = Array.from(px);
    // does a context exist when the browser may NOT fall back to software?
    let hw = null;
    try {
      const c2 = document.createElement('canvas');
      hw = c2.getContext(type, { failIfMajorPerformanceCaveat: true });
    } catch (e) {
      r.hardwareContextError = String(e);
    }
    r.hardwareOnlyContextCreated = !!hw;
    hw?.getExtension('WEBGL_lose_context')?.loseContext();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  res.env = {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory_GiB: navigator.deviceMemory ?? null,
    devicePixelRatio: window.devicePixelRatio,
    screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight, colorDepth: screen.colorDepth },
    webdriver: navigator.webdriver,
    webgpuApiPresent: 'gpu' in navigator,
  };
  return res;
};

/** Best-effort text of chrome://gpu, walking open shadow roots. */
const DEEP_TEXT_FN = () => {
  const parts = [];
  const walk = (n) => {
    if (n.nodeType === 3) {
      const t = n.textContent.trim();
      if (t) parts.push(t);
    }
    if (n.shadowRoot) walk(n.shadowRoot);
    for (const ch of n.childNodes || []) walk(ch);
  };
  walk(document.documentElement);
  return parts.join('\n').slice(0, 60000);
};

(async () => {
  try {
    proof.preview = await C.checkPreview({ allowStaleDist: !!args['allow-stale-dist'] });
    fs.mkdirSync(out, { recursive: true });
    releaseLock = C.acquireLock('release-headed-webgl', out);
    proof.before = C.sourceHashes(SCRIPT_FILES);
    handle = await C.launchBrave({ profileDir: profile.dir });
    proof.browser = { pid: handle.pid, port: handle.port, version: handle.version, args: handle.args, headless: false };
    C.assert(!handle.args.some((a) => FORBIDDEN_FLAGS.test(a)), 'launch args must not alter GPU/headless behaviour');
    proof.powerAssertionsAtLaunch = execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' });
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

    // ---- menu -> folder prompt (stop before choosing)
    await page.goto(C.PREVIEW_URL, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).waitFor({ timeout: 60000 });
    await C.sleep(1000);
    await shot('01-menu.png');
    const menuState = await C.bootState(page);
    C.assert(!menuState.buttons.some((t) => /Run Extended SA/.test(t)), 'dev-only menu item present: not the production bundle');
    await page.getByRole('button', { name: 'Run San Andreas [local only]', exact: true }).click();
    const folder = await C.pollState(page, ['folder'], { timeoutMs: 30000, intervalMs: 250, label: 'folder-prompt' });
    C.assert(folder.ok, `folder prompt not reached: ${JSON.stringify(folder.state)}`);
    await C.sleep(3000);
    const still = await C.bootState(page);
    C.assert(still.state === 'folder', `must stay on the folder prompt (nothing chosen), got ${still.state}`);
    await shot('02-folder-prompt-before-choice.png');
    phase('reached-folder-prompt', { state: still.state });

    // ---- WebGL facts from the page
    proof.webgl = await page.evaluate(WEBGL_FN);
    phase('webgl-queried');
    await shot('03-after-webgl-query.png');

    // ---- browser-level GPU info (CDP SystemInfo, browser target)
    try {
      const bs = await handle.browser.newBrowserCDPSession();
      proof.systemInfo = await bs.send('SystemInfo.getInfo');
    } catch (e) {
      proof.systemInfoError = String(e.message ?? e);
    }

    // ---- chrome://gpu capture (best effort)
    try {
      const gpuPage = await handle.context.newPage();
      await gpuPage.goto('chrome://gpu', { waitUntil: 'load', timeout: 30000 });
      await C.sleep(4000);
      proof.chromeGpuText = await gpuPage.evaluate(DEEP_TEXT_FN).catch((e) => `error: ${e}`);
      await shot('04-chrome-gpu.png', gpuPage);
      await gpuPage.close().catch(() => {});
    } catch (e) {
      proof.chromeGpuError = String(e.message ?? e);
    }

    // ---- verdict
    const g2 = proof.webgl.webgl2;
    const g1 = proof.webgl.webgl;
    const rend = (g) => [g.rendererMasked, g.unmaskedRenderer, g.vendorMasked, g.unmaskedVendor].filter(Boolean).join(' | ');
    const flags = {
      webgl2Missing: !g2.created,
      webgl2SoftwareRenderer: g2.created && SOFT.test(rend(g2)),
      webgl1SoftwareRenderer: g1.created && SOFT.test(rend(g1)),
      webgl2HardwareOnlyContextFailed: g2.created && !g2.hardwareOnlyContextCreated,
      featureStatusSoftwareOrDisabled: false,
      deviceSoftware: false,
    };
    const fs0 = proof.systemInfo?.gpu?.featureStatus;
    if (fs0) {
      for (const [k, v] of Object.entries(fs0)) if (/webgl/i.test(k) && /software|disabled|unavailable/i.test(String(v))) flags.featureStatusSoftwareOrDisabled = true;
    }
    for (const d of proof.systemInfo?.gpu?.devices ?? []) if (SOFT.test(`${d.vendorString} ${d.deviceString} ${d.driverVendor}`)) flags.deviceSoftware = true;
    proof.verdictFlags = flags;
    proof.softwareRenderingFlag = Object.values(flags).some(Boolean);
    proof.summary = {
      webgl2Renderer: g2.created ? { masked: g2.rendererMasked, unmasked: g2.unmaskedRenderer ?? null, vendorUnmasked: g2.unmaskedVendor ?? null } : null,
      maxTextureSize: g2.created ? g2.limits.MAX_TEXTURE_SIZE : null,
      note: 'facts only; softwareRenderingFlag=true means the renderer looks like software (failure for a release claim)',
    };
    C.assert(!proof.softwareRenderingFlag, `software rendering suspected: ${JSON.stringify(flags)}`);
    C.assert(proof.errors.length === 0, JSON.stringify(proof.errors));
    proof.completed = true;
  } catch (e) {
    proof.failure = e.stack || String(e);
    console.error('FAILED:', proof.failure);
    process.exitCode = 1;
    if (page && fs.existsSync(out)) await shot('failure.png').catch(() => {});
  } finally {
    if (handle) proof.browserStop = await C.stopBrave(handle).catch((e) => ({ error: String(e) }));
    try {
      const ls = JSON.parse(fs.readFileSync(path.join(profile.dir, 'Local State'), 'utf8'));
      proof.localState = { hardware_acceleration_mode: ls.hardware_acceleration_mode ?? '(key absent = default, acceleration on)' };
    } catch (e) {
      proof.localState = { error: String(e.message ?? e) };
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
    try {
      proof.profileCleanup = C.removeOwnedProfile(profile);
    } catch (e) {
      proof.profileCleanup = { error: String(e) };
    }
    proof.finishedAt = new Date().toISOString();
    if (fs.existsSync(out)) save();
    releaseLock();
    if (!proof.completed) process.exitCode = 1;
  }
})();
