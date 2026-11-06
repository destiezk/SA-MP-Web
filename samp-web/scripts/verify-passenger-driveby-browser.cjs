/** Prepared three-client stationary fixed-side drive-by verifier.
 * Real driver200, seated SMG passenger211, external on-foot victim207. No launch during preparation.
 * Gameplay uses UI/native commands and actual buttons only. All JS is passive diagnostics/geometry.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { LIMITS, assertSafety, candidates, capsuleQuery, distanceXY, movement } = require('./passenger-target-positioning.cjs');
const { assertSpreadMiss, assertWallPreserved, assertPeerFootVitals, carryingSource, assertPedBullet, assertWallGeometry, assertMp5Damage, damageRows, fixedSideGeometry, assertBlockedDamage, assertNoAuthorityPublication, assertPassengerAuthority, assertPeerPassenger, nativeRows, damageCount } = require('./verify-passenger-driveby-predicates.cjs');

if (process.argv.includes('--help')) {
  console.log('Usage: caffeinate -d -i -s node scripts/verify-passenger-driveby-browser.cjs');
  console.log('PREPARED, NOT YET RUN. Requires integrated fixed-side passenger stage, read-only snapshot.passengerCombat and existing native /vcsetupopen /vcdriver /vopass /ocside /vcblock /pmtrace /pmcheck /erwep /vitals /playwallkeep /playclear /dcfreezehold /pmreuse.');
  console.log('Three actual clients; native211+4/128/203/206 and shot-veto/give/take oracles; real HAnim and retained car/world COL. No camera-freeaim or moving trace claim. Bounded ordinary victim WASD uses actual camera/HAnim geometry; fails on unsupported/unsafe geometry rather than inventing a shot.');
  console.log('Loopback-only. Overrides ENGINE_PROOF_OUTPUT_DIR, OPENSA_PROOF_URL, OPENSA_BROWSER_EXECUTABLE. Deadline600s. No automatic fixture edits/restart.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Use --help');
const root = path.resolve(__dirname, '../..');
const { chromium } = require(path.join(root, 'opensa-main/node_modules/playwright'));
const url = new URL(process.env.OPENSA_PROOF_URL || 'http://localhost:5173');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Native fixture proof is loopback-only');
const output = path.resolve(process.env.ENGINE_PROOF_OUTPUT_DIR || '/tmp/passenger-driveby-browser');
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
  return Object.fromEntries(files.sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
}
const result = { startedAt: new Date().toISOString(), scope: 'Stationary three-client actual fixed-side SMG passenger drive-by; authored muzzle/model barrel, actual native211/203/206, preserved authority/COL, no free-camera aim or moving claim.',
  sourceHashesBefore: sourceHashes(), commands: [], samples: [], positioning: [], shots: [], misses: [], geometry: [], native: [], phases: [], screenshots: [], errors: [] };
const save = () => fs.writeFileSync(path.join(output, 'proof.json'), JSON.stringify(result, null, 2));
function oracle() {
  const logs = execFileSync('docker', ['logs', '--since', result.startedAt, 'omp-server'], { encoding: 'utf8', timeout: 15000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(output, 'server-oracle.log'), logs); return logs;
}
const near = (a, b, label) => assert.ok(Math.abs(a - b) < .035, label + ': ' + a + ' != ' + b);
const distance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));

(async () => {
  const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const browser = await chromium.launch({ executablePath: process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(brave) ? brave : undefined), headless: true,
    args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ viewport: { width: 1280, height: 800 } })));
  const [driver, passenger, victim] = await Promise.all(contexts.map((context) => context.newPage()));
  const pages = [driver, passenger, victim];
  const who = (page) => ['driver', 'passenger', 'victim'][pages.indexOf(page)];
  const deadline = setTimeout(() => { result.deadlineExpired = true; save(); void browser.close(); }, 600000);
  let environment;
  const wait = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click({ timeout: 45000 });
  const release = async () => {
    for (const page of pages) {
      for (const button of ['left', 'right']) await page.mouse.up({ button }).catch(() => {});
      for (const key of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyC', 'KeyR', 'Enter']) await page.keyboard.up(key).catch(() => {});
    }
  };
  const command = async (page, text, delay = 180) => {
    await page.locator('input[placeholder^="chat"]').fill(text); await page.locator('input[placeholder^="chat"]').press('Enter');
    result.commands.push({ who: who(page), text, at: new Date().toISOString() }); save(); await page.waitForTimeout(delay);
  };
  const focus = async (page) => {
    await page.bringToFront(); await wait(page, () => !document.hidden && document.hasFocus() && window.__opensaMp.inputAvailable());
    await page.evaluate(() => document.activeElement?.blur());
  };
  const read = (page) => page.evaluate(() => ({ id: window.__opensaMp.mp.localPlayerId(), vitals: window.__opensaMp.vitals(),
    session: window.__opensaMp.session(), character: window.__opensaMp.character(), enter: window.__opensaMp.enterState(),
    seating: window.__opensaMp.localSeating(), twin: window.__opensaMp.twin(), combat: window.__opensaCombat.snapshot(),
    vehicles: window.__opensaVehicles.snapshot(),
    vehicleCombat: window.__opensaVehicleCombat.snapshot(), collision: window.__opensaVehicleCollisions.snapshot(),
    reloadKeys: window.__dbReloadKeys, peer: window.__dbPeer, publications: window.__dbPublications, pool: [...window.__opensaMp.mp.vehiclesOf().values()],
    input: { available: window.__opensaMp.inputAvailable(), focused: document.hasFocus(), hidden: document.hidden },
    objects: window.__opensaObjects.snapshot().map((row) => ({ ...row,
      body: window.__opensaMarkers.serverObjects.entities.get(row.id)?.collision.body ?? null })),
  }));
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
      const original = Worker.prototype.postMessage; window.__dbPublications = []; window.__dbPeer = [];
      window.__dbReloadKeys = []; window.__dbActionSequence = 0;
      for (const type of ['keydown','keyup']) document.addEventListener(type, (event) => {
        if (!['KeyR','Enter'].includes(event.code)) return;
        window.__dbReloadKeys.push({ type, code:event.code, sequence:window.__dbActionSequence++, trusted:event.isTrusted, at:Date.now(), hidden:document.hidden,
          focused:document.hasFocus(), available:window.__opensaMp?.inputAvailable() });
        if (window.__dbReloadKeys.length>32) window.__dbReloadKeys.shift();
      });
      Worker.prototype.postMessage = function(message, ...rest) {
        if (['vehicleState', 'passengerState', 'unoccupiedState', 'aimSync', 'bulletSync'].includes(message?.type)) {
          window.__dbPublications.push({ at: Date.now(), type: message.type, state: structuredClone('state' in message ? message.state : message) });
          if (window.__dbPublications.length > 8000) window.__dbPublications.shift();
        }
        return original.call(this, message, ...rest);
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
        window.__dbPeer.push({ at: Date.now(), ...event }); if (window.__dbPeer.length > 12000) window.__dbPeer.shift();
      }
    }));
  };
  const begin = async (tag) => { await command(passenger, '/pmtrace'); await command(passenger, '/pmcheck db-start-' + tag); };
  const native = async (tag, keys) => {
    await command(passenger, '/pmcheck db-end-' + tag);
    const all = nativeRows(oracle()).filter((row) => row.playerId === result.passengerId);
    const start = all.map((row) => row.tag).lastIndexOf('db-start-' + tag);
    const end = all.map((row) => row.tag).lastIndexOf('db-end-' + tag);
    assert.ok(start >= 0 && end > start, 'Native trace boundaries required');
    const rows = all.slice(start + 1, end + 1);
    assertPassengerAuthority(rows, { playerId: result.passengerId, vehicleId: result.vehicleId, keys });
    result.native.push({ tag, rows }); save(); return rows;
  };
  const geometry = async (tag) => {
    const view = await passenger.evaluate((victimId) => {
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
      return { diagnostic: p, origin, direction, zones, peerRoot, world, carryingBody: car?.body, carrying: car,
        physicalVehicle: window.__opensaVehicles.snapshot().active, backward, carryingQueries, wall };
    }, result.victimId);
    const witness = { tag, stage: 'raw-read', ...view }; result.geometry.push(witness); save();
    assert.equal(view.missing, undefined, 'Integrated read-only passengerCombat/muzzlePose diagnostic required');
    view.carryingSelection = carryingSource(view.carrying, view.physicalVehicle, view.diagnostic.context.vehicleId);
    view.carryingBody = view.carryingSelection.body;
    assert.ok([view.backward, ...view.carryingQueries].some((hit) => hit?.body === view.carryingBody),
      'Independent actual world ray must still hit the carrying chassis, not merely a cached enabled flag');
    const decision = fixedSideGeometry(view); Object.assign(witness, view, { stage: 'validated', decision }); save(); return { ...view, decision };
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
    assert.ok(row, 'Independent native external victim getter required'); assert.equal(+row[3], 1);
    near(+row[7], Math.trunc(expected.health), 'Native victim primary health byte');
    near(+row[8], Math.trunc(expected.armour), 'Native victim primary armour byte');
    return { health: +row[7], armour: +row[8] };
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
    await focus(passenger); await passenger.mouse.up({ button: 'right' });
    await passenger.mouse.move(640,500); await passenger.mouse.down({ button: 'right' });
    await wait(passenger, () => {
      const combat = window.__opensaCombat.snapshot(), state = combat.passengerCombat;
      return combat.weapon.aiming && state?.context.kind === 'passenger'
        && Math.abs((state.visual?.time ?? Infinity) - .26669999957084656) < 1e-5;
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
  const prepareTarget = async () => {
    await release();
    const identityOf = (view) => JSON.stringify(['vehicleId','generation','seat','weaponName'].map((name)=>view.diagnostic.context[name]));
    let initialIdentity = null;
    const driverStart = (await read(driver)).vehicles.active;
    assert.ok(driverStart && Math.hypot(...driverStart.velocity)<.15,'Stationary driver car required before target movement');
    for (const stance of ['standing','crouched']) {
      // Existing source-backed fixture only. Subsequent candidate positions use actual WASD, never native/JS target teleports.
      await release(); await command(victim, '/ocside 1');
      await wait(victim,()=>window.__opensaMp.character().grounded && !window.__opensaMp.enterState().busy);
      await focus(victim);
      const desiredCrouch=stance==='crouched';
      if ((await movementState()).crouch.active!==desiredCrouch) await victim.keyboard.press('KeyC');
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
        if(view.decision.exposed) {
          await focus(victim); const endpoint=await movementState();
          await movementSafety(endpoint,{body:endpoint.character.bodyPosition},{preview:endpoint.character.bodyPosition,keys:[]});
          await aimForGeometry(); const final=await geometry(`target-${stance}-${index}-final`);
          if(!final.decision.exposed)continue;
          assert.equal(identityOf(final),initialIdentity);
          result.positioning.push({phase:'strict-exposure',stance,index,travel,endpoint,view:final});save();return final;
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
        stalled=progress<.005?stalled+1:0;
        result.positioning.push({phase:'ordinary-wasd',stance,index,before,proposal,step,pressedAt,releasedAt,moving,after,moved,progress,travel});save();
        assert.ok(after.character.grounded && after.twin===null && !after.enter.busy && after.vitals.health>0,
          'Ordinary physical movement must preserve live grounded foot state');
        assert.ok(Math.abs(after.character.bodyPosition[2]-start.character.bodyPosition[2])<.15,'No elevation/ground-clamp positioning');
        assert.ok(travel<=LIMITS.maxTravel && distanceXY(after.character.bodyPosition,start.character.bodyPosition)<=LIMITS.maxWalk,
          'Bounded ordinary positioning budget');
        assert.ok(moved<.6 && progress>-.08 && stalled<3,'Actual obstacle/nonconvergent movement refuses the geometry search');
      }
    }
    await releaseVictimMovement(); await screenshot('unsupported-native-barrel-geometry');
    throw new Error('No safe ordinary standing/crouched WASD position exposed actual retained HAnim before car/world COL within the bounded search. No actor/root/Z/ray/damage mutation permitted.');
  };
  const armOneRound = async () => {
    await release(); await command(passenger, '/resetw'); await command(passenger, '/erwep 29 1'); await command(passenger, '/armed 29');
    await wait(passenger, () => window.__opensaCombat.snapshot().weapon.name === 'MP5');
  };
  const fire = async (label, expectation, attempt = 0) => {
    await armOneRound();
    await command(victim, expectation === 'ped' ? '/vitals 100 3' : '/vitals 100 20');
    const nativeCarBefore = await nativeCar('db-' + label + '-before');
    await prepareTarget();
    await begin(label); await focus(passenger); await passenger.mouse.up({ button: 'right' }); await passenger.waitForTimeout(80); await passenger.mouse.down({ button: 'right' });
    await wait(passenger, () => window.__opensaCombat.snapshot().weapon.aiming);
    const before = await sample(label + '-before'); const beforeLogs = oracle();
    assert.deepEqual(before.passenger.input, { available: true, focused: true, hidden: false });
    assert.equal(before.passenger.combat.controlsEnabled, true);
    near(before.victim.vitals.health, 100, 'Native reset victim health');
    near(before.victim.vitals.armour, expectation === 'ped' ? 3 : 20, 'Native reset victim armour');
    const beforeCount = before.passenger.combat.shots.length;
    const peerStart = before.driver.peer.length;
    const heldAt = Date.now();
    await passenger.mouse.down({ button: 'left' });
    await wait(passenger, (count) => window.__opensaCombat.snapshot().shots.length > count, beforeCount);
    // One real granted round permits a long native key witness without a second possible bullet.
    await passenger.waitForTimeout(450);
    const held = await read(passenger); assert.deepEqual(held.combat.passengerCombat.intent, { aim: true, fire: true });
    await passenger.mouse.up({ button: 'left' }); await passenger.mouse.up({ button: 'right' });
    await passenger.waitForTimeout(500);
    const after = await sample(label + '-after'); const afterLogs = oracle();
    const shots = after.passenger.combat.shots.slice(beforeCount);
    assert.equal(shots.length, 1, 'Exactly one actual mouse-fired granted MP5 round'); assert.equal(shots[0].weapon, 29);
    const callbacks = (logs) => logs.split('\n').filter((line) => line.includes(`[vcshot] player=${result.passengerId} weapon=29 `));
    const nativeShots = callbacks(afterLogs).slice(callbacks(beforeLogs).length);
    assert.equal(nativeShots.length, 1, 'Exactly one native OnPlayerWeaponShot callback');
    const peers = after.driver.peer.slice(peerStart);
    assertPeerPassenger(peers.filter((event) => event.at >= heldAt), { playerId: result.passengerId, vehicleId: result.vehicleId, keys: 132, driveBy: true });
    assert.ok(peers.some((event) => event.type === 'aim' && event.playerId === result.passengerId), 'Actual203 relay required');
    const sameCarBefore = before.driver.pool.find((car) => car.VehicleID === result.vehicleId);
    const sameCarAfter = after.driver.pool.find((car) => car.VehicleID === result.vehicleId);
    assert.ok(Number.isFinite(sameCarBefore?.Health) && Number.isFinite(sameCarAfter?.Health));
    near(sameCarAfter.Health, sameCarBefore.Health, 'Passenger external ped shot must preserve carrying-car HP');
    const nativeCarAfter = await nativeCar('db-' + label + '-after');
    near(nativeCarAfter.health, nativeCarBefore.health, 'Independent native carrying-car HP preserved');
    near(sameCarAfter.Health, nativeCarAfter.health, 'Concrete pool/native carrying-car HP agree');
    const incoming = after.victim.peer.slice(before.victim.peer.length);
    const accepted = after.victim.combat.received.slice(before.victim.combat.received.length).filter((event) => event.accepted);
    const publications = after.passenger.publications.slice(before.passenger.publications.length).filter((event) => event.type === 'bulletSync');
    assert.equal(publications.length, 1, 'Exactly one actual bullet publication');
    const shot = publications[0].state.shot;
    const actual = { data: { Origin: shot.origin, HitPos: shot.hitPos } };
    const origin = [actual.data.Origin.x, actual.data.Origin.y, actual.data.Origin.z];
    const hit = [actual.data.HitPos.x, actual.data.HitPos.y, actual.data.HitPos.z];
    const delta = hit.map((value, index) => value - origin[index]);
    const direction = delta.map((value) => value / Math.hypot(...delta));
    const world = await passenger.evaluate(({ origin, direction }) => window.__opensaMp.raycast(origin, direction, 45), { origin, direction });
    const zones = before.passenger.combat.targets.find((target) => target.playerId === result.victimId).zones;
    const actualGeometry = fixedSideGeometry({ origin, direction, zones, world,
      carryingBody: carryingSource(before.passenger.collision.find((car) => car.vehicleId === result.vehicleId),
        before.passenger.vehicles.active, result.vehicleId).body });
    const intended = before.passenger.combat.passengerCombat.context;
    assert.ok(distance(origin,intended.origin)<.05,'Actual attempt origin must retain authored barrel');
    assert.ok(direction.reduce((sum,value,index)=>sum+value*intended.direction[index],0)>.99,
      'Every actual attempt must follow the authored barrel plus ordinary spread');
    if (actualGeometry.reason === 'no-ped' && shot.hitType === 0) {
      const miss = assertSpreadMiss({ shooterId:result.passengerId, shot, callback:nativeShots[0], geometry:actualGeometry,
        before:before.victim.vitals, after:after.victim.vitals, acceptedCount:accepted.length,
        giveDelta:damageCount(afterLogs,result.passengerId,result.victimId,false)-damageCount(beforeLogs,result.passengerId,result.victimId,false),
        takeDelta:damageCount(afterLogs,result.passengerId,result.victimId,true)-damageCount(beforeLogs,result.passengerId,result.victimId,true) });
      if(expectation==='veto') assert.equal(incoming.filter((event)=>
        ['incomingBullet','remoteBullet'].includes(event.type)&&event.playerId===result.passengerId).length,0);
      else assert.ok(incoming.some((event)=>event.type==='remoteBullet'&&event.playerId===result.passengerId&&event.data.HitType===0),
        'Native unblocked real miss must relay its actual type0 bullet');
      assertNoAuthorityPublication(after.passenger.publications,heldAt);
      const rows = await native(label);
      assert.ok(rows.some((row) => row.keys === 132 && row.aimMode === 53));
      const victimNative = await nativeVictim(`db-${label}-miss-${attempt}`,after.victim.vitals);
      result.misses.push({ label, attempt, ...miss, shot, nativeShots, actualGeometry, origin, direction, zones, world,
        native:rows, victimNative, beforeSampleIndex:result.samples.indexOf(before),afterSampleIndex:result.samples.indexOf(after),
        carryingHealth:{before:nativeCarBefore,after:nativeCarAfter} }); save();
      await screenshot(`${label}-ordinary-spread-miss-${attempt}`);
      assert.ok(attempt < 5,'Six real single-round spread attempts exhausted without strict ped acceptance');
      return fire(label,expectation,attempt+1);
    }
    assert.equal(actualGeometry.exposed, true, 'Actual native206 ray must hit retained pre-shot HAnim before solids');
    assertPedBullet({ shot, callback: nativeShots[0], victimId: result.victimId, bodypart: shots[0].bodypart, geometry: actualGeometry });
    assert.ok(distance(origin, intended.origin) < .05, 'Native206 origin must match current authored barrel origin');
    assert.ok(direction.reduce((sum, value, index) => sum + value * intended.direction[index], 0) > .99,
      'Native206 direction follows authored barrel plus ordinary weapon spread');
    result.geometry.push({ tag: label + '-actual-published206', origin, direction, zones, world, decision: actualGeometry });

    if (expectation === 'ped') {
      assert.equal(shots[0].hitId, result.victimId); assert.equal(accepted.length, 1);
      assert.ok(incoming.some((event) => event.type === 'incomingBullet' && event.playerId === result.passengerId && event.data.HitID === result.victimId));
      const relay = incoming.filter((event) => event.type === 'incomingBullet' && event.playerId === result.passengerId);
      assert.equal(relay.length, 1); assert.equal(relay[0].data.HitType, 1);
      for (const [received, published] of [[relay[0].data.Origin, shot.origin], [relay[0].data.HitPos, shot.hitPos]])
        assert.ok(distance([received.x, received.y, received.z], [published.x, published.y, published.z]) < .001, 'Actual relayed206 matches publication');
      assert.equal(damageCount(afterLogs, result.passengerId, result.victimId, true), damageCount(beforeLogs, result.passengerId, result.victimId, true) + 1);
      assert.equal(damageCount(afterLogs, result.passengerId, result.victimId, false), damageCount(beforeLogs, result.passengerId, result.victimId, false) + 1);
      const expectedVitals = assertMp5Damage({ before: before.victim.vitals, after: after.victim.vitals,
        bodypart: shots[0].bodypart, authoredDamage: before.passenger.combat.weaponPresentation.info.damage,
        accepted: accepted[0], give: damageRows(afterLogs, result.passengerId, result.victimId, false).slice(damageRows(beforeLogs, result.passengerId, result.victimId, false).length)[0],
        take: damageRows(afterLogs, result.passengerId, result.victimId, true).slice(damageRows(beforeLogs, result.passengerId, result.victimId, true).length)[0] });
      const primary = after.passenger.peer.slice(before.passenger.peer.length).filter((event) => event.type === 'foot' && event.playerId === result.victimId);
      result.peerVictimVitals = assertPeerFootVitals(primary, { playerId: result.victimId,
        primaryHealth: expectedVitals.primaryHealth, primaryArmour: expectedVitals.primaryArmour });
    } else {
      assert.equal(accepted.length, 0); near(after.victim.vitals.health, before.victim.vitals.health, 'blocked HP');
      near(after.victim.vitals.armour, before.victim.vitals.armour, 'blocked armour');
      assertBlockedDamage(expectation, {
        giveDelta: damageCount(afterLogs, result.passengerId, result.victimId, false) - damageCount(beforeLogs, result.passengerId, result.victimId, false),
        takeDelta: damageCount(afterLogs, result.passengerId, result.victimId, true) - damageCount(beforeLogs, result.passengerId, result.victimId, true),
      });
      if (expectation === 'veto') assert.equal(incoming.filter((event) => ['incomingBullet', 'remoteBullet'].includes(event.type) && event.playerId === result.passengerId).length, 0);
    }
    assertNoAuthorityPublication(after.passenger.publications, heldAt);
    result.shots.push({ label, expectation, shots, nativeShots, accepted, incoming,
      damageCallbacks: { giveDelta: damageCount(afterLogs, result.passengerId, result.victimId, false) - damageCount(beforeLogs, result.passengerId, result.victimId, false),
        takeDelta: damageCount(afterLogs, result.passengerId, result.victimId, true) - damageCount(beforeLogs, result.passengerId, result.victimId, true) }, held: held.combat.passengerCombat });
    const rows = await native(label);
    assert.ok(rows.some((row) => row.keys === 132 && row.aimMode === 53), 'Independent native held fire4/aim128 and explicit203 camera53 required');
    const victimNative = await nativeVictim('db-' + label, after.victim.vitals);
    result.shots[result.shots.length - 1].carryingHealth = { before: nativeCarBefore, after: nativeCarAfter };
    result.shots[result.shots.length - 1].victimNative = victimNative;
    await screenshot(label); save(); return { before, after };
  };
  try {
    const suffix = Date.now().toString().slice(-6);
    await Promise.all(pages.map((page, index) => boot(page, ['dbD', 'dbP', 'dbV'][index] + suffix)));
    const ids = await Promise.all(pages.map((page) => page.evaluate(() => window.__opensaMp.mp.localPlayerId())));
    [result.driverId, result.passengerId, result.victimId] = ids; assert.equal(new Set(ids).size, 3);
    environment = await driver.evaluate(() => ({ weather: window.__opensaMp.mp.weather(), time: window.__opensaMp.mp.worldTime() }));
    await command(driver, '/weather 0'); await command(driver, '/wtime 12'); await command(driver, '/vcsetupopen');
    await command(passenger, '/vcpeer'); await command(victim, '/vcpeer'); await command(victim, '/voinit');
    await command(driver, '/vcdriver ' + result.driverId); await command(passenger, '/vopass ' + result.driverId);
    await wait(passenger, () => window.__opensaMp.enterState().seatedRole === 'passenger');
    result.vehicleId = await passenger.evaluate(() => window.__opensaMp.localSeating().vehicleId);
    assert.ok(oracle().includes(`vehicle=${result.vehicleId} model=424`));
    await command(passenger, '/resetw'); await command(passenger, '/erwep 29 60'); await command(passenger, '/armed 29');
    await wait(passenger, () => window.__opensaCombat.snapshot().passengerCombat?.eligible === true, null, 45000);
    await command(driver, '/pmtrace'); await passenger.waitForTimeout(450);
    await command(driver, '/pmcheck db-driver-owner');
    const driverRow = nativeRows(oracle()).filter((row) => row.playerId === result.driverId && row.tag === 'db-driver-owner').pop();
    assert.ok(driverRow, 'Independent real driver200 getter required');
    assert.equal(driverRow.state, 2); assert.equal(driverRow.vehicleId, result.vehicleId); assert.equal(driverRow.seat, 0);
    assert.ok(driverRow.driverUpdates > 0); assert.equal(driverRow.passengerUpdates, 0); assert.equal(driverRow.footUpdates, 0);
    result.native.push({ tag: 'real-driver200', rows: [driverRow] });
    await command(passenger, '/pmtrace'); await passenger.waitForTimeout(700);
    const baseline = await sample('three-real-clients-stationary-baseline');
    assert.equal(baseline.driver.twin.passenger, false); assert.equal(baseline.passenger.twin.passenger, true);
    assert.equal(baseline.victim.enter.busy, false); await screenshot('three-real-clients-stationary-baseline');

    await command(passenger, '/vcblock 1'); await fire('native-veto', 'veto'); await command(passenger, '/vcblock 0');
    await fire('accepted-external-ped', 'ped');

    // Create the exact authored wall while preserving the actual keyboard-achieved target pose.
    // /playwall relocates its caller and destroys that exposure; the bounded on-foot fixture does not.
    await release(); const retainedTarget = await read(victim);
    await command(victim, '/playwallkeep');
    for (let wallAttempt=0;wallAttempt<6;wallAttempt++) {
    await armOneRound();
    const wallTrace=`wall-attempt-${wallAttempt}`;
    const wallCarBefore=await nativeCar(`db-${wallTrace}-before`);
    await begin(wallTrace);
    await focus(passenger); await passenger.mouse.move(640, 500); await passenger.mouse.down({ button: 'right' });
    await wait(passenger, () => window.__opensaCombat.snapshot().weapon.aiming);
    const wall = await geometry('native-world-wall-control');
    assertWallGeometry(wall);
    const preservedWall = assertWallPreserved(oracle(), { playerId: result.victimId,
      objectId: wall.wall.id, position: retainedTarget.character.bodyPosition });
    const retainedAfter = await read(victim);
    assert.ok(distance(retainedAfter.character.bodyPosition, retainedTarget.character.bodyPosition) < .01,
      'Actual victim body must remain at the exposed pre-wall position');
    result.phases.push({ tag: 'native-wall-retains-keyboard-position', completed: true, native: preservedWall });
    // fire() normally demands exposure; retain this blocked shot as a separate honest native control.
    const wallBefore = await sample('wall-before'); const wallLogs = oracle();
    assert.deepEqual(wallBefore.passenger.input, { available: true, focused: true, hidden: false });
    assert.equal(wallBefore.passenger.combat.controlsEnabled, true);
    await passenger.mouse.down({ button: 'left' }); await passenger.waitForTimeout(350); await release(); await passenger.waitForTimeout(500);
    const wallAfter = await sample('wall-after');
    assert.equal(wallAfter.passenger.combat.shots.length - wallBefore.passenger.combat.shots.length, 1);
    const wallPublications = wallAfter.passenger.publications.slice(wallBefore.passenger.publications.length).filter((event) => event.type === 'bulletSync');
    assert.equal(wallPublications.length, 1);
    const wallShot = wallPublications[0].state.shot;
    assert.equal(wallShot.weapon, 29); assert.equal(wallShot.hitType, 0); assert.equal(wallShot.hitId, 0);
    const wallOrigin = [wallShot.origin.x, wallShot.origin.y, wallShot.origin.z];
    const wallPoint = [wallShot.hitPos.x, wallShot.hitPos.y, wallShot.hitPos.z];
    const wallDelta = wallPoint.map((value, index) => value - wallOrigin[index]);
    const wallDirection = wallDelta.map((value) => value / Math.hypot(...wallDelta));
    const wallIntended=wallBefore.passenger.combat.passengerCombat.context;
    assert.ok(distance(wallOrigin,wallIntended.origin)<.05,'Every actual wall attempt must retain authored barrel origin');
    assert.ok(wallDirection.reduce((sum,value,index)=>sum+value*wallIntended.direction[index],0)>.99,
      'Every actual wall attempt must follow authored barrel plus ordinary spread');
    const wallWorld = await passenger.evaluate(({ origin, direction }) => window.__opensaMp.raycast(origin, direction, 45), { origin: wallOrigin, direction: wallDirection });
    const wallActual = { ...wall, origin: wallOrigin, direction: wallDirection, world: wallWorld };
    const currentWall = wallAfter.passenger.objects.find((entry) => entry.id === wall.wall.id);
    assert.ok(currentWall, 'Sampled wall must retain the same live object identity');
    assert.equal(currentWall.body, wall.wall.body, 'Wall collider lifetime cannot change across the shot');
    wallActual.wall = currentWall;
    wallActual.decision = fixedSideGeometry(wallActual);
    result.geometry.push({ tag: 'native-world-wall-actual206-raw', ...wallActual }); save();
    assert.equal(wallWorld?.body,currentWall.body,'Actual spread ray must hit the retained3055 collider');
    assert.ok(distance(wallWorld.point, wallPoint) < .01, 'Actual published206 hit point lies on sampled3055 COL');
    result.geometry.push({ tag: 'native-world-wall-actual206', ...wallActual });
    near(wallAfter.victim.vitals.health, wallBefore.victim.vitals.health, 'Wall HP'); near(wallAfter.victim.vitals.armour, wallBefore.victim.vitals.armour, 'Wall armour');
    const wallAfterLogs = oracle();
    assertBlockedDamage('wall', { giveDelta: damageCount(wallAfterLogs, result.passengerId, result.victimId, false) - damageCount(wallLogs, result.passengerId, result.victimId, false),
      takeDelta: damageCount(wallAfterLogs, result.passengerId, result.victimId, true) - damageCount(wallLogs, result.passengerId, result.victimId, true) });
    const wallCallbacks = (logs) => logs.split('\n').filter((line) => line.includes(`[vcshot] player=${result.passengerId} weapon=29 type=0 `));
    assert.equal(wallCallbacks(wallAfterLogs).length - wallCallbacks(wallLogs).length, 1, 'Actual authored wall shot native callback');
    const wallRelays = wallAfter.victim.peer.slice(wallBefore.victim.peer.length);
    assert.ok(wallRelays.some((event) => event.type === 'remoteBullet' && event.playerId === result.passengerId && event.data.HitType === 0), 'Actual native206 wall relay required');
    assertNoAuthorityPublication(wallAfter.passenger.publications,Date.parse(wallBefore.at));
    const wallCarAfter=await nativeCar(`db-${wallTrace}-after`);
    near(wallCarAfter.health,wallCarBefore.health,'Actual wall shot/miss must preserve native carrying-car HP');
    const wallRows=await native(wallTrace);
    assert.ok(wallRows.some((row)=>row.keys===132&&row.aimMode===53),'Actual native held wall fire/aim required');
    const wallVictimNative=await nativeVictim(`db-${wallTrace}`,wallAfter.victim.vitals);
    if(wallActual.decision.reason==='no-ped') {
      const miss=assertSpreadMiss({shooterId:result.passengerId,shot:wallShot,callback:wallCallbacks(wallAfterLogs).slice(wallCallbacks(wallLogs).length)[0],
        geometry:wallActual.decision,before:wallBefore.victim.vitals,after:wallAfter.victim.vitals,wall:currentWall,
        acceptedCount:wallAfter.victim.combat.received.slice(wallBefore.victim.combat.received.length).filter((event)=>event.accepted).length,
        giveDelta:damageCount(wallAfterLogs,result.passengerId,result.victimId,false)-damageCount(wallLogs,result.passengerId,result.victimId,false),
        takeDelta:damageCount(wallAfterLogs,result.passengerId,result.victimId,true)-damageCount(wallLogs,result.passengerId,result.victimId,true) });
      result.misses.push({label:'native-world-wall-control',attempt:wallAttempt,...miss,shot:wallShot,actual:wallActual,
        native:wallRows,victimNative:wallVictimNative,carryingHealth:{before:wallCarBefore,after:wallCarAfter},
        beforeSampleIndex:result.samples.indexOf(wallBefore),afterSampleIndex:result.samples.indexOf(wallAfter)});save();
      await screenshot(`wall-ordinary-spread-miss-${wallAttempt}`);
      assert.ok(wallAttempt<5,'Six actual wall shots exhausted without strict HAnim-behind-COL geometry');
      continue;
    }
    assertWallGeometry(wallActual);
    result.phases.push({ tag: 'native-world-wall-control', completed: true, wall: wall.wall, world: wall.world,
      actual:wallActual,attempt:wallAttempt,carryingHealth:{before:wallCarBefore,after:wallCarAfter},victimNative:wallVictimNative });
    await screenshot('native-world-wall-control');break;
    }
    await command(victim, '/playclear');

    await armOneRound(); await begin('frozen-held-release'); await command(passenger, '/dcfreezehold'); await focus(passenger);
    const frozenCount = (await read(passenger)).combat.shots.length;
    await passenger.mouse.move(640, 500); await passenger.mouse.down({ button: 'right' }); await passenger.mouse.down({ button: 'left' });
    await passenger.waitForTimeout(2800);
    const heldResume = await sample('frozen-held-through-native-unfreeze');
    assert.equal(heldResume.passenger.combat.shots.length, frozenCount); assert.deepEqual(heldResume.passenger.combat.passengerCombat.intent, { aim: false, fire: false });
    await release(); await native('frozen-held-release', 0); result.phases.push({ tag: 'frozen-held-release', completed: true });

    // Real normal reload, no packet injection: one live burst consumes clip then R starts committed reload.
    await release(); await command(passenger, '/resetw'); await command(passenger, '/erwep 29 60'); await command(passenger, '/armed 29');
    await focus(passenger); await passenger.mouse.move(640, 500); await passenger.mouse.down({ button: 'right' });
    await passenger.mouse.down({ button: 'left' }); await passenger.waitForTimeout(200); await passenger.mouse.up({ button: 'left' });
    // KeyboardSource samples held actions on render ticks; an instantaneous tap can fall between frames.
    const reloadInput = { pressedAt: Date.now(), releasedAt: null, before: await read(passenger) };
    await passenger.keyboard.down('KeyR');
    try {
      await passenger.waitForTimeout(120);
      await wait(passenger, () => window.__opensaCombat.snapshot().weapon.reloading);
      reloadInput.held = await read(passenger);
    } finally { await passenger.keyboard.up('KeyR'); reloadInput.releasedAt = Date.now(); }
    reloadInput.after = await read(passenger);
    const reloadKeys = reloadInput.after.reloadKeys.filter((event) => event.sequence > (reloadInput.before.reloadKeys.at(-1)?.sequence ?? -1));
    assert.deepEqual(reloadKeys.map((event) => event.type), ['keydown','keyup']);
    assert.ok(reloadKeys.every((event) => event.trusted && event.focused && event.available && !event.hidden),
      'Actual trusted available foreground reload key down/up required');
    assert.ok(reloadKeys[1].at-reloadKeys[0].at>=120, 'Reload must be held across actual render ticks');
    assert.equal(reloadInput.held.combat.weapon.reloading,true);
    result.phases.push({ tag: 'actual-held-reload-input', completed: true, input: reloadInput }); save();
    const reload = await sample('normal-passenger-reload');
    assert.ok(reloadInput.held.combat.weapon.clip < 30,'Retained actual in-progress reload must have partial clip');
    const reloadPublications=reloadInput.after.publications.filter((event)=>event.at>=reloadKeys[0].at&&event.type==='aimSync'&&(event.state.zoomWeaponState>>>6)===3);
    assert.ok(reloadPublications.length>0,'Actual native203 reload publication required');
    const reloadPeers=reload.driver.peer.filter((event)=>event.at>=reloadKeys[0].at&&event.type==='aim'&&event.playerId===result.passengerId&&event.data.CamMode===53&&(event.data.ZoomWepState>>>6)===3);
    assert.ok(reloadPeers.length>0,'Independent native-relayed203 passenger reload required');
    await wait(passenger, () => !window.__opensaCombat.snapshot().weapon.reloading, null, 15000);
    const reloaded = await sample('normal-passenger-reload-complete'); assert.equal(reloaded.passenger.combat.weapon.clip, 30);
    assert.equal(reloaded.passenger.combat.weapon.reserve+reloaded.passenger.combat.weapon.clip,
      reloadInput.before.combat.weapon.reserve+reloadInput.before.combat.weapon.clip,'Real reload must conserve remaining granted ammo');
    result.phases.push({tag:'actual-native203-reload',completed:true,publications:reloadPublications,peer:reloadPeers});
    await release(); result.phases.push({ tag: 'normal-passenger-reload', completed: true });

    await focus(passenger); const exitInput={pressedAt:Date.now(),before:await read(passenger)};
    await passenger.keyboard.down('Enter');
    try { await passenger.waitForTimeout(120); }
    finally { await passenger.keyboard.up('Enter');exitInput.releasedAt=Date.now(); }
    await wait(passenger, () => !window.__opensaMp.enterState().busy, null, 15000);
    const exited = await sample('ordinary-passenger-exit');
    const exitKeys=exited.passenger.reloadKeys.filter((event)=>event.sequence>(exitInput.before.reloadKeys.at(-1)?.sequence??-1));
    assert.deepEqual(exitKeys.map((event)=>[event.code,event.type]),[['Enter','keydown'],['Enter','keyup']]);
    assert.ok(exitKeys.every((event)=>event.trusted&&event.focused&&event.available&&!event.hidden));
    assert.ok(exitKeys[1].at-exitKeys[0].at>=120,'Actual exit key held across render ticks');
    result.phases.push({tag:'actual-held-exit-input',completed:true,input:exitInput,keys:exitKeys});
    assert.notEqual(exited.passenger.combat.passengerCombat.context.kind, 'passenger');
    assert.equal(exited.passenger.twin, null); await screenshot('ordinary-passenger-exit');

    await command(passenger, '/vopass ' + result.driverId); await wait(passenger, () => window.__opensaMp.enterState().seatedRole === 'passenger');
    await wait(passenger, () => window.__opensaCombat.snapshot().passengerCombat?.context.kind === 'passenger');
    const old = (await read(passenger)).combat.passengerCombat.context;
    assert.ok(Number.isInteger(old.vehicleId) && Number.isInteger(old.generation));
    await command(driver, '/pmreuse');
    await wait(passenger, () => !window.__opensaMp.enterState().busy && window.__opensaMp.twin() === null, null, 15000);
    const retired = await sample('destroyed-source-retired'); assert.notEqual(retired.passenger.combat.passengerCombat.context.kind, 'passenger');
    await command(driver, '/vcdriver ' + result.driverId); await command(passenger, '/vopass ' + result.driverId);
    await wait(passenger, () => window.__opensaMp.enterState().seatedRole === 'passenger');
    await wait(passenger, () => window.__opensaCombat.snapshot().passengerCombat?.context.kind === 'passenger');
    const replacement = await sample('replacement-source-seated');
    const current = replacement.passenger.combat.passengerCombat.context;
    assert.ok(current.vehicleId !== old.vehicleId || current.generation !== old.generation, 'Real replacement source identity/generation required');
    assert.equal(replacement.passenger.twin.passenger, true); result.phases.push({ tag: 'exit-and-native-reuse', completed: true });
    assert.ok(distance(baseline.driver.character.position, (await read(driver)).character.position) < 4,
      'This is a bounded stationary/reuse proof; do not claim moving drive-by');
    result.completed = true;
  } catch (error) {
    result.failure = error.stack || String(error); console.error(result.failure); process.exitCode = 1;
    await sample('failure').catch(() => {}); await screenshot('failure').catch(() => {});
  } finally {
    await release();
    if (environment) { await command(driver, '/weather ' + environment.weather).catch(() => {}); await command(driver, '/wtime ' + Math.floor(environment.time / 60) % 24).catch(() => {}); }
    for (const page of [victim, passenger, driver]) {
      await command(page, '/unfreeze').catch(() => {}); await command(page, '/playclear').catch(() => {}); await command(page, '/voclear').catch(() => {});
      await click(page, 'Disconnect').catch(() => {});
    }
    result.sourceHashesAfter = sourceHashes();
    try { assert.deepEqual(result.sourceHashesAfter, result.sourceHashesBefore, 'All original source/test trees, fixture and manifest frozen during gate'); assert.equal(result.errors.length, 0); }
    catch (error) { result.completed = false; result.integrityFailure = error.stack; process.exitCode = 1; }
    clearTimeout(deadline); await browser.close(); result.finishedAt = new Date().toISOString(); save();
    try { oracle(); } catch (error) { result.oracleFailure = error.message; save(); }
  }
})().catch((error) => { result.failure = error.stack || String(error); save(); console.error(result.failure); process.exitCode = 1; });
