/** Prepared modest straight moving-coast three-client fixed-side drive-by verifier.
 * Real driver200, seated SMG passenger211, external on-foot victim207. No launch during preparation.
 * Gameplay uses UI/native commands and actual buttons only. All JS is passive diagnostics/geometry.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { transitionAim, peerDelta, combatDelta, MOTION, calibrateClocks, assertW, assertCoast, assertShotCapture, assertNativeCoast, coastExposurePlan, assertLiveExposureFire, windowCorridorStations, assertWindowPlacement, assertNumericAck, coastWindowInterval, needsExposureRefinement, assertWalkStep, carSettled } = require('./moving-driveby-predicates.cjs');
const { LIMITS, assertSafety, candidates, capsuleQuery, distanceXY, movement } = require('./passenger-target-positioning.cjs');
const { assertSpreadMiss, assertWallPreserved, assertPeerFootVitals, carryingSource, assertPedBullet, assertWallGeometry, assertMp5Damage, damageRows, fixedSideGeometry, assertBlockedDamage, assertNoAuthorityPublication, assertPassengerAuthority, assertPeerPassenger, nativeRows, damageCount } = require('./verify-passenger-driveby-predicates.cjs');

if (process.argv.includes('--help')) {
  console.log('PREPARED ONLY: caffeinate -d -i -s env OPENSA_WORKSPACE_ROOT=... MOVING_DRIVEBY_APPROVAL=... node verify-moving-passenger-driveby-browser.cjs');
  console.log('Use --preflight to check exact reviewed source/compiled fixture without opening browser or socket. No runtime/Pawn edits or automatic restart.');
  console.log('Three fresh contexts on ONE owned browser (spawned PID, CDP close, SIGTERM/SIGKILL, profile-removal proof). Passenger arms (real KeyQ, /armed 29 fallback) before eligibility; aim/fire/look use the accepted canvas-dispatched pointer chord with explicit cumulative buttons masks; actual W keydown/up then measured coast while passenger focuses; two bounded veto/accepted MP5 shots, each fired in-coast at the first live-exposed frame after a SEARCHED victim coast-window placement (fixture orientation candidates with capsule-swept corridor verification; no surviving candidate is a hard bounded failure). All JS diagnostics are passive reads.');
  process.exit(0);
}
assert.ok(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--preflight'));
const root = path.resolve(process.env.OPENSA_WORKSPACE_ROOT || '/Users/roman/Downloads/SA webasm');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Native fixture proof is loopback-only');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/moving-passenger-driveby-browser');
fs.mkdirSync(output, { recursive: true });
function sourceHashes() {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name); else if (entry.isFile()) files.push(name);
    }
  };
  for (const directory of ['opensa-main/packages/game/src', 'opensa-main/apps/web/src', 'samp-web/src']) visit(directory);
  files.push('samp-web/scripts/verify-passenger-driveby-browser.cjs', 'samp-web/scripts/verify-passenger-driveby-predicates.cjs', 'samp-web/scripts/passenger-target-positioning.cjs', 'samp-web/scripts/passenger-target-positioning.test.cjs', 'samp-web/scripts/verify-passenger-driveby-browser.test.cjs',
    'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx', 'opensa-main/static/games/original-extend-0.2.0/manifest.json');
  const map=Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
  for(const name of ['verify-moving-passenger-driveby-browser.cjs','moving-driveby-predicates.cjs','moving-driveby-predicates.test.cjs','verify-passenger-driveby-predicates.cjs','passenger-target-positioning.cjs'])
    map['_prepared/'+name]=createHash('sha256').update(fs.readFileSync(path.join(__dirname,name))).digest('hex');
  return map;
}
function preflight() {
  const approvalPath=process.env.MOVING_DRIVEBY_APPROVAL;
  assert.ok(approvalPath,'Explicit root-reviewed exact source/compile manifest required before live scheduling');
  const approval=JSON.parse(fs.readFileSync(approvalPath,'utf8'));
  assert.equal(approval.reviewedByRoot,true);assert.ok(approval.reviewedUtc&&approval.reviewedReason);
  assert.deepEqual(sourceHashes(),approval.sourceHashes,'Every exact original/prepared source hash must match reviewed approval');
  const fixture=approval.fixture;
  assert.equal(fixture?.compilerExitCode,0);
  assert.equal(fixture.sourceSha256,approval.sourceHashes['omp-server/gamemodes/derby.pwn']);
  assert.equal(fixture.amxSha256,approval.sourceHashes['omp-server/gamemodes/derby.amx']);
  assert.equal(createHash('sha256').update(fs.readFileSync(fixture.compileLogPath)).digest('hex'),fixture.compileLogSha256);
  assert.match(fs.readFileSync(path.join(root,'opensa-main/vite.config.ts'),'utf8'),/hmr:\s*false/);
  return {ready:true,approvalPath,files:Object.keys(approval.sourceHashes).length};
}
if(process.argv.includes('--preflight')) {
  try { console.log(JSON.stringify(preflight(),null,2)); }
  catch(error) { console.log(JSON.stringify({ready:false,error:error.message},null,2));process.exitCode=1; }
  return;
}
const approved=preflight();
const result = { startedAt:new Date().toISOString(), scope:'PREPARED short straight real W/release/coast, three-client fixed-side MP5 only; no sustained/full steering/freeaim acceptance.',
  approved,sourceHashesBefore:sourceHashes(),commands:[],samples:[],positioning:[],shots:[],misses:[],geometry:[],native:[],phases:[],screenshots:[],errors:[] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
// Exact source snapshots are made only after fail-closed root approval and before any browser launch.
const freezeDirectory=path.join(output,'source-at-start');fs.mkdirSync(freezeDirectory,{recursive:true});
for(const [name,expected] of Object.entries(result.sourceHashesBefore)) {
  const original=name.startsWith('_prepared/')?path.join(__dirname,name.slice('_prepared/'.length)):path.join(root,name);
  const destination=path.join(freezeDirectory,name);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(original,destination);
  assert.equal(createHash('sha256').update(fs.readFileSync(destination)).digest('hex'),expected);
}
fs.writeFileSync(path.join(output,'source-hashes-before.json'),JSON.stringify(result.sourceHashesBefore,null,2));
execFileSync('/usr/bin/tar',['-czf',path.join(output,'source-at-start.tar.gz'),'-C',freezeDirectory,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'}});
save();
function oracle() {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs;
}
const near = (a, b, label) => assert.ok(Math.abs(a - b) < .035, label + ': ' + a + ' != ' + b);
const distance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));
// 2026-10-22 revision 3 (attempt-4 postmortem): the fixed spawn orientation points the window walk
// into the measured static world-collider band north of the victim (timing needs windowOpenTravel
// in [.55,.90]; clearance capped it at ~.32 — empty intersection), so the placement is now SEARCHED
// over the fixture's own orientation recipes — existing reviewed native setup commands only, no
// fixture byte changes, issued on the unoccupied car before seating. One candidate per bounded
// attempt; each candidate re-derives strict exposure, the coast-window plan and a capsule-swept
// collider-clear corridor for the whole window walk (probe below) before any W pulse. Candidate 0
// is the attempt-4 control placement (expected to be rejected by its own corridor probe, proving
// the search fails closed on the measured blocker); the /vpheading and /vproad recipes rotate the
// setup so the coast corridor runs ALONG the clear road instead of across the collider band.
const PLACEMENT_CANDIDATES = Object.freeze([
  { tag: 'spawn-heading0', commands: [], ocside: 1 },
  { tag: 'clear-road-heading180', commands: ['/vpheading'], ocside: 0 },
  { tag: 'road-south-heading90', commands: ['/vproad'], ocside: 0 },
  { tag: 'road-south-heading180', commands: ['/vproad', '/vpheading'], ocside: 0 },
]);
assert.equal(PLACEMENT_CANDIDATES.length, MOTION.maxAttempts, 'One searched placement candidate per bounded attempt required');
// Launch-phase owned-process guards: the body's finally only runs once its try block starts,
// so a pre-try spawn/CDP failure is cleaned up by the outer catch below instead.
let owned = null;
let profile = null;

(async () => {
  // Owned-browser pattern from the accepted 2026-10-22 lifecycle gate: spawn with
  // --remote-debugging-port=0, connectOverCDP, record PID/launch command, and prove
  // exit + profile removal at teardown. Deadline covers two phases x four bounded attempts.
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-moving-driveby-'));
  const executable = process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : chromium.executablePath());
  const launchArgs = ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
  const browserStderr=fs.openSync(path.join(output,'browser-stderr.log'),'w');
  owned = spawn(executable, launchArgs, { stdio: ['ignore','ignore',browserStderr] });
  fs.closeSync(browserStderr);
  result.ownedBrowserPid = owned.pid; save();
  result.browserLifecycle=[];
  const browserEvent=(type,extra={})=>{result.browserLifecycle.push({type,at:Date.now(),...extra});save();};
  owned.on('exit',(code,signal)=>browserEvent('process-exit',{code,signal}));
  owned.on('error', (error) => { result.browserLaunchError = error.message; save(); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(portFile), 'Owned proof browser must expose local CDP');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), { noDefaults: true, isLocal: true });
  browser.on('disconnected',()=>browserEvent('cdp-disconnected'));
  const browserControl = await browser.newBrowserCDPSession();
  result.launchCommand = execFileSync('ps', ['-p', String(owned.pid), '-o', 'command='], { encoding: 'utf8' }).trim(); save();
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ viewport: { width: 1280, height: 800 } })));
  const [driver, passenger, victim] = await Promise.all(contexts.map((context) => context.newPage()));
  const pages = [driver, passenger, victim];
  for(const [index,page] of pages.entries()) {
    const name=['driver','passenger','victim'][index];
    page.on('close',()=>browserEvent('page-close',{name}));
    page.on('crash',()=>browserEvent('page-crash',{name}));
  }
  const who = (page) => ['driver', 'passenger', 'victim'][pages.indexOf(page)];
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, 1200000);
  let environment;
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
  // Accepted 2026-10-22 lifecycle pointer protocol: canvas-dispatched PointerEvents with
  // explicit cumulative buttons masks. Playwright page.mouse lands on overlays, and a default
  // synthetic buttons:0 silently reconciles to no gesture (MouseButtonsSource target/mask
  // discipline), so every event carries its exact mask: RMB down 2/2, LMB-while-aiming 0/3,
  // LMB up 0/2, RMB up 2/0, look as pointermove buttons 2 with movement deltas.
  const pointerEvent = (page, type, button, buttons) => page.evaluate(([type, button, buttons]) => {
    document.querySelector('canvas').dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button, buttons,
    }));
  }, [type, button, buttons]);
  const aimDown = (page) => pointerEvent(page, 'pointerdown', 2, 2);
  const aimUp = (page) => pointerEvent(page, 'pointerup', 2, 0);
  const fireDown = (page) => pointerEvent(page, 'pointerdown', 0, 3);
  const fireUp = (page) => pointerEvent(page, 'pointerup', 0, 2);
  const look = (page, movementX, movementY) => page.evaluate(([movementX, movementY]) => {
    document.querySelector('canvas').dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true,
      button: -1, buttons: 2, movementX, movementY,
    }));
  }, [movementX, movementY]);
  const release = async () => {
    for (const page of pages) {
      // aimUp before fireUp converges any residual owned mask to 0 (reconcile only runs while
      // owned, so the second up can never re-arm a button from a clean state).
      await aimUp(page).catch(() => {});
      await fireUp(page).catch(() => {});
      for (const key of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyC', 'KeyR', 'Enter']) await page.keyboard.up(key).catch(() => {});
    }
  };
  const command = async (page, text, delay = 180) => {
    // A previous placement step may have foregrounded a different client. React's
    // focusable chat control and Playwright actionability both need this page active.
    await page.bringToFront();
    await page.waitForFunction(() => document.hasFocus() && !document.hidden, null, { timeout: 5000 });
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('KeyT');
    const chat=page.locator('input[placeholder^="T to chat"]');
    await page.waitForFunction(() => document.activeElement?.matches('input[placeholder^="T to chat"]'), null, { timeout: 5000 });
    await chat.fill(text,{timeout:10000}); await chat.press('Enter',{timeout:10000});
    result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(delay);
  };
  const focus = async (page) => {
    await page.bringToFront(); await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur());
  };
  const read = async (page) => { try { return await page.evaluate(() => ({ id: window.__opensaMp.mp.localPlayerId(), vitals: window.__opensaMp.vitals(),
    session: window.__opensaMp.session(), character: window.__opensaMp.character(), enter: window.__opensaMp.enterState(),
    seating: window.__opensaMp.localSeating(), twin: window.__opensaMp.twin(), combat: window.__opensaCombat.snapshot(),
    vehicles: window.__opensaVehicles.snapshot(),
    vehicleCombat: window.__opensaVehicleCombat.snapshot(), collision: window.__opensaVehicleCollisions.snapshot(),
    reloadKeys: window.__dbReloadKeys, motionKeys: window.__mdKeys, motionFrames: window.__mdFrames.slice(-600), shotCaptures: window.__mdShots, clock: {epoch:performance.timeOrigin+performance.now(),wallMs:Date.now()}, peer: window.__dbPeer, peerCursor: window.__dbPeerCursor, publications: window.__dbPublications, pool: [...window.__opensaMp.mp.vehiclesOf().values()],
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden },
    objects: window.__opensaObjects.snapshot().map((row) => ({ ...row,
      body: window.__opensaMarkers.serverObjects.entities.get(row.id)?.collision.body ?? null })),
  })); } catch(error) { throw new Error('read '+who(page)+': '+String(error)); } };
  const sample = async (tag) => {
    const row = { tag, at: new Date().toISOString(), driver: await read(driver), passenger: await read(passenger), victim: await read(victim) };
    result.samples.push(row); save(); return row;
  };
  const screenshot = async (tag) => {
    for (const page of pages) {
      const name = tag + '-' + who(page) + '.png';
      await page.screenshot({ path: path.join(output, name), style: '.sa-capture{visibility:hidden!important}' }); result.screenshots.push(name);
    }
    save();
  };
  const boot = async (page, nickname) => {
    page.on('pageerror', (error) => { result.errors.push({ who: who(page), message: error.message, stack: error.stack }); save(); });
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage; window.__dbPublications = []; window.__dbPeer = []; window.__dbPeerCursor = 0;
      window.__dbReloadKeys = []; window.__dbActionSequence = 0;
      for (const type of ['keydown','keyup']) document.addEventListener(type, (event) => {
        if (!['KeyR','Enter','KeyW','KeyA','KeyS','KeyD'].includes(event.code)) return;
        window.__dbReloadKeys.push({ type, code:event.code, sequence:window.__dbActionSequence++, trusted:event.isTrusted, at:Date.now(), hidden:document.hidden,
          focused:document.hasFocus(), available:window.__opensaMp?.inputAvailable() });
        if (window.__dbReloadKeys.length>32) window.__dbReloadKeys.shift();
      });
      const stamp=()=>{const perf=performance.now();return {epoch:performance.timeOrigin+perf,perf,timeOrigin:performance.timeOrigin,wallMs:Date.now(),clockOffset:window.__mdClockOffset ?? 0};};
      const input=()=>({available:window.__opensaMp?.inputAvailable(),focused:document.hasFocus(),hidden:document.hidden});
      window.__mdKeys=[];window.__mdFrames=[];window.__mdShots=[];window.__mdActions=[];window.__mdTracing=false;
      for(const type of ['pointerdown','pointerup']) document.addEventListener(type,(event)=>{
        window.__mdActions.push({...stamp(),type,button:event.button,buttons:event.buttons,pointerType:event.pointerType,trusted:event.isTrusted,input:input(),targetTag:event.target?.tagName});
        if(window.__mdActions.length>80)window.__mdActions.shift();
      },true);
      for(const type of ['keydown','keyup']) document.addEventListener(type,(event)=>{
        if(['KeyW','KeyA','KeyS','KeyD'].includes(event.code)) window.__mdKeys.push({...stamp(),type,code:event.code,trusted:event.isTrusted,input:input()});
      },true);
      const frame=()=>{
        if(window.__mdTracing&&window.__opensaVehicles&&window.__opensaMp) {
          window.__mdFrames.push({...stamp(),input:input(),active:window.__opensaVehicles.snapshot().active,enter:window.__opensaMp.enterState(),twin:window.__opensaMp.twin()});
          if(window.__mdFrames.length>2400)window.__mdFrames.shift();
        }
        requestAnimationFrame(frame);
      };requestAnimationFrame(frame);
      Worker.prototype.postMessage = function(message, ...rest) {
        if (['vehicleState', 'passengerState', 'unoccupiedState', 'aimSync', 'bulletSync'].includes(message?.type)) {
          const publication={...stamp(),at:Date.now(),type:message.type,state:structuredClone('state' in message ? message.state : message),input:input()};
          window.__dbPublications.push(publication);
          if(window.__dbPublications.length>8000)window.__dbPublications.shift();
          if(message.type==='bulletSync'&&window.__mdConfig&&window.__mdTracing) {
            const capture={...stamp(),publication,shot:structuredClone(message.shot),input:input(),driverId:window.__mdConfig.driverId};
            try {
              const {victimId,vehicleId}=window.__mdConfig;
              capture.fireInput=window.__mdActions.findLast((event)=>event.type==='pointerdown'&&event.button===0);
              capture.aimInput=window.__mdActions.findLast((event)=>event.type==='pointerdown'&&event.button===2);
              capture.combat=window.__opensaCombat.snapshot();
              capture.carrying=window.__opensaVehicleCollisions.snapshot().find((row)=>row.vehicleId===vehicleId);
              capture.physicalVehicle=window.__opensaVehicles.snapshot().active;
              capture.zones=capture.combat.targets.find((row)=>row.playerId===victimId)?.zones??[];
              const rawRoot=window.__opensaPlayerAttachments.playerRootOf(victimId);
              const raw=rawRoot?.getWorldPosition(rawRoot.position.clone());
              capture.peerRoot=raw?[raw.x,-raw.z,raw.y]:null;
              capture.targetMeshes=[];
              rawRoot?.traverse((mesh)=>{if(!mesh.isSkinnedMesh)return;let visible=true;for(let node=mesh;node;node=node.parent)visible&&=node.visible!==false;
                const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
                const materialVisible=materials.some((material)=>material&&material.visible!==false&&material.opacity!==0&&material.colorWrite!==false);
                capture.targetMeshes.push({uuid:mesh.uuid,effectiveVisible:visible&&materialVisible,vertices:mesh.geometry?.attributes.position?.count??0,bones:mesh.skeleton?.bones.length??0});
              });
              const shot=message.shot,origin=[shot.origin.x,shot.origin.y,shot.origin.z],hit=[shot.hitPos.x,shot.hitPos.y,shot.hitPos.z];
              const delta=hit.map((value,index)=>value-origin[index]),length=Math.hypot(...delta),direction=delta.map((v)=>v/length);
              capture.world=window.__opensaMp.raycast(origin,direction,45);
              capture.backward=window.__opensaMp.raycast(origin,direction.map((v)=>-v),8);
              const carPose=window.__opensaMp.mp.vehiclesOf().get(vehicleId)?.Position;
              capture.carryingQueries=carPose?[0,1,-1].map((dy)=>window.__opensaMp.raycast([carPose.x,carPose.y+dy,carPose.z+3],[0,0,-1],8)):[];
              capture.latestVehicle=window.__dbPeer.findLast((row)=>row.type==='vehicle'&&row.playerId===window.__mdConfig.driverId);
              capture.latestVictim=window.__dbPeer.findLast((row)=>row.type==='foot'&&row.playerId===victimId);
            } catch(error) {capture.error=String(error);}
            capture.finishedEpoch=performance.timeOrigin+performance.now();window.__mdShots.push(structuredClone(capture));
          }
        }
        // Exact original receiver/message/extra arguments, no packet, pose, rig, state or input mutation.
        return original.call(this,message,...rest);
      };
    });
    await page.goto(url.href); await click(page, 'Run Extended SA [local only]');
    const okay = page.getByRole('button', { name: 'OK', exact: true }); if (await okay.isVisible().catch(() => false)) await okay.click();
    await wait(page, () => !!window.__opensaMp?.raycast && !!window.__opensaCombat?.snapshot, null, 180000);
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(nickname); await click(page, 'Connect'); await click(page, 'SPAWN');
    await wait(page, () => window.__opensaMp.session().session === 'spawned');
    await page.evaluate(() => window.__opensaMp.mp.onRemoteUpdate((event) => {
      if (['foot', 'vehicle', 'passenger', 'unoccupied', 'aim', 'incomingBullet', 'incomingVehicleBullet', 'remoteBullet'].includes(event.type)) {
        window.__dbPeer.push({ epoch:performance.timeOrigin+performance.now(),at:Date.now(),...event,seq:++window.__dbPeerCursor }); if (window.__dbPeer.length > 12000) window.__dbPeer.shift();
      }
    }));
  };
  const native = async (tag) => {
    await command(passenger, '/pmcheck db-end-' + tag);
    const all = nativeRows(oracle()).filter((row) => row.playerId === result.passengerId);
    const start = all.map((row) => row.tag).lastIndexOf('db-start-' + tag);
    const end = all.map((row) => row.tag).lastIndexOf('db-end-' + tag);
    assert.ok(start >= 0 && end > start, 'Native trace boundaries required');
    const rows = all.slice(start + 1, end + 1);
    assertPassengerAuthority(rows, { playerId: result.passengerId, vehicleId: result.vehicleId });
    result.native.push({ tag, rows }); save(); return rows;
  };
  const geometry = async (tag, { deferSave = false } = {}) => {
    const hostStartedAt=Date.now();
    const view = await passenger.evaluate((victimId) => {
      // Stamp the read with the page's own performance clock so in-coast exposure witnesses can be
      // ordered against the focus/fire/capture epochs by the predicates (2026-10-22 revision).
      const perf = performance.now();
      const clock = { epoch: performance.timeOrigin + perf, perf, timeOrigin: performance.timeOrigin, wallMs: Date.now(), clockOffset: window.__mdClockOffset ?? 0 };
      const combat = window.__opensaCombat.snapshot();
      const p = combat.passengerCombat;
      if (!p || !p.context || !p.muzzlePose) return { diagnostic: p ?? null, missing: true };
      const car = window.__opensaVehicleCollisions.snapshot().find((entry) => entry.vehicleId === p.context.vehicleId);
      const zones = combat.targets.find((entry) => entry.playerId === victimId)?.zones ?? [];
      const origin = p.muzzlePose.origin, direction = p.muzzlePose.direction;
      const world = window.__opensaMp.raycast(origin, direction, 45);
      const backward = window.__opensaMp.raycast(origin, direction.map((value) => -value), 8);
      const objects = window.__opensaObjects.snapshot();
      // Existing diagnostic object; inspect identity only, never change registry/collider.
      const wallRow = objects.find((entry) => entry.modelId === 3055);
      const wallEntity = wallRow && window.__opensaMarkers.serverObjects.entities.get(wallRow.id);
      const wall = wallRow && wallEntity?.modelId === wallRow.modelId
        ? { ...wallRow, body: wallEntity.collision.body } : null;
      const peer = window.__opensaPlayerAttachments.playerRootOf(victimId);
      const rawPeer = peer?.getWorldPosition(peer.position.clone());
      const peerRoot = rawPeer ? [rawPeer.x, -rawPeer.z, rawPeer.y] : null;
      const carPose = window.__opensaMp.mp.vehiclesOf().get(p.context.vehicleId)?.Position;
      const carryingQueries = carPose ? [0, 1, -1].map((dy) => window.__opensaMp.raycast(
        [carPose.x, carPose.y + dy, carPose.z + 3], [0, 0, -1], 8)) : [];
      return { ...clock, diagnostic: p, origin, direction, zones, peerRoot, world, carryingBody: car?.body, carrying: car,
        physicalVehicle: window.__opensaVehicles.snapshot().active, backward, carryingQueries, wall };
    }, result.victimId);
    const witness = { tag, stage: 'raw-read', hostStartedAt, hostReadAt:Date.now(), ...view }; result.geometry.push(witness); if(!deferSave)save();
    assert.equal(view.missing, undefined, 'Integrated read-only passengerCombat/muzzlePose diagnostic required');
    view.carryingSelection = carryingSource(view.carrying, view.physicalVehicle, view.diagnostic.context.vehicleId);
    view.carryingBody = view.carryingSelection.body;
    assert.ok([view.backward, ...view.carryingQueries].some((hit) => hit?.body === view.carryingBody),
      'Independent actual world ray must still hit the carrying chassis, not merely a cached enabled flag');
    const decision = fixedSideGeometry(view); Object.assign(witness, view, { stage: 'validated', decision, hostValidatedAt:Date.now(), deferredSave:deferSave }); if(!deferSave)save(); return { ...view, decision };
  };
  const nativeCar = async (tag) => {
    await command(driver, '/vccheck ' + tag);
    const matches = [...oracle().matchAll(/\[vccheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) health=([-\d.]+)/g)];
    const row = matches.filter((entry) => +entry[1] === result.driverId && entry[2] === tag).pop();
    assert.ok(row, 'Independent native carrying-car getter required');
    assert.equal(+row[4], result.vehicleId); assert.ok(Number.isFinite(+row[5]));
    return { vehicleId: +row[4], health: +row[5] };
  };
  const nativeVictim = async (tag, expected) => {
    await command(victim, '/vocheck ' + tag);
    const matches = [...oracle().matchAll(/\[vocheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) vehicleHealth=([-\d.]+) health=([-\d.]+) armour=([-\d.]+)/g)];
    const row = matches.filter((entry) => +entry[1] === result.victimId && entry[2] === tag).pop();
    assert.ok(row, 'Independent native external victim getter required'); assert.equal(+row[3], 1);assert.equal(+row[4],0);assert.equal(+row[5],-1);
    near(+row[7], Math.trunc(expected.health), 'Native victim primary health byte');
    near(+row[8], Math.trunc(expected.armour), 'Native victim primary armour byte');
    return {playerId:+row[1],state:+row[3],vehicleId:+row[4],seat:+row[5],vehicleHealth:+row[6],health:+row[7],armour:+row[8]};
  };
  const nativeRider=async(page,tag,state,seat)=>{
    await command(page,'/vocheck '+tag);
    const id=page===driver?result.driverId:result.passengerId;
    const rows=[...oracle().matchAll(/\[vocheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) vehicleHealth=([-\d.]+) health=([-\d.]+) armour=([-\d.]+)/g)];
    const row=rows.filter((m)=>+m[1]===id&&m[2]===tag).pop();assert.ok(row);
    assert.equal(+row[3],state);assert.equal(+row[4],result.vehicleId);assert.equal(+row[5],seat);
    return {playerId:id,state:+row[3],vehicleId:+row[4],seat:+row[5],vehicleHealth:+row[6],health:+row[7],armour:+row[8]};
  };
  const movementState = () => victim.evaluate(() => {
    const raw = window.__opensaMarkers.camera.getWorldDirection(window.__opensaMarkers.camera.position.clone());
    return { utc: Date.now(), character: window.__opensaMp.character(), enter: window.__opensaMp.enterState(),
      twin: window.__opensaMp.twin(), vitals: window.__opensaMp.vitals(), crouch: window.__opensaMp.crouching(),
      cameraDirection: [raw.x, -raw.z, raw.y], cameraScript: window.__opensaCamera.snapshot().script,
      input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden } };
  });
  const releaseVictimMovement = async () => {
    for (const key of ['KeyW','KeyA','KeyS','KeyD']) await victim.keyboard.up(key);
  };
  const aimForGeometry = async () => {
    await focus(passenger);
    // Explicit up/down pair per the lifecycle protocol so the aiming wait below has a real
    // false precondition instead of passing on residual aim state left by a previous hold.
    await transitionAim({
      release: () => aimUp(passenger),
      // Wait for an actual processed false, never assume an 80 ms sleep implies one.
      // Timeout is a hard failure, not permission to press from a stale true state.
      waitReleased: () => passenger.waitForFunction(() => window.__opensaCombat.snapshot().weapon.aiming === false, null, { timeout: 2500 }),
      press: () => aimDown(passenger),
      waitReady: () => wait(passenger, () => {
        const combat = window.__opensaCombat.snapshot(), state = combat.passengerCombat;
        return combat.weapon.aiming && state?.context.kind === 'passenger'
          && Math.abs((state.visual?.time ?? Infinity) - .26669999957084656) < 1e-5;
      }),
    });
  };
  const movementSafety = async (before, proposal, step) => {
    const queryOf = (body) => capsuleQuery(body, before.character.halfExtents);
    const queries = { current: queryOf(before.character.bodyPosition), candidate: queryOf(proposal.body), preview: queryOf(step.preview) };
    const data = await victim.evaluate(({ queries, vehicleId, halfZ }) => {
      const character = window.__opensaMp.character();
      const checks = Object.fromEntries(Object.entries(queries).map(([name, query]) => {
        // Sphere swept up the actual cylinder segment equals this stationary upright capsule's volume.
        const bodyZ = query.origin[2] + query.distance/2;
        const floorQuery = { origin: [query.origin[0],query.origin[1],bodyZ+halfZ+.25], direction:[0,0,-1], reach:2*halfZ+.5 };
        return [name, { query, sweep: window.__opensaCamera.sweep(query.origin,query.direction,query.distance,query.radius),
          explicitExcludedBody: 'actual local victim body from the diagnostic closure', floorQuery,
          floor: window.__opensaMp.raycast(floorQuery.origin,floorQuery.direction,floorQuery.reach) }];
      }));
      // These are the ONLY source-backed production writers of cameraCollisionDisabled in this frozen source.
      const cameraCollisionAudit = [...window.__opensaMarkers.serverObjects.entities].map(([id,entity]) => ({
        id, body: entity.collision.body, cameraCollision: entity.collision.cameraCollision,
      }));
      return { utc:Date.now(), character, enter:window.__opensaMp.enterState(), twin:window.__opensaMp.twin(),
        vitals:window.__opensaMp.vitals(), cameraScript:window.__opensaCamera.snapshot().script,
        car:window.__opensaVehicleCollisions.snapshot().find((row)=>row.vehicleId===vehicleId), cameraCollisionAudit, checks };
    }, { queries, vehicleId:result.vehicleId, halfZ:before.character.halfExtents[2] });
    result.positioning.push({ phase:'clearance', proposal, step, data }); save();
    assertSafety(data);
    assert.ok(distanceXY(data.character.bodyPosition,before.character.bodyPosition)<.05,'Victim must remain settled during query');
    return data;
  };
  const prepareTarget = async (side = 1) => {
    // Revision 3: the initial fixture victim side is per placement candidate (side 1 = east of the
    // spawn heading-0 car, side 0 = west), so the strict-exposure search starts on the candidate's
    // barrel side and stays inside the ordinary walk budget.
    assert.ok(side === 0 || side === 1, 'Placement candidate must name a fixture victim side');
    await release();
    const identityOf = (view) => JSON.stringify(['vehicleId','generation','seat','weaponName'].map((name)=>view.diagnostic.context[name]));
    let initialIdentity = null;
    // Revision 18 (attempt 22/24/26 postmortem): a car relocated by /vproad keeps settling for about 2 s
    // (recorded 0.59 m transient, then rock-stable), so the stationary baseline is taken only from two
    // consecutive co-located slow reads. The 0.20 m drift and 0.15 m/s assertions below are unchanged.
    let driverStart = null;
    {
      let previous = (await read(driver)).vehicles.active; const settleLog = [];
      for (let probe = 0; probe < 20 && !(driverStart); probe++) {
        await driver.waitForTimeout(400);
        const next = (await read(driver)).vehicles.active;
        settleLog.push({ at: Date.now(), position: next?.position, velocity: next?.velocity });
        if (carSettled(previous, next)) driverStart = next; else previous = next;
      }
      result.positioning.push({ phase: 'car-settle', settled: Boolean(driverStart), log: settleLog }); save();
      assert.ok(driverStart, 'Carrying car must settle (two consecutive co-located slow reads) before the stationary baseline');
    }
    assert.ok(driverStart && Math.hypot(...driverStart.velocity)<.15,'Stationary driver car required before target movement');
    let refinements = 0, hostStalls = 0;
    // Planar travel axis of the carrying car (same quaternion math as the coast plan below); null if degenerate.
    const axisOf = (active) => {
      if (!active || !Array.isArray(active.quaternion) || active.quaternion.length !== 4 || !active.quaternion.every(Number.isFinite)) return null;
      const [qx,qy,qz,qw] = active.quaternion, forward = [2*(qx*qy-qz*qw), 1-2*(qx*qx+qz*qz)], planar = Math.hypot(...forward);
      return planar > .9 ? [forward[0]/planar, forward[1]/planar, 0] : null;
    };
    for (const stance of ['standing','crouched']) {
      // Existing source-backed fixture only. Subsequent candidate positions use actual WASD, never native/JS target teleports.
      await release(); await command(victim, '/ocside ' + side);
      await wait(victim,()=>window.__opensaMp.character().grounded && !window.__opensaMp.enterState().busy);
      await focus(victim);
      const desiredCrouch=stance==='crouched';
      // Sub-millisecond key taps are invisible to per-frame input polling (2026-10-22
      // lifecycle finding 3); hold KeyC ~150 ms so the stance toggle is actually sampled.
      if ((await movementState()).crouch.active!==desiredCrouch) {
        await victim.keyboard.down('KeyC');
        try { await victim.waitForTimeout(150); } finally { await victim.keyboard.up('KeyC'); }
      }
      try { await wait(victim,(value)=>window.__opensaMp.crouching().active===value,desiredCrouch,2500); }
      catch (error) { result.positioning.push({phase:'stance-unavailable',stance,error:error.message});save();continue; }
      await victim.waitForTimeout(350);
      const start = await movementState(); let travel=0, measuredSpeed=0, stalled=0;
      for (let index=0;index<LIMITS.maxSteps;index++) {
        await releaseVictimMovement();
        await aimForGeometry();
        const view=await geometry(`target-${stance}-${index}`);
        assert.ok(Math.abs(view.diagnostic.visual?.time-.26669999957084656)<1e-5,
          'Integrated supplied-image ready pose required; do not position actors for the old forward entry pose');
        const identity=identityOf(view);initialIdentity??=identity;
        assert.equal(identity,initialIdentity,'Passenger car/seat/generation/weapon lifetime must stay fixed');
        const currentDriver=(await read(driver)).vehicles.active;
        assert.ok(currentDriver && Math.hypot(...currentDriver.velocity)<.15 &&
          distance(currentDriver.position,driverStart.position)<.20,'Stationary car must not drift during victim positioning');
        // Revision 18: acceptance of the strictly exposed pose is unchanged (acceptExposure below is the
        // former inline block). Only when the measured contiguous exposure interval is narrower than the
        // preferred margin does the ordinary WASD search keep walking toward its own zone proposal first;
        // if no proposal step remains the exposed pose is accepted exactly as before.
        const acceptExposure = async () => {
          await focus(victim); const endpoint=await movementState();
          await movementSafety(endpoint,{body:endpoint.character.bodyPosition},{preview:endpoint.character.bodyPosition,keys:[]});
          await aimForGeometry(); const final=await geometry(`target-${stance}-${index}-final`);
          if(!final.decision.exposed)return null;
          assert.equal(identityOf(final),initialIdentity);
          result.positioning.push({phase:'strict-exposure',stance,index,travel,refinements,endpoint,view:final});save();return final;
        };
        let refining=false;
        if(view.decision.exposed) {
          const interval=coastWindowInterval({origin:view.origin,direction:view.direction,zones:view.zones,axis:axisOf(currentDriver)});
          refining=needsExposureRefinement({width:interval?.width ?? Number.NaN,refinements});
          result.positioning.push({phase:'exposure-width',stance,index,interval,refining,refinements});save();
          if(!refining){const accepted=await acceptExposure();if(accepted)return accepted;continue;}
          refinements++;
        }
        await focus(victim); await victim.waitForTimeout(120);
        const before=await movementState();
        assert.equal(before.crouch.active,desiredCrouch,'Actual stance must remain selected');
        assert.deepEqual(before.input,{available:true,focused:true,hidden:false});
        const plan=candidates({...view,character:before.character});
        result.positioning.push({phase:'proposal',stance,index,before,plan});save();
        if(plan.rejected.includes('unsettled-rendered-peer-root')) { await victim.waitForTimeout(250);continue; }
        let selected=null;
        for(const proposal of plan.proposals) {
          const step=movement(before.character.bodyPosition,proposal.body,before.cameraDirection,measuredSpeed);
          if(!step)continue; // A computed center is never an acceptance substitute for live strict geometry.
          try {await movementSafety(before,proposal,step);selected={proposal,step};break;}
          catch(error){result.positioning.push({phase:'unsafe-proposal',stance,index,proposal,step,error:error.message});save();}
        }
        if(!selected&&refining){const accepted=await acceptExposure();if(accepted)return accepted;continue;}
        if(!selected)break;
        const {proposal,step}=selected;
        const pressedAt=Date.now();
        try {for(const key of step.keys)await victim.keyboard.down(key);await victim.waitForTimeout(step.pulseMs);}
        finally {await releaseVictimMovement();}
        const releasedAt=Date.now(), moving=await movementState();
        await wait(victim,()=>{
          const c=window.__opensaMp.character();return c.grounded && Math.hypot(c.bodyVelocity[0],c.bodyVelocity[1])<.05;
        },null,2500);
        await victim.waitForTimeout(180);
        const after=await movementState();
        const moved=distanceXY(before.character.bodyPosition,after.character.bodyPosition);
        const progress=distanceXY(before.character.bodyPosition,proposal.body)-distanceXY(after.character.bodyPosition,proposal.body);
        travel+=moved;measuredSpeed=moved/Math.max(.001,(releasedAt-pressedAt)/1000);
        result.positioning.push({phase:'ordinary-wasd',stance,index,before,proposal,step,pressedAt,releasedAt,heldMs:releasedAt-pressedAt,moving,after,moved,progress,travel});save();
        assert.ok(after.character.grounded && after.twin===null && !after.enter.busy && after.vitals.health>0,
          'Ordinary physical movement must preserve live grounded foot state');
        assert.ok(Math.abs(after.character.bodyPosition[2]-start.character.bodyPosition[2])<.15,'No elevation/ground-clamp positioning');
        assert.ok(travel<=LIMITS.maxTravel && distanceXY(after.character.bodyPosition,start.character.bodyPosition)<=LIMITS.maxWalk,
          'Bounded ordinary positioning budget');
        // Original obstacle/nonconvergence refusal, now host-stall aware (see assertWalkStep): a key held
        // far beyond its planned pulse is recorded and re-planned (bounded), never counted as an obstacle.
        const judged=assertWalkStep({moved,progress,stalled:progress<.005?stalled+1:0,heldMs:releasedAt-pressedAt,pulseMs:step.pulseMs,stallsSoFar:hostStalls});
        if(judged.hostStall){hostStalls++;measuredSpeed=0;result.positioning.push({phase:'host-key-hold-stall',stance,index,heldMs:releasedAt-pressedAt,pulseMs:step.pulseMs,moved,progress,hostStalls});save();}
        stalled=!judged.hostStall&&progress<.005?stalled+1:0;
      }
    }
    await releaseVictimMovement(); await screenshot('unsupported-native-barrel-geometry');
    throw new Error('No safe ordinary standing/crouched WASD position exposed actual retained HAnim before car/world COL within the bounded search. No actor/root/Z/ray/damage mutation permitted.');
  };
  const walkVictimWindow = async (axis, walk) => {
    // 2026-10-22 revision: bounded ordinary WASD translation of the already settled strict-exposure
    // victim along the carrying car's actual forward axis, so the proven exposure interval opens
    // mid-coast. Uses only the same accepted planner movement/safety machinery as prepareTarget:
    // no teleports, no native/JS position writes, no ray or actor mutation.
    await release(); await releaseVictimMovement(); await focus(victim);
    const start = await movementState();
    assert.deepEqual(start.input,{available:true,focused:true,hidden:false});
    assert.ok(start.twin===null && !start.enter.busy && start.vitals.health>0,'Ordinary on-foot victim required for coast window placement');
    const stance=start.crouch.active;
    const goal=[start.character.bodyPosition[0]+walk*axis[0],start.character.bodyPosition[1]+walk*axis[1],start.character.bodyPosition[2]];
    let measured=0,hostStalls=0;
    for(let index=0;index<12;index++) {
      await victim.waitForTimeout(120);
      const before=await movementState();
      assert.equal(before.crouch.active,stance,'Actual stance must remain selected during window placement');
      assert.deepEqual(before.input,{available:true,focused:true,hidden:false});
      const step=movement(before.character.bodyPosition,goal,before.cameraDirection,measured);
      if(!step)break; // Converged within the planner's ordinary xy tolerance.
      await movementSafety(before,{body:goal},step);
      const pressedAt=Date.now();
      try {for(const key of step.keys)await victim.keyboard.down(key);await victim.waitForTimeout(step.pulseMs);}
      finally {await releaseVictimMovement();}
      const releasedAt=Date.now();
      await wait(victim,()=>{
        const c=window.__opensaMp.character();return c.grounded && Math.hypot(c.bodyVelocity[0],c.bodyVelocity[1])<.05;
      },null,2500);
      await victim.waitForTimeout(180);
      const after=await movementState();
      const moved=distanceXY(before.character.bodyPosition,after.character.bodyPosition);
      const progress=distanceXY(before.character.bodyPosition,goal)-distanceXY(after.character.bodyPosition,goal);
      measured=moved/Math.max(.001,(releasedAt-pressedAt)/1000);
      result.positioning.push({phase:'coast-window-walk',index,before,goal,step,moved,progress,after,heldMs:releasedAt-pressedAt});save();
      assert.ok(after.character.grounded && after.twin===null && !after.enter.busy && after.vitals.health>0,
        'Window placement must preserve live grounded foot state');
      assert.ok(Math.abs(after.character.bodyPosition[2]-start.character.bodyPosition[2])<.15,'No elevation/ground-clamp positioning');
      assert.ok(distanceXY(after.character.bodyPosition,start.character.bodyPosition)<=MOTION.maxWindowWalk+.15,
        'Bounded window-placement walk only');
      const judged=assertWalkStep({moved,progress,stalled:0,heldMs:releasedAt-pressedAt,pulseMs:step.pulseMs,stallsSoFar:hostStalls});
      if(judged.hostStall){hostStalls++;measured=0;result.positioning.push({phase:'host-key-hold-stall-window',index,heldMs:releasedAt-pressedAt,pulseMs:step.pulseMs,moved,progress,hostStalls});save();}
    }
    await releaseVictimMovement();
    const settled=await movementState();
    assert.ok(distanceXY(settled.character.bodyPosition,goal)<=LIMITS.xyTolerance,
      'Coast window placement must converge within the ordinary planner tolerance');
    result.positioning.push({phase:'coast-window-placed',goal,settled});save();
  };
  const probeWindowCorridor = async (axis, walk) => {
    // 2026-10-22 revision 3: BEFORE walking (and before any W pulse), capsule-sweep every station of
    // the window-walk corridor with the planner's own movementSafety machinery, so a collider-blocked
    // corridor (attempt-4: the walk goal landed inside the static world collider band) rejects this
    // placement candidate instead of failing the phase after all of its setup. A refused station
    // throws and is caught by the placement search; the walk itself keeps its per-step safety net.
    await release(); await releaseVictimMovement(); await focus(victim);
    const before = await movementState();
    assert.deepEqual(before.input,{available:true,focused:true,hidden:false});
    assert.ok(before.twin===null && !before.enter.busy && before.vitals.health>0,'Ordinary on-foot victim required for the corridor probe');
    const direction = walk >= 0 ? 1 : -1;
    const stations = windowCorridorStations(Math.abs(walk));
    const cleared = [];
    for (const station of stations) {
      const reach = Math.min(station + LIMITS.previewDistance, Math.abs(walk) + .15);
      const proposal = { body: [before.character.bodyPosition[0]+station*direction*axis[0],
        before.character.bodyPosition[1]+station*direction*axis[1], before.character.bodyPosition[2]] };
      const preview = [before.character.bodyPosition[0]+reach*direction*axis[0],
        before.character.bodyPosition[1]+reach*direction*axis[1], before.character.bodyPosition[2]];
      await movementSafety(before, proposal, { preview, keys: [] });
      cleared.push(station);
    }
    result.positioning.push({phase:'coast-window-corridor',axis,walk,stations,cleared:cleared.length});save();
    return { stations: stations.length, cleared: cleared.length };
  };
  const armOneRound = async () => {
    await release(); await command(passenger, '/resetw'); await command(passenger, '/erwep 29 1');
    // Spawn weapons are granted but left unequipped by the current build (2026-10-22 lifecycle
    // finding 1), so eligibility needs an explicit equip: real KeyQ cycle (~150 ms hold) first,
    // then the proven RPC67 SetPlayerArmedWeapon fixture command as fallback.
    await focus(passenger);
    await passenger.keyboard.down('KeyQ');
    try { await passenger.waitForTimeout(150); } finally { await passenger.keyboard.up('KeyQ'); }
    await passenger.waitForTimeout(550);
    if (!(await passenger.evaluate(() => window.__opensaCombat.snapshot().weapon?.name === 'MP5'))) {
      await command(passenger, '/armed 29');
      await passenger.waitForTimeout(500);
    }
    await wait(passenger, () => window.__opensaCombat.snapshot().weapon.name === 'MP5');
  };
  const armTracing=async(enabled)=>Promise.all(pages.map((page)=>page.evaluate((value)=>{window.__mdTracing=value;},enabled)));
  const currentDriver=()=>driver.evaluate(()=>{const perf=performance.now();return {epoch:performance.timeOrigin+perf,perf,timeOrigin:performance.timeOrigin,
    input:{available:window.__opensaMp.inputAvailable(),focused:document.hasFocus(),hidden:document.hidden},active:window.__opensaVehicles.snapshot().active};});
  const movingFire=async(label,expectation,attempt=0)=>{
    // Each bounded attempt starts a fresh native fixture lifetime and one searched placement
    // candidate (revision 3). No relocation occurs between W and shot.
    const candidate=PLACEMENT_CANDIDATES[attempt];
    assert.ok(candidate,'Searched placement candidate required for each bounded attempt');
    result.positioning.push({phase:'placement-candidate',attempt,candidate});save();
    await release();await armTracing(false);
    await command(driver,'/vcsetupopen');
    // Orientation recipes run on the unoccupied car, strictly before seating: initial fixture
    // placement steps only (existing reviewed commands; derby.pwn/.amx bytes untouched).
    for(const fixtureCommand of candidate.commands)await command(driver,fixtureCommand);
    await command(driver,'/vcdriver '+result.driverId);await command(passenger,'/vopass '+result.driverId);
    await wait(passenger,()=>window.__opensaMp.enterState().seatedRole==='passenger');
    result.vehicleId=await passenger.evaluate(()=>window.__opensaMp.localSeating().vehicleId);
    // Arm BEFORE the eligibility wait: passengerDriveByEligible requires an equipped MP5/
    // MICRO_UZI/TEC9, and the current build leaves spawn weapons granted but unequipped
    // (2026-10-22 lifecycle finding 1) — the old order hung at this wait on every attempt.
    await armOneRound();
    await wait(passenger,()=>window.__opensaCombat.snapshot().passengerCombat?.eligible===true,null,45000);
    await command(victim,expectation==='ped'?'/vitals 100 3':'/vitals 100 20');
    await command(passenger,'/vcblock '+(expectation==='veto'?1:0));
    const nativeCarBefore=await nativeCar('md-'+label+'-'+attempt+'-before');assert.ok(nativeCarBefore.health>0);
    const riderBefore={driver:await nativeRider(driver,'md-'+label+'-'+attempt+'-driver-before',2,0),passenger:await nativeRider(passenger,'md-'+label+'-'+attempt+'-passenger-before',3,1)};
    // 2026-10-22 root revision (attempt-2 postmortem): the authored barrel is rigid with the
    // carrying car, so stationary strict exposure geometrically dies across the 0.7-1.25 m coast
    // whenever the barrel is not aligned with travel (attempt-2: perpendicular, +0.695 m). The
    // shot must therefore happen DURING the coast at a live-exposure frame. Read the car's actual
    // forward axis (read-only physics quaternion; engine model forward is +Y in
    // vehicle-physics.system.ts) and walk the settled victim along it so the proven exposure
    // sweep interval first opens at MOTION.windowOpenTravel metres of coast travel; the poll
    // below then fires on the first actually exposed in-motion frame.
    // 2026-10-22 revision 3 (attempt-4 postmortem): the placement itself is SEARCHED — this
    // candidate's strict exposure, coast-window plan and capsule-swept corridor must all verify
    // (assertWindowPlacement) before the walk. A candidate that cannot place strictly-exposed
    // geometry, plan a bounded window inside the poll-timing band, or sweep its whole walk
    // corridor collider-clear is rejected and the next bounded attempt tries the next candidate;
    // exhausting every candidate is a hard bounded failure, never a spread-miss retry (no shot
    // is fired on a rejected candidate, so the ordinary-spread allowance is never consumed).
    const identityOf=(view)=>JSON.stringify(['vehicleId','generation','seat','weaponName'].map((name)=>view.diagnostic.context[name]));
    let exposed=null,carPoseAtPlacement=null,axis=null,windowPlan=null;
    try {
      // Oracle acknowledgments prove the orientation fixture steps actually applied to THIS car
      // lifetime; the quaternion read below records the resulting pose the plan is derived from.
      // 2026-10-22 revision 4 (attempt-5 postmortem): the ack numbers are compared NUMERICALLY —
      // derby.pwn renders float32 GetVehiclePos/ZAngle round-trips with %.5f (12.9 → "12.89999"),
      // which must not fail an exact-string expectation — and the checks live INSIDE the placement
      // try/catch, so an ack mismatch is a recorded placement-candidate-rejected diagnostic (with
      // the parsed-vs-expected values in its message) and the bounded search advances to the next
      // candidate; the exhaustion throw remains the only whole-run placement abort.
      if(candidate.commands.length){
        const acknowledgment=oracle();
        for(const fixtureCommand of candidate.commands){
          if(fixtureCommand==='/vpheading')
            assertNumericAck(acknowledgment,['[vpcheck] player=',result.driverId,' tag=clear-road-heading180 vehicle=',result.vehicleId,' '],
              {label:'Native clear-road orientation acknowledgment required for the searched placement'});
          else if(fixtureCommand==='/vproad')
            assertNumericAck(acknowledgment,['[vproad] player=',result.driverId,' vehicle=',result.vehicleId,' pos=',2443,',',-1660,',',12.9,' angle=',90],
              {label:'Native road relocation/orientation acknowledgment required for the searched placement'});
          else assert.ok(false,'Unknown placement fixture command: '+fixtureCommand);
        }
      }
      exposed=await prepareTarget(candidate.ocside);
      carPoseAtPlacement=(await read(driver)).vehicles.active;
      assert.ok(carPoseAtPlacement && carPoseAtPlacement.vehicleId===result.vehicleId
        && Array.isArray(carPoseAtPlacement.quaternion) && carPoseAtPlacement.quaternion.length===4
        && carPoseAtPlacement.quaternion.every(Number.isFinite),
        'Driver carrying-car pose required for the in-coast travel axis');
      assert.ok(Array.isArray(carPoseAtPlacement.position) && Math.hypot(...carPoseAtPlacement.velocity)<.15,
        'Carrying car must be at rest while the coast window is planned');
      const [qx,qy,qz,qw]=carPoseAtPlacement.quaternion;
      const forward=[2*(qx*qy-qz*qw),1-2*(qx*qx+qz*qz),2*(qy*qz+qx*qw)];
      const planarForward=Math.hypot(forward[0],forward[1]);
      assert.ok(planarForward>.9,'Level planar carrying-car forward required for the sweep axis');
      axis=[forward[0]/planarForward,forward[1]/planarForward,0];
      windowPlan=coastExposurePlan({origin:exposed.origin,direction:exposed.direction,zones:exposed.zones,axis});
      result.positioning.push({phase:'coast-window-plan',axis,forward,windowPlan});save();
      const corridor=await probeWindowCorridor(axis,windowPlan.walk);
      assertWindowPlacement({openTravel:windowPlan.openTravel,walk:windowPlan.walk,width:windowPlan.width,
        stationsTotal:corridor.stations,stationsCleared:corridor.cleared});
    } catch(error) {
      result.positioning.push({phase:'placement-candidate-rejected',attempt,candidate,error:error.message});save();
      assert.ok(attempt+1<PLACEMENT_CANDIDATES.length,
        'Placement search exhausted: no orientation candidate placed a strictly exposed victim with a collider-clear coast-window corridor inside the poll-timing band (candidates tried: '
          +(attempt+1)+'/'+PLACEMENT_CANDIDATES.length+'; last failure: '+error.message+')');
      return movingFire(label,expectation,attempt+1);
    }
    result.positioning.push({phase:'placement-candidate-accepted',attempt,candidate});save();
    await walkVictimWindow(axis,windowPlan.walk);
    // Same aim-act-then-read discipline as every other geometry call in prepareTarget.
    await aimForGeometry();
    const placed=await geometry(label+'-'+attempt+'-window-placed');
    assert.equal(identityOf(placed),identityOf(exposed),'Passenger car/seat/generation/weapon lifetime must stay fixed across window placement');
    assert.equal(placed.decision.exposed,false,'Window placement must leave rest exposure behind; the window opens ahead during the coast');
    assert.equal(placed.decision.reason,'no-ped','Placed rest geometry must be a clean zone miss, never an occlusion or invalid pose');
    const stationaryAfterWalk=(await read(driver)).vehicles.active;
    assert.ok(stationaryAfterWalk && Math.hypot(...stationaryAfterWalk.velocity)<.15
      && distance(stationaryAfterWalk.position,carPoseAtPlacement.position)<.20,
      'Carrying car must remain stationary while the coast window is placed');
    const config={driverId:result.driverId,victimId:result.victimId,vehicleId:result.vehicleId};
    await Promise.all(pages.map((page)=>page.evaluate((value)=>{window.__mdConfig=value;},config)));
    const tag=label+'-'+attempt;
    // The fixture trace ends after 250 updates. Complete the large passive
    // baseline read and oracle retrieval first, then open the bounded trace.
    const before=await sample(tag+'-before');const beforeLogs=oracle();
    // Check all three independently before this phase; the same reference is
    // carried by each later stamp and the 5 ms clock guard remains in force.
    const clockSamples=await Promise.all(pages.map((page)=>page.evaluate(()=>Array.from({length:5},()=>{
      const perf=performance.now();return {epoch:performance.timeOrigin+perf,perf,timeOrigin:performance.timeOrigin,wallMs:Date.now()};
    }))));
    const calibration={tag,at:Date.now(),samples:clockSamples};result.clockCalibrations ??= [];result.clockCalibrations.push(calibration);
    save();calibration.reference=calibrateClocks(clockSamples);
    await Promise.all(pages.map((page)=>page.evaluate((offset)=>{window.__mdClockOffset=offset;},calibration.reference)));
    await command(driver,'/pmtrace');await command(passenger,'/pmtrace');await command(victim,'/pmtrace');
    await command(driver,'/pmcheck md-start-'+tag);await command(passenger,'/pmcheck db-start-'+tag);
    await armTracing(true);await focus(driver);await driver.waitForTimeout(50);
    const beforeKeys=await driver.evaluate(()=>window.__mdKeys.length);
    const start=await currentDriver();
    assert.ok(start.active&&Math.hypot(...start.active.velocity)<.15,'Settled actual driver before bounded W');
    // Diagnostic only: preserve the measured W pulse even if a safety assertion fails.
    // Existing rAF samples are read-only and the original speed/travel bounds remain unchanged.
    const wTrace={tag,start,polls:[],frames:[],keys:[]};
    result.wTraces ??= [];result.wTraces.push(wTrace);
    await driver.keyboard.down('KeyW');
    wTrace.host={downReturnedAt:Date.now(),polls:[]};
    try {
      const downEpoch=await driver.evaluate(()=>window.__mdKeys.findLast((row)=>row.code==='KeyW'&&row.type==='keydown')?.epoch);
      assert.ok(Number.isFinite(downEpoch) && downEpoch>=start.epoch,'Actual W keydown clock required');
      wTrace.downEpoch=downEpoch;
      wTrace.host.downEpochReadAt=Date.now();
      await driver.waitForTimeout(MOTION.minWMs);
      wTrace.host.minWaitDoneAt=Date.now();
      const deadline=downEpoch+MOTION.maxWMs;
      while(true) {
        const pollStart=Date.now();
        const state=await currentDriver();
        wTrace.host.polls.push({startedAt:pollStart,returnedAt:Date.now(),pageEpoch:state.epoch});
        wTrace.polls.push(state);
        assert.ok(state.active&&distance(state.active.position,start.active.position)<=MOTION.maxTravel);
        assert.ok(Math.hypot(state.active.velocity[0],state.active.velocity[1])<=MOTION.maxSpeed);
        if(Math.hypot(state.active.velocity[0],state.active.velocity[1])>=.7)break;
        assert.ok(state.epoch<deadline,'Real W failed to produce bounded physical movement');
        await driver.waitForTimeout(20);
      }
    } finally {
      await driver.keyboard.up('KeyW');
      wTrace.host.upReturnedAt=Date.now();
      try {
        const capture=await driver.evaluate((since)=>({frames:window.__mdFrames.filter((row)=>row.epoch>=since),keys:window.__mdKeys, now:performance.timeOrigin+performance.now()}),start.epoch);
        wTrace.frames=capture.frames.filter((row)=>row.epoch>=start.epoch).map(({epoch,perf,timeOrigin,wallMs,clockOffset,input,active})=>({epoch,perf,timeOrigin,wallMs,clockOffset,input,active:active?{position:active.position,velocity:active.velocity,groundedWheels:active.groundedWheels,bodyContacts:active.bodyContacts}:null}));
        wTrace.keys=capture.keys.slice(beforeKeys);wTrace.capturedAt=capture.now;
      } catch(error) {wTrace.captureError=String(error);}
      wTrace.finishedAt=Date.now();
    }
    const released=await currentDriver();
    // Do not serialize the full frame/peer/publication history before passenger
    // focus: this phase has a bounded real-time coast budget.
    const keys=await driver.evaluate((from)=>window.__mdKeys.slice(from),beforeKeys);
    // Bound the pulse by the keyup event's own epoch: the old released.epoch+1 margin gave the
    // keyup ~1 ms after a separate clock read and could fall outside under load (review issue 9).
    const wUp=[...keys].reverse().find((row)=>row.code==='KeyW'&&row.type==='keyup');
    assert.ok(wUp,'Real W keyup event required for the pulse boundary');
    assert.ok(!keys.some((row)=>row.code==='KeyW'&&row.epoch>wUp.epoch),'No real W input after the released pulse');
    const acceleration=assertW(keys,{downAfter:start.epoch,upBefore:wUp.epoch});
    await focus(passenger);const focusClock=await passenger.evaluate(()=>performance.timeOrigin+performance.now());
    // Non-vacuous pre-shot aim (review issue 8): release residual aim, prove aiming false,
    // then the accepted canvas chord — RMB down 2/2, settled buttons-2 look, wait for the act.
    await aimUp(passenger); await passenger.waitForTimeout(80);
    assert.equal(await passenger.evaluate(() => window.__opensaCombat.snapshot().weapon.aiming), false,
      'Pre-shot aim wait must be non-vacuous: aiming must be false before the aim act');
    await aimDown(passenger);
    await look(passenger, 0, 0);
    // Wait for the same authored ready frame aimForGeometry enforces: the re-aim restarts the
    // animation, and assertShotCapture requires the .2667 ready frame at the publication.
    await wait(passenger,()=>{
      const combat=window.__opensaCombat.snapshot(),state=combat.passengerCombat;
      return combat.weapon.aiming&&state?.context.kind==='passenger'
        &&Math.abs((state.visual?.time??Infinity)-.26669999957084656)<1e-5;
    },null,10000);
    // Allow actual post-focus driver physics frames, not a fake held W in a blurred page.
    await passenger.waitForTimeout(125);
    const preShot=await currentDriver();const driverFrames=await driver.evaluate((since)=>window.__mdFrames.filter((row)=>row.epoch>=since),start.epoch);
    const pilot=assertCoast({frames:driverFrames,startEpoch:start.epoch,focusEpoch:focusClock,endEpoch:preShot.epoch,vehicleId:result.vehicleId});
    // Read the shot baseline BEFORE the poll: nothing can fire until fireDown below, and keeping
    // the full page read out of the witness->fire path preserves the one-frame-gap coupling.
    const shotCount=await passenger.evaluate(()=>window.__opensaCombat.snapshot().shots.length);
    // In-coast live-exposure poll (2026-10-22 revision): poll the same read-only exposure
    // predicate/ray machinery continuously and fire on the FIRST actually exposed frame while the
    // car is still moving. A stopped coast, exhausted travel/phase budget or never-opened window
    // is a preserved bounded diagnostic — never retried as an ordinary spread miss and never fixed
    // by enlarging geometry (preparation README "Scheduling and failure boundaries").
    let witness=null;
    for(let poll=0;;poll++) {
      const view=await geometry(tag+'-coast-poll-'+poll,{deferSave:true});
      if(view.decision.exposed && view.epoch>=focusClock) {witness=view;break;}
      const state=await currentDriver();
      // Diagnostic only (attempt 28 had no record of the failing poll): travel and age of every poll.
      (wTrace.coastPolls??=[]).push({poll,epoch:state.epoch,sinceStartMs:state.epoch-start.epoch,
        travel:state.active?distance(state.active.position,start.active.position):null,speed:state.active?Math.hypot(state.active.velocity[0],state.active.velocity[1]):null,
        viewEpoch:view.epoch,reason:view.decision.reason});
      assert.ok(state.active && distance(state.active.position,start.active.position)<=MOTION.maxTravel,
        'Bounded coast window only');
      assert.ok(Math.hypot(state.active.velocity[0],state.active.velocity[1])>=MOTION.minSpeed,
        'Coast must stay in motion until the live exposure frame opens');
      assert.ok(state.epoch-start.epoch<=MOTION.maxPhaseMs-MOTION.pollReserveMs,
        'Phase budget must retain room for the in-motion shot after the exposure poll');
      await passenger.waitForTimeout(MOTION.pollGapMs);
    }
    assert.ok(distance(witness.origin,exposed.origin)>.02,
      'The exposure witness barrel must actually have moved with the carrying car from the stationary proof');
    const heldAt=Date.now();
    // LMB while RMB is still held: the true cumulative 3-button chord (button 0, buttons 3).
    await fireDown(passenger);
    await wait(passenger,(count)=>window.__opensaCombat.snapshot().shots.length>count,shotCount,1000);
    wTrace.postShot={fireDownAt:heldAt,shotObservedAt:Date.now()};
    await passenger.waitForTimeout(450);
    const heldIntent=await passenger.evaluate(()=>window.__opensaCombat.snapshot().passengerCombat?.intent);
    wTrace.postShot.intentReadAt=Date.now();
    await fireUp(passenger);await aimUp(passenger);
    const end=await currentDriver();wTrace.postShot.end=end;wTrace.postShot.endReadAt=Date.now();
    const frames=await driver.evaluate((since)=>window.__mdFrames.filter((row)=>row.epoch>=since),start.epoch);
    wTrace.postShot.driverFrameEpochs=frames.map((row)=>row.epoch); // diagnostic only (attempt 32-35: shot latency), no assertion depends on it
    await armTracing(false);await passenger.waitForTimeout(500);
    const after=await sample(tag+'-after');
    const captures=after.passenger.shotCaptures.filter((row)=>row.epoch>=start.epoch);
    assert.equal(captures.length,1,'Exactly one actual outbound bullet capture');
    const capture=captures[0];const actual=assertShotCapture(capture,{victimId:result.victimId,vehicleId:result.vehicleId});
    const motion=assertCoast({frames,startEpoch:start.epoch,focusEpoch:focusClock,endEpoch:capture.epoch,vehicleId:result.vehicleId});
    // New in-motion coupling the mid-coast design enables: the fire act rode a live exposed
    // in-coast witness frame, promptly, with the publication prompt and the shot frame itself
    // still above the moving floor (web frames + fresh native-relayed driver200 velocity).
    assertLiveExposureFire({witness,fire:capture.fireInput,capture,coast:motion});
    const shotRows=after.passenger.combat.shots.slice(shotCount);assert.equal(shotRows.length,1);
    assert.deepEqual(heldIntent,{aim:true,fire:true});
    assert.ok(end.epoch-start.epoch<=MOTION.maxPhaseMs,'Bounded coast window only');
    const passengerNative=await native(tag);await command(driver,'/pmcheck md-end-'+tag);
    const afterLogs=oracle();const nativeMotion=assertNativeCoast(afterLogs,{tag,driverId:result.driverId,passengerId:result.passengerId,vehicleId:result.vehicleId});
    const callbacks=(logs)=>logs.split('\n').filter((line)=>line.includes(`[vcshot] player=${result.passengerId} weapon=29 `));
    const nativeShots=callbacks(afterLogs).slice(callbacks(beforeLogs).length);assert.equal(nativeShots.length,1);
    const incoming=peerDelta(before.victim,after.victim);
    const accepted=combatDelta(before.victim.combat.received,after.victim.combat.received).filter((event)=>event.accepted);
    const giveDelta=damageCount(afterLogs,result.passengerId,result.victimId,false)-damageCount(beforeLogs,result.passengerId,result.victimId,false);
    const takeDelta=damageCount(afterLogs,result.passengerId,result.victimId,true)-damageCount(beforeLogs,result.passengerId,result.victimId,true);
    assertNoAuthorityPublication(after.passenger.publications,heldAt);
    assertPeerPassenger(after.driver.peer.filter((event)=>event.at>=heldAt),{playerId:result.passengerId,vehicleId:result.vehicleId,keys:132,driveBy:true});
    // The prepared README promised a 203 relay without asserting it (review issue 7): require
    // the actual aim203 relay to the driver peer while the chord is held, as the stationary gate did.
    assert.ok(after.driver.peer.filter((event)=>event.at>=heldAt).some((event)=>event.type==='aim'&&event.playerId===result.passengerId),
      'Actual native aim203 relay required while aiming');
    assert.ok(passengerNative.some((row)=>row.keys===132&&row.aimMode===53));
    const nativeCarAfter=await nativeCar('md-'+label+'-'+attempt+'-after');near(nativeCarAfter.health,nativeCarBefore.health,'Native moving carrying-car HP');
    for(const actor of ['driver','passenger','victim']) {
      const car=after[actor].pool.find((entry)=>entry.VehicleID===result.vehicleId);
      assert.ok(car&&Number.isFinite(car.Health));near(car.Health,nativeCarAfter.health,actor+' actual carrying-car HP pool');
    }
    const victimNative=await nativeVictim('md-'+tag,after.victim.vitals);
    await command(victim,'/pmcheck md-victim-'+tag);
    const footNative=nativeRows(oracle()).filter((row)=>row.playerId===result.victimId&&row.tag==='md-victim-'+tag);assert.equal(footNative.length,1);
    assert.equal(footNative[0].state,1);assert.equal(footNative[0].vehicleId,0);assert.equal(footNative[0].seat,-1);assert.equal(footNative[0].driverUpdates,0);assert.equal(footNative[0].passengerUpdates,0);assert.ok(footNative[0].footUpdates>0);
    const riderAfter={driver:await nativeRider(driver,'md-'+tag+'-driver-after',2,0),passenger:await nativeRider(passenger,'md-'+tag+'-passenger-after',3,1)};
    for(const role of ['driver','passenger']) {near(riderBefore[role].vehicleHealth,nativeCarBefore.health,'Native '+role+' before car HP');near(riderAfter[role].vehicleHealth,nativeCarAfter.health,'Native '+role+' after car HP');}
    const record={label,expectation,attempt,start,released,focusClock,end,acceleration,pilot,motion,witness,windowPlan,frames,capture,actual,nativeMotion,
      nativeShots,passengerNative,victimNative,footNative,riderBefore,riderAfter,carryingHealth:{before:nativeCarBefore,after:nativeCarAfter},giveDelta,takeDelta,
      beforeSampleIndex:result.samples.indexOf(before),afterSampleIndex:result.samples.indexOf(after)};
    if(actual.decision.reason==='no-ped'&&capture.shot.hitType===0) {
      Object.assign(record,assertSpreadMiss({shooterId:result.passengerId,shot:capture.shot,callback:nativeShots[0],geometry:actual.decision,
        before:before.victim.vitals,after:after.victim.vitals,giveDelta,takeDelta,acceptedCount:accepted.length}));
      result.misses.push(record);save();await screenshot(tag+'-actual-spread-miss');
      assert.ok(attempt+1<MOTION.maxAttempts,'Finite ordinary-spread allowance exhausted; no moving ped acceptance');
      return movingFire(label,expectation,attempt+1);
    }
    assertPedBullet({shot:capture.shot,callback:nativeShots[0],victimId:result.victimId,bodypart:shotRows[0].bodypart,geometry:actual.decision});
    if(expectation==='ped') {
      assert.equal(accepted.length,1);assert.equal(giveDelta,1);assert.equal(takeDelta,1);
      const relays=incoming.filter((event)=>event.type==='incomingBullet'&&event.playerId===result.passengerId);
      assert.equal(relays.length,1);assert.equal(relays[0].data.HitID,result.victimId);assert.equal(relays[0].data.HitType,1);
      for(const [received,published] of [[relays[0].data.Origin,capture.shot.origin],[relays[0].data.HitPos,capture.shot.hitPos]])
        assert.ok(distance([received.x,received.y,received.z],[published.x,published.y,published.z])<.001);
      record.damage=assertMp5Damage({before:before.victim.vitals,after:after.victim.vitals,bodypart:shotRows[0].bodypart,
        authoredDamage:before.passenger.combat.weaponPresentation.info.damage,accepted:accepted[0],
        give:damageRows(afterLogs,result.passengerId,result.victimId,false).at(-1),take:damageRows(afterLogs,result.passengerId,result.victimId,true).at(-1)});
    } else {
      assert.equal(accepted.length,0);near(after.victim.vitals.health,before.victim.vitals.health,'Native moving veto HP');near(after.victim.vitals.armour,before.victim.vitals.armour,'Native moving veto armour');
      assertBlockedDamage('veto',{giveDelta,takeDelta});
      assert.equal(incoming.filter((event)=>['incomingBullet','remoteBullet'].includes(event.type)&&event.playerId===result.passengerId).length,0);
    }
    result.shots.push(record);result.phases.push({tag,completed:true});save();await screenshot(tag+'-accepted');
  };
  try {
    const suffix=Date.now().toString().slice(-6);
    await Promise.all(pages.map((page,index)=>boot(page,['mdD','mdP','mdV'][index]+suffix).then(()=>{
      browserEvent('boot-complete',{name:who(page)});
    },(error)=>{
      browserEvent('boot-failure',{name:who(page),error:String(error)});throw error;
    })));
    [result.driverId,result.passengerId,result.victimId]=await Promise.all(pages.map((page)=>page.evaluate(()=>window.__opensaMp.mp.localPlayerId())));
    assert.equal(new Set([result.driverId,result.passengerId,result.victimId]).size,3);
    environment=await driver.evaluate(()=>({weather:window.__opensaMp.mp.weather(),time:window.__opensaMp.mp.worldTime()}));
    await command(driver,'/weather 0');await command(driver,'/wtime 12');await command(passenger,'/vcpeer');await command(victim,'/vcpeer');await command(victim,'/voinit');
    await movingFire('moving-native-veto','veto');await movingFire('moving-accepted-ped','ped');
    assert.equal(result.shots.length,2);assert.equal(result.phases.length,2);
    result.completed = true;
  } catch (error) {
    result.failureAt=Date.now();
    result.failure = error.stack || String(error); save(); console.error(result.failure); process.exitCode = 1;
    await sample('failure').catch(() => {}); await screenshot('failure').catch(() => {});
  } finally {
    await release();await armTracing(false).catch(()=>{});
    if (environment) { await command(driver, '/weather ' + environment.weather).catch(() => {}); await command(driver, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    for (const page of [victim, passenger, driver]) {
      await command(page, '/unfreeze').catch(() => {}); await command(page, '/playclear').catch(() => {}); await command(page, '/voclear').catch(() => {});
      await click(page, 'Disconnect').catch(() => {});
    }
    result.sourceHashesAfter = sourceHashes();fs.writeFileSync(path.join(output,'source-hashes-after.json'),JSON.stringify(result.sourceHashesAfter,null,2));
    try { assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'All original source/test trees, fixture and manifest frozen during gate'); assert.equal(result.errors.length, 0); }
    catch (error) { result.completed = false; result.integrityFailure = error.stack; process.exitCode = 1; }
    // Owned-browser teardown at the accepted lifecycle bar: CDP Browser.close, then
    // SIGTERM -> SIGKILL escalation against the spawned PID, then profile-removal proof.
    clearTimeout(deadline);
    result.browserCloseRequestedAt=Date.now();save();
    await browserControl.send('Browser.close').catch(() => {});
    const exited = () => owned.exitCode !== null || owned.signalCode !== null;
    if (!exited()) owned.kill('SIGTERM');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (!exited()) owned.kill('SIGKILL');
    for (let attempt = 0; attempt < 40 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
    result.teardown = { ownedPid: owned.pid, exitCode: owned.exitCode, signalCode: owned.signalCode };
    try { assert.ok(exited(), 'Owned proof browser must exit'); }
    catch (error) { result.teardownFailure = error.message; process.exitCode = 1; }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    result.teardown.profileRemoved = !fs.existsSync(profile);
    result.finishedAt = new Date().toISOString(); save();
    try { oracle(); } catch (error) { result.oracleFailure = error.message; save(); }
  }
})().catch((error) => {
  result.failure = error.stack || String(error); save(); console.error(result.failure); process.exitCode = 1;
  // Pre-try launch-phase failure: the body's finally never started, so kill the owned browser
  // and remove its profile here; the normal path records result.teardown in the finally instead.
  if (owned && result.teardown === undefined) {
    owned.kill('SIGKILL');
    if (profile) { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (cleanupError) { result.launchPhaseCleanupError = String(cleanupError); } }
    result.launchPhaseCleanup = { killedPid: owned.pid, profileRemoved: profile ? !fs.existsSync(profile) : null }; save();
  }
});
