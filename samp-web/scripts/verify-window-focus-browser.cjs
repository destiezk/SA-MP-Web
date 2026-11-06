/** Actual window blur/hidden input and worker-sync proof. Ordinary keys and real second tab. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const os = require('node:os');
const { createHash } = require('node:crypto');
if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-window-focus-browser.cjs');
  console.log('Actual game-to-about:blank focus switching with normal Chromium throttling. Native intent/worker continuity versus renderer frames; no visibility or input-state injection.');
  console.log('Overrides: ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE.');
  process.exit(0);
}
assert.equal(process.argv.length, 2);
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/window-focus-browser');
fs.mkdirSync(output, { recursive: true });
const sources = [
  'opensa-main/apps/web/src/ui/canvas-host.tsx',
  'opensa-main/apps/web/src/ui/input-availability.ts',
  'opensa-main/packages/game/src/game.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-connection.ts',
  'opensa-main/packages/game/src/input/combine-input.ts',
  'opensa-main/packages/game/src/input/touch/touch-input-source.ts',
  'opensa-main/packages/game/src/vehicle/enter-vehicle.system.ts',
  'opensa-main/packages/game/src/vehicle/vehicle-controls.ts',
  'opensa-main/packages/game/src/vehicle/driver-input-policy.ts',
  'opensa-main/packages/game/src/plugins/mp/local-player-sync.ts',
  'opensa-main/packages/game/src/physics/physics-world.ts',
  'opensa-main/packages/game/src/input/keyboard/keyboard.ts',
  'opensa-main/packages/game/src/input/input-state.ts',
  'opensa-main/packages/game/src/input/availability-input.ts',
  'opensa-main/packages/game/src/input/keyboard/keyboard-source.ts',
  'opensa-main/packages/game/src/input/mouse/mouse-buttons-source.ts',
  'opensa-main/packages/game/src/input/pointer/pointer-look-source.ts',
  'samp-web/src/worker/cached-input-neutralization.ts',
  'opensa-main/packages/game/src/weapons/weapon-system.ts',
  'opensa-main/packages/game/src/weapons/weapon-state.ts',
  'samp-web/src/worker/samp-client.ts',
  'opensa-main/packages/game/src/character/character-controller.system.ts',
  'samp-web/src/client/samp-session.ts',
  'samp-web/src/worker/samp-worker.ts',
  'samp-web/src/worker/protocol.ts',
  'opensa-main/packages/game/src/plugins/mp/mp-world.ts',
  'opensa-main/packages/game/src/plugins/mp/remote-vehicle.ts',
  'opensa-main/apps/web/src/ui/mp/vehicle-twin-lifecycle.ts',
  'opensa-main/packages/game/src/vehicle/vehicle-parameter-policy.ts',
  'samp-web/scripts/verify-window-focus-browser.cjs',
  'omp-server/gamemodes/derby.pwn', 'omp-server/gamemodes/derby.amx',
  'opensa-main/static/games/original-extend-0.2.0/manifest.json',
];
const hashes = () => Object.fromEntries(sources.filter((file) => fs.existsSync(path.join(root, file))).map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
const result = { startedAt: new Date().toISOString(), name: 'focustest' + Date.now().toString().slice(-6), sourceHashesBefore: hashes(), commands: [], samples: [], phases: [], screenshots: [], errors: [], scope: 'Actual tab blur/hidden with native on-foot and driver intent; normal background throttling. A second about:blank tab is not an SA-MP peer. Read-only visibility/frame/Worker publication witnesses; no injected gameplay or visibility state.' };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
const oracle = () => { const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs; };
const nativeRows = (logs) => [...logs.matchAll(/\[pmcheck\] player=(\d+) tag=(\S+) state=(\d+) vehicle=(\d+) seat=(-?\d+) interior=(\d+) pos=([^ ]+) car=([^ ]+) quat=([^ ]+) velocity=([^ ]+) keys=(\d+) ud=(-?\d+) lr=(-?\d+) updates=(\d+),(\d+),(\d+)/g)].map((m) => ({ playerId: +m[1], tag: m[2], state: +m[3], vehicleId: +m[4], seat: +m[5], position: m[7].split(',').map(Number), car: m[8].split(',').map(Number), velocity: m[10].split(',').map(Number), keys: +m[11], upDown: +m[12], leftRight: +m[13], driverUpdates: +m[14], passengerUpdates: +m[15], footUpdates: +m[16] }));
const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));
(async () => {
  let profile, ownedBrowser, browser, browserControl, deadline;
  try {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  // Attach to our own fresh default context with noDefaults: Playwright's ordinary launch/context path forces synthetic focus.
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'samp-input-focus-'));
  const launchArgs = [...(process.env.OPENSA_FOCUS_HEADED === '1' ? [] : ['--headless=new']), '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--window-size=1280,900', '--user-data-dir=' + profile, 'about:blank'];
  ownedBrowser = spawn(process.env.OPENSA_BROWSER_EXECUTABLE || brave, launchArgs, { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 200 && !fs.existsSync(portFile); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(portFile), 'Owned fresh browser must expose local debugging endpoint');
  const port = +fs.readFileSync(portFile, 'utf8').split('\n')[0];
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true, isLocal: true });
  browserControl = await browser.newBrowserCDPSession();
  result.browserLaunchCommands = execFileSync('ps', ['-p', String(ownedBrowser.pid), '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes('--user-data-dir=' + profile) && line.includes('--remote-debugging-port=0'));
  fs.writeFileSync(path.join(output, 'browser-launch-command.txt'), result.browserLaunchCommands.join('\n') + '\n');
  assert.equal(result.browserLaunchCommands.length, 1, 'Record actual owned task browser launch command');
  for (const flag of ['--mute-audio', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding']) assert.ok(!result.browserLaunchCommands[0].includes(flag), 'Normal throttling: ' + flag);
  result.connectionNoDefaults = true; result.headed = process.env.OPENSA_FOCUS_HEADED === '1';
  const keyboardFire = process.env.OPENSA_FOCUS_FIRE_SOURCE === 'keyboard';
  result.fireSource = keyboardFire ? 'ControlLeft documented ordinary keyboard fallback; actual RMB aim' : 'actual RMB+LMB mouse chord'; save();
  deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browserControl.send('Browser.close').catch(() => {}); }, 300000);
  const context = browser.contexts()[0]; assert.ok(context, 'Use existing default context; newContext would enable synthetic focus');
  const page = context.pages()[0] || await context.newPage(); await page.setViewportSize({ width: 1280, height: 800 });
  const gameTarget = (await (await context.newCDPSession(page)).send('Target.getTargetInfo')).targetInfo;
  const otherEvent = context.waitForEvent('page');
  const otherTarget = await browserControl.send('Target.createTarget', { url: 'about:blank', newWindow: false });
  const other = await otherEvent;
  result.windows = { game: await browserControl.send('Browser.getWindowForTarget', { targetId: gameTarget.targetId }), other: await browserControl.send('Browser.getWindowForTarget', { targetId: otherTarget.targetId }) };
  assert.equal(result.windows.game.windowId, result.windows.other.windowId, 'Actual about:blank tab must share the game window'); save();
  await page.addInitScript(() => {
    window.__focusWitness = { events: [], frames: 0, publications: [], pointers: [] };
    const record = (type,event) => window.__focusWitness.events.push({ type, trusted:event.isTrusted, target:event.target===window?'window':event.target===document?'document':event.target?.tagName, at: performance.now(), utc: Date.now(), hidden: document.hidden, focused: document.hasFocus(), frames: window.__focusWitness.frames });
    for (const event of ['blur', 'focus']) window.addEventListener(event, (raw) => record(event,raw));
    document.addEventListener('visibilitychange', (event) => record('visibilitychange',event));
    for(const type of ['pointerdown','pointerup','contextmenu']) window.addEventListener(type,(event)=>window.__focusWitness.pointers.push({type,utc:Date.now(),at:performance.now(),target:event.target?.tagName,button:event.button,buttons:event.buttons,defaultPrevented:event.defaultPrevented}));
    const tick = () => { window.__focusWitness.frames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message, ...args) {
      if (['localState', 'vehicleState', 'unoccupiedState', 'trailerState', 'passengerState', 'inputAvailability', 'aimSync', 'bulletSync', 'enterVehicle', 'exitVehicle'].includes(message?.type)) {
        window.__focusWitness.publications.push({ at: performance.now(), utc: Date.now(), ...structuredClone(message) });
        if(window.__focusWitness.publications.length > 2500) window.__focusWitness.publications.shift();
      }
      return original.call(this, message, ...args);
    };
  });
  const held = new Set(); let mouseHeld = false; let environment;
  const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout:45000 });
  const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling:100 });
  const command = async (text) => { await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter'); result.commands.push({ text, at:new Date().toISOString() }); save(); await page.waitForTimeout(180); };
  const blur = () => page.locator('input').evaluateAll((inputs) => inputs.forEach((input) => input.blur()));
  const sample = async (tag) => { const row = await page.evaluate(() => {
    const combat = window.__opensaCombat.snapshot(); const character = window.__opensaMp.character();
    return { character, twin:window.__opensaMp.twin(), seating:window.__opensaMp.localSeating(), enter:window.__opensaMp.enterState(), vitals:window.__opensaMp.vitals(), inputAvailable:window.__opensaMp.inputAvailable(), vehicles:window.__opensaVehicles.snapshot(), witness:window.__focusWitness, hidden:document.hidden, focused:document.hasFocus(), floor:window.__opensaMp.probeGround(...character.bodyPosition), rider:window.__opensaPlayerAttachments.localRoot.position.toArray(), weapon:{...combat.weapon, acceptedShotSequence:combat.weaponPresentation.acceptedShotSequence, shotSequence:combat.weaponPresentation.shotSequence}, localShotCount:combat.shots.length };
  }); result.samples.push({tag,at:new Date().toISOString(),...row}); save(); return row; };
  const screenshot = async (name) => { await page.screenshot({path:path.join(output,name+'.png')});result.screenshots.push(name);save(); };
  const rowsWithTime = (logs) => logs.split('\n').flatMap((line) => {
    const m=line.match(/^\[([^\]]+)\].*\[pmcheck\]/), extra=line.match(/ health=([^ ]+) armour=([^ ]+) aimMode=(\d+) weapon=(\d+) ammo=(\d+)/); const row=nativeRows(line)[0];
    return m&&row?[{...row,utc:Date.parse(m[1]),...(extra?{health:+extra[1],armour:+extra[2],aimMode:+extra[3],weapon:+extra[4],ammo:+extra[5]}:{})}]:[];
  });
  const shotsWithTime = (logs) => logs.split('\n').flatMap((line) => { const m=line.match(/^\[([^\]]+)\].*\[vcshot\] player=(\d+) weapon=(\d+)/); return m&&+m[2]===result.playerId?[{utc:Date.parse(m[1]),weapon:+m[3],marker:line}]:[]; });
  const allReleased = async () => { await page.keyboard.up('Space');await page.keyboard.up('KeyW');await page.keyboard.up('ControlLeft');await page.mouse.up({button:'left'});await page.mouse.up({button:'right'});held.clear();mouseHeld=false;await page.waitForTimeout(200); };

  const violations = [];
  const focusPhase = async (tag, driver) => {
    await page.bringToFront(); await wait(() => !document.hidden && document.hasFocus());
    const phaseStart = Date.now();
    await command('/pmtrace'); await command('/pmcheck start-'+tag); await blur();
    await page.bringToFront();await wait(()=>!document.hidden&&document.hasFocus()&&window.__opensaMp.inputAvailable());
    result.pointerTargets??=[];result.pointerTargets.push(await page.evaluate(()=>({utc:Date.now(),target:document.elementFromPoint(640,500)?.tagName,canvasBounds:document.querySelector('canvas')?.getBoundingClientRect().toJSON()})));save();
    await page.keyboard.down('KeyW'); held.add('KeyW'); await page.keyboard.down('Space'); held.add('Space');
    if(!driver){await page.mouse.move(640,500);await page.mouse.down({button:'right'});if(keyboardFire){await page.keyboard.down('ControlLeft');held.add('ControlLeft');}else await page.mouse.down({button:'left'});mouseHeld=true;}
    await page.waitForTimeout(850); const visible=await sample(tag+'-visible-held');
    const visibleLogs=oracle(); const visibleRows=rowsWithTime(visibleLogs).filter((row)=>row.playerId===result.playerId);
    const positiveStart=visibleRows.findLastIndex((row)=>row.tag==='start-'+tag);assert.ok(positiveStart>=0,'Actual positive native start marker');
    const positive=visibleRows.slice(positiveStart+1).filter((row)=>row.tag==='received-sync');
    const mask=driver?136:164;
    assert.ok(positive.some((row)=>(row.keys&mask)===mask && row.upDown===(driver?0:-128)), 'Native positive held controls before '+tag);
    assert.equal(visible.inputAvailable,true,'Actual foreground game accepts input');
    const hiddenStart=Date.now(); await other.bringToFront(); await wait(() => document.hidden && !document.hasFocus(), null,10000);
    await other.keyboard.up('Space');await other.keyboard.up('KeyW');await other.keyboard.up('ControlLeft');held.clear();
    if(mouseHeld){await other.mouse.up({button:'left'});await other.mouse.up({button:'right'});mouseHeld=false;}
    await page.waitForTimeout(4500); const hidden=await sample(tag+'-actually-hidden-after-release-on-other-tab');const hiddenEnd=Date.now();
    const hiddenRows=rowsWithTime(oracle()).filter((row)=>row.playerId===result.playerId&&row.tag==='received-sync'&&row.utc>=hiddenStart+1000&&row.utc<=hiddenEnd-500);
    assert.ok(hiddenRows.length>=2,'Native primary sync continues while actual game tab hidden');
    assert.ok(hiddenRows.every((row)=>row.state===(driver?2:1)), 'Primary native mode retained during hidden input suspension');
    assert.equal(hidden.inputAvailable,false,'Shared game availability follows actual hidden tab');
    assert.ok(hiddenRows.every((row)=>row.aimMode===4),'Actual native aim must be FOLLOWPED4 while hidden');
    const hiddenAvailability=hidden.witness.publications.findLast((row)=>row.type==='inputAvailability');
    assert.equal(hiddenAvailability?.available,false,'Actual worker receives unavailable boundary');
    const hiddenShots=shotsWithTime(oracle()).filter((row)=>row.utc>=hiddenStart+1000&&row.utc<=hiddenEnd-500);
    assert.equal(hiddenShots.length,0,'No native shot callbacks after hidden boundary grace');
    if(!hiddenRows.every((row)=>row.keys===0&&row.upDown===0&&row.leftRight===0))violations.push(tag+': stale native intent while hidden');
    const hiddenBoundary=hidden.witness.events.findLast((event)=>event.type==='visibilitychange'&&event.hidden&&event.utc>=hiddenStart-1000);
    assert.ok(hiddenBoundary,'Actual hidden boundary frame witness');
    const hiddenFrames=hidden.witness.frames-hiddenBoundary.frames;
    if(hiddenFrames>15)violations.push(tag+': renderer did not throttle normally while hidden');
    await page.bringToFront();await wait(()=>!document.hidden&&document.hasFocus());
    await page.waitForTimeout(1000);const returned=await sample(tag+'-focus-return-without-fresh-input');await screenshot(tag+'-focus-return');
    await command('/pmcheck returned-'+tag);const returnOracle=rowsWithTime(oracle());const returnRows=returnOracle.filter((row)=>row.playerId===result.playerId&&row.tag==='received-sync'&&row.utc>=hiddenEnd+250);
    const returnedNativeCheck=returnOracle.findLast((row)=>row.playerId===result.playerId&&row.tag==='returned-'+tag);
    assert.ok(returnedNativeCheck,'Actual tagged native return marker, independent of trace cap/second-resolution filter');
    assert.equal(returnedNativeCheck.state,driver?2:1);assert.equal(returnedNativeCheck.aimMode,4);
    if(returnedNativeCheck.keys!==0||returnedNativeCheck.upDown!==0||returnedNativeCheck.leftRight!==0||!returnRows.every((row)=>row.keys===0&&row.upDown===0&&row.leftRight===0))violations.push(tag+': held input replayed on focus return');
    assert.equal(returned.inputAvailable,true); assert.equal(returned.weapon.aiming,false,'Actual returned weapon is no longer aiming');
    assert.equal(returned.weapon.clip+returned.weapon.reserve,hidden.weapon.clip+hidden.weapon.reserve,'No held-fire ammo replay on focus return');
    const returnedAvailability=returned.witness.publications.findLast((row)=>row.type==='inputAvailability');
    assert.equal(returnedAvailability?.available,true);assert.ok(returnedAvailability.inputRevision>hiddenAvailability.inputRevision,'Fresh active boundary advances worker revision');
    const phase={tag,mask,hiddenStart,hiddenEnd,hiddenFrames,hiddenNative:hiddenRows,returnedNative:returnRows,returnedNativeCheck,hiddenBoundary,hiddenShots,hiddenAvailability,returnedAvailability,hiddenWeapon:hidden.weapon,returnedWeapon:returned.weapon,visibilityEvents:hidden.witness.events};result.phases.push(phase);save();
    // Observe no replay first; then real release plus fresh input must rearm controls.
    await allReleased();await command('/pmtrace');await command('/pmcheck fresh-start-'+tag);await blur();
    const freshStart=Date.now();await page.keyboard.down('KeyW');
    if(!driver){await page.mouse.move(640,500);await page.mouse.down({button:'right'});await page.mouse.down({button:'left'});}
    await page.waitForTimeout(850);await sample(tag+'-fresh-input-after-focus-return');await allReleased();await command('/pmcheck fresh-end-'+tag);
    const freshRows=rowsWithTime(oracle()).filter((row)=>row.playerId===result.playerId);
    const freshStartIndex=freshRows.findLastIndex((row)=>row.tag==='fresh-start-'+tag), freshEndIndex=freshRows.findLastIndex((row)=>row.tag==='fresh-end-'+tag);
    assert.ok(freshStartIndex>=0&&freshEndIndex>freshStartIndex,'Ordered actual native fresh-input markers');
    phase.freshNative=freshRows.slice(freshStartIndex+1,freshEndIndex).filter((row)=>row.tag==='received-sync');
    assert.ok(phase.freshNative.some((row)=>row.keys===(driver?8:132)&&row.upDown===(driver?0:-128)),'Real fresh keyboard/mouse input rearms after return');save();
  };
  const hiddenNativeAction = async (tag, seat, remove) => {
    await page.bringToFront();await wait(()=>!document.hidden&&document.hasFocus());await allReleased();
    await command('/voinit');await command('/pmseat '+result.playerId+' '+seat);
    await wait((seat)=>window.__opensaMp.enterState().seated&&window.__opensaMp.localSeating()?.seat===seat&&window.__opensaMp.twin()?.passenger===(seat>0),seat);
    await page.waitForTimeout(300);await command('/pmtrace');await command('/pmcheck start-'+tag);
    const before=await sample(tag+'-before-silent-hidden');
    assert.equal(before.vitals.health,100);assert.equal(before.vitals.armour,50);
    const exitsBefore=[...oracle().matchAll(new RegExp('\\[exit\\] '+result.playerId+' vehicle=','g'))].length;
    const armedAt=Date.now();await command(remove?'/isremove':'/isvitals');
    await other.bringToFront();await wait(()=>document.hidden&&!document.hasFocus(),null,10000);const hiddenStart=Date.now();
    // No renderer evaluations or setters during this interval; native timer+worker primary sync operate independently.
    await new Promise((resolve)=>setTimeout(resolve,6000));const hiddenEnd=Date.now();const logs=oracle();
    const actionLine=logs.split('\n').findLast((line)=>line.includes('['+(remove?'isremove':'isvitals')+'] player='+result.playerId+' '));
    assert.ok(actionLine,'Actual independent native hidden action marker');const actionUtc=Date.parse(actionLine.match(/^\[([^\]]+)\]/)[1]);assert.ok(actionUtc>=armedAt-1000&&actionUtc>=hiddenStart-1000&&actionUtc<hiddenEnd-1000,'Native action actually occurs within silent hidden interval');
    const during=rowsWithTime(logs).filter((row)=>row.playerId===result.playerId&&row.tag==='received-sync'&&row.utc>=actionUtc+1000&&row.utc<=hiddenEnd-500);
    assert.ok(during.length>=2,'Native primary packets continue after hidden authoritative action');
    assert.ok(during.every((row)=>row.keys===0&&row.upDown===0&&row.leftRight===0&&row.aimMode===4),'Hidden authoritative updates carry neutral intent/aim');
    const hidden=await sample(tag+'-silent-hidden-complete');assert.equal(hidden.inputAvailable,false);assert.equal(hidden.hidden,true);
    const hiddenBoundary=hidden.witness.events.findLast((event)=>event.type==='visibilitychange'&&event.hidden&&event.utc>=hiddenStart-1000);assert.ok(hiddenBoundary,'Real hidden boundary frame witness');
    assert.ok(hidden.witness.frames-hiddenBoundary.frames<15,'Actual silent renderer is throttled');
    if(remove){
      assert.ok(during.every((row)=>row.state===1&&row.seat===-1),'RPC71 must stop200/211 and resume actual207 while renderer is silent');
      assert.ok(during.every((row)=>Math.hypot(row.position[0]-2450,row.position[1]+1660)<.15),'Hidden207 carries authoritative placement, never stale vehicle pose');
      assert.equal([...logs.matchAll(new RegExp('\\[exit\\] '+result.playerId+' vehicle=','g'))].length,exitsBefore,'Hidden native removal does not synthesize manual154');
    }else{
      assert.ok(during.every((row)=>row.state===(seat===0?2:3)&&row.seat===seat),'Hidden vitals retain actual primary200/211 seat mode');
      assert.ok(during.every((row)=>Math.abs(row.health-67)<.01&&Math.abs(row.armour-23)<.01),'Actual received hidden primary updates retain authoritative67HP/23armour');
    }
    await page.bringToFront();await wait(()=>!document.hidden&&document.hasFocus()&&window.__opensaMp.inputAvailable());
    if(remove)await wait(()=>!window.__opensaMp.enterState().busy&&window.__opensaMp.twin()===null);
    await page.waitForTimeout(2200);const returned=await sample(tag+'-focus-return');await command('/pmcheck returned-'+tag);await screenshot(tag+'-focus-return');
    const phase={tag,seat,remove,armedAt,hiddenStart,hiddenEnd,actionLine,during,hiddenFrames:hidden.witness.frames-hiddenBoundary.frames,hiddenBoundary,hiddenAvailability:hidden.witness.publications.findLast((row)=>row.type==='inputAvailability'),returnedVitals:returned.vitals};
    if(remove){
      const body=returned.character.bodyPosition,expected=returned.character.halfExtents[2]+.02;
      assert.equal(returned.twin,null);assert.equal(returned.character.grounded,true);assert.ok(Number.isFinite(returned.floor));
      phase.clearance={body,floor:returned.floor,expected,actual:body[2]-returned.floor};assert.ok(Math.abs(phase.clearance.actual-expected)<.08,'Returned actual capsule clears authored floor by halfheight+margin');
      assert.ok(Math.hypot(body[0]-2450,body[1]+1660)<.15,'Returned physical capsule adopts authoritative road placement');
      assert.ok(distance(body,returned.character.position)<.08&&distance(body,returned.rider)<.08,'Physical body/view/rendered rider remain coherent after hidden removal');
      await blur();await page.keyboard.down('KeyW');await page.waitForTimeout(700);await page.keyboard.up('KeyW');const walking=await sample(tag+'-actual-walking');phase.walkDistance=distance(body.slice(0,2),walking.character.bodyPosition.slice(0,2));assert.ok(phase.walkDistance>.3,'Hidden removal releases solid capsule for ordinary walking');
    }else{assert.equal(returned.vitals.health,67);assert.equal(returned.vitals.armour,23);assert.equal(returned.twin?.passenger,seat>0);}
    result.phases.push(phase);save();
  };
  page.on('pageerror',(error)=>{result.errors.push(error.stack||error.message);save();});
  try {
    await page.goto(process.env.OPENSA_PROOF_URL||'http://localhost:5173');await page.bringToFront();await click('Run Extended SA [local only]');
    const okay=page.getByRole('button',{name:'OK',exact:true});if(await okay.isVisible().catch(()=>false))await okay.click();
    await wait(()=>!!window.__opensaMp?.vitals&&!!window.__opensaVehicles,null,180000);
    await page.evaluate(()=>document.querySelector('button[aria-label="Dismiss"]')?.click());
    await page.locator('input[placeholder="nickname"]').fill(result.name);await click('Connect');await click('SPAWN');await wait(()=>window.__opensaMp.session().session==='spawned');
    result.playerId=await page.evaluate(()=>window.__opensaMp.mp.localPlayerId());
    environment=await page.evaluate(()=>({weather:window.__opensaMp.mp.weather(),time:window.__opensaMp.mp.worldTime()}));
    await command('/weather 0');await command('/wtime 12');await command('/vcsetup');await command('/erwep 24 100');await command('/armed 24');
    await wait(()=>window.__opensaMp.character().grounded);await focusPhase('onfoot-aim-fire-jump-W',false);
    await command('/vcdriver '+result.playerId);await wait(()=>window.__opensaMp.enterState().seated&&window.__opensaMp.twin()?.passenger===false);
    await focusPhase('driver-W-handbrake',true);
    await hiddenNativeAction('driver200-authoritative-vitals-hidden',0,false);
    await hiddenNativeAction('passenger211-authoritative-vitals-hidden',1,false);
    await hiddenNativeAction('driver200-hidden-rpc71-placement',0,true);
    result.violations=violations;save();assert.deepEqual(violations,[],'Blur/hidden must neutralize current intent and prevent replay');assert.equal(result.errors.length,0);
    result.sourceHashesAfter=hashes();assert.deepEqual(result.sourceHashesAfter,result.sourceHashesBefore);result.completed=true;
  }catch(error){result.failure=error.stack||String(error);process.exitCode=1;console.log(result.failure);await page.bringToFront().catch(()=>{});await sample('failure-state').catch(()=>{});await screenshot('failure-state').catch(()=>{});}
  finally{
    clearTimeout(deadline);await page.bringToFront().catch(()=>{});await page.keyboard.up('Space').catch(()=>{});await page.keyboard.up('KeyW').catch(()=>{});await page.keyboard.up('ControlLeft').catch(()=>{});await page.mouse.up({button:'left'}).catch(()=>{});await page.mouse.up({button:'right'}).catch(()=>{});
    if(environment){await command('/weather '+environment.weather).catch(()=>{});await command('/wtime '+Math.floor(environment.time/60)%24).catch(()=>{});}
    await command('/voclear').catch(()=>{});await click('Disconnect').catch(()=>{});await browserControl.send('Browser.close').catch(()=>{});await browser.close().catch(()=>{});ownedBrowser.kill('SIGTERM');await new Promise(resolve=>setTimeout(resolve,250));fs.rmSync(profile,{recursive:true,force:true});try{oracle();}catch(error){result.oracleError=error.message;}result.finishedAt=new Date().toISOString();save();
  }
  } catch(error) {
    clearTimeout(deadline);
    result.failure=error.stack||String(error);process.exitCode=1;save();console.log(result.failure);
    await browserControl?.send('Browser.close').catch(()=>{});await browser?.close().catch(()=>{});ownedBrowser?.kill('SIGTERM');
    await new Promise(resolve=>setTimeout(resolve,250));if(profile)fs.rmSync(profile,{recursive:true,force:true});
  }
})();
