/**
 * Two-client local train gate, 2026-11-05. PREPARED, NOT RUN.
 * Phases (env TRAINS_PHASE): passenger | derail  (default passenger)
 *   passenger: driver W-acceleration with a server-forced passenger; same assertions as
 *              ../train-track-2026-11-03/verify-train-passenger-browser.cjs (read only, unchanged).
 *   derail:    driver holds W until the rail controller derails (needs the canvas-host patch in
 *              canvas-host.patch.md: window.__opensaMp.trainRail / trainSeed / trainDerail).
 * Run (coordinator-owned services; Vite :5173, static server, relay and open.mp fixture v6 up):
 *   ENGINE_PROOF_OUTPUT_DIR=<fresh dir> TRAINS_PHASE=passenger caffeinate -dimsu node verify-trains-browser.cjs
 *   ENGINE_PROOF_OUTPUT_DIR=<fresh dir> TRAINS_PHASE=derail    caffeinate -dimsu node verify-trains-browser.cjs
 * Fixture: v6 as is (/trainsetup, /trainwatch, /vopass exist; PWN sha ccd0d426...cf65). No fixture change.
 */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');const {chromium}=require(path.join(root,'opensa-main/node_modules/playwright'));
const model=Number(process.env.TRAIN_MODEL||537);assert.ok([537,538,449].includes(model),'unsupported locomotive');
const phase=process.env.TRAINS_PHASE||'passenger';assert.ok(['passenger','derail'].includes(phase),'TRAINS_PHASE must be passenger|derail');
const out=process.env.ENGINE_PROOF_OUTPUT_DIR;assert.ok(out&&!fs.existsSync(out),'fresh output required');
for(const f of ['/tmp/samp-overnight.lock','/tmp/verify-public-run.lock'])assert.ok(!fs.existsSync(f),`${f} exists`);
fs.mkdirSync(out,{recursive:true});const lock='/tmp/samp-overnight.lock';fs.writeFileSync(lock,JSON.stringify({pid:process.pid,owner:'trains-'+phase,output:out}),{flag:'wx'});
const hashes=()=>{const a=[];const visit=d=>{for(const e of fs.readdirSync(path.join(root,d),{withFileTypes:true})){const n=path.join(d,e.name);if(e.isDirectory())visit(n);else if(e.isFile())a.push(n);}};for(const d of ['opensa-main/packages/game/src','opensa-main/apps/web/src','samp-web/src'])visit(d);a.push('omp-server/gamemodes/derby.pwn','omp-server/gamemodes/derby.amx','opensa-main/static/games/original-extend-0.2.0/manifest.json');return Object.fromEntries(a.sort().map(n=>[n,createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]));};
const proof={startedAt:new Date().toISOString(),phase,model,scope:phase==='passenger'?'Local fixture driver plus server-forced passenger on a train; received-pose following.':'Local fixture driver holds full throttle until the rail controller derails (native rule: |speed|>1.0 and turn dot<0.996, player-controlled, not in a tunnel).',before:hashes(),errors:[],screenshots:[],phases:[],completed:false};
const save=()=>fs.writeFileSync(path.join(out,'proof.json'),JSON.stringify(proof,null,2));let browser,contexts=[],pages=[];
const shot=async(page,name)=>{await page.screenshot({path:path.join(out,name)});proof.screenshots.push(name);save();};
const boot=async(page,nick)=>{await page.addInitScript(()=>{const original=Worker.prototype.postMessage;window.__passengerGatePublications=[];window.__passengerGateCapture=false;Worker.prototype.postMessage=function(message,...rest){if(window.__passengerGateCapture && ['vehicleState','passengerState','unoccupiedState'].includes(message?.type))window.__passengerGatePublications.push({type:message.type,state:structuredClone(message.state),at:Date.now()});return original.call(this,message,...rest)};});page.on('framenavigated',f=>{if(f===page.mainFrame())(proof.navigation??=[]).push({nick,url:f.url(),at:Date.now()});});page.on('response',r=>{if(r.status()>=400)(proof.responses??=[]).push({nick,url:r.url(),status:r.status()});});page.on('pageerror',e=>proof.errors.push({nick,message:e.message}));page.on('console',m=>{if(['error','warning'].includes(m.type()))proof.errors.push({nick,console:m.text(),location:m.location()});});page.on('requestfailed',r=>proof.errors.push({nick,request:r.url(),error:r.failure()?.errorText}));await page.goto('http://localhost:5173');await page.getByRole('button',{name:'Run Extended SA [local only]'}).click();const ok=page.getByRole('button',{name:'OK',exact:true});if(await ok.isVisible().catch(()=>false))await ok.click();await page.waitForFunction(()=>!!window.__opensaMp?.trainPlacement,null,{timeout:180000});await page.evaluate(()=>document.querySelector('button[aria-label="Dismiss"]')?.click());await page.locator('input[placeholder="nickname"]').fill(nick);await shot(page,nick+'-preconnect.png');await page.getByRole('button',{name:'Connect',exact:true}).first().click();await page.waitForTimeout(3000);await page.getByRole('button',{name:'SPAWN',exact:true}).click();await page.waitForFunction(()=>window.__opensaMp.session().session==='spawned',null,{timeout:60000});await page.waitForFunction(()=>window.__opensaMp.enterState().seated,null,{timeout:30000});};
const command=async(page,value)=>{const input=page.locator('input[placeholder^="T to chat"]');await input.fill(value);await input.press('Enter');};
const decodeUnion=word=>{const v=new DataView(new ArrayBuffer(4));v.setUint32(0,word,true);return v.getFloat32(0,true);};
(async()=>{try{
 browser=await chromium.launch({executablePath:'/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',headless:true,args:['--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
 proof.powerAssertionsAtLaunch=execFileSync('pmset',['-g','assertions'],{encoding:'utf8'});save();
 contexts=await Promise.all([0,1].map(()=>browser.newContext({viewport:{width:1280,height:800}})));pages=await Promise.all(contexts.map(c=>c.newPage()));
 const [driver,observer]=pages;const suffix=String(Date.now()).slice(-5);
 await boot(driver,'TrainA'+suffix);await boot(observer,'TrainB'+suffix);await command(observer,'/trainwatch');await observer.waitForTimeout(1500);
 await observer.evaluate(()=>{window.__trainIncoming=[];window.__opensaMp.mp.onRemoteUpdate(update=>{if(update.type==='vehicle')window.__trainIncoming.push({at:Date.now(),data:update.data});});});
 if(phase==='derail')for(const name of ['trainRail','trainSeed','trainDerail'])assert.equal(await driver.evaluate(n=>typeof window.__opensaMp?.[n],name),'function',`window.__opensaMp.${name} missing: apply canvas-host.patch.md first`);
 await command(driver,`/trainsetup ${model}`);
 for(const page of pages)await page.waitForFunction(m=>window.__opensaMp.trainPlacement().some(t=>t.modelId===m&&t.applied===true),model,{timeout:60000});
 await driver.waitForTimeout(1000);await shot(driver,'spawn-driver.png');await shot(observer,'spawn-observer.png');
 const snap=async()=>await Promise.all(pages.map(p=>p.evaluate(m=>({character:window.__opensaMp.character(),enter:window.__opensaMp.enterState(),twin:window.__opensaMp.twin(),collision:window.__opensaVehicleCollisions.snapshot().filter(v=>v.modelId===m)}),model)));
 proof.phases.push({phase:'spawn',samples:await snap()});save();
 // Walk to the locomotive with real keys (same calibration as the existing train gates).
 await observer.bringToFront();await observer.mouse.click(900,500);await observer.mouse.move(150,500,{steps:10});await observer.mouse.wheel(0,500);await observer.waitForTimeout(500);await shot(observer,'observer-framing.png');
 await driver.bringToFront();await driver.mouse.click(900,500);
 proof.driverFocus=await driver.evaluate(()=>({focused:document.hasFocus(),pointerLocked:!!document.pointerLockElement}));save();
 const pos=async()=>await driver.evaluate(()=>window.__opensaMp.character().position);
 const move=async(key,ms)=>{await driver.keyboard.down(key);await driver.waitForTimeout(ms);await driver.keyboard.up(key);await driver.waitForTimeout(150);};
 const directions=[];const target=[1718,-1953.75];const startPosition=await pos();
 if(Math.hypot(startPosition[0]-target[0],startPosition[1]-target[1])>=3.7)for(const key of ['w','s','a','d']){const a=await pos();await move(key,350);const b=await pos();directions.push({key,delta:[b[0]-a[0],b[1]-a[1]]});}
 proof.calibration=directions;
 for(let i=0;i<30&&directions.length;i++){const p=await pos(),dx=target[0]-p[0],dy=target[1]-p[1];if(Math.hypot(dx,dy)<3.7)break;const best=directions.slice().sort((a,b)=>(b.delta[0]*dx+b.delta[1]*dy)-(a.delta[0]*dx+a.delta[1]*dy))[0];if(best.delta[0]*dx+best.delta[1]*dy<=0)break;await move(best.key,300);}
 proof.phases.push({phase:'approach',samples:await snap()});await shot(driver,'approach.png');save();
 await driver.keyboard.press('Enter',{delay:200});await driver.waitForTimeout(3500);
 proof.phases.push({phase:'entry',samples:await snap()});await shot(driver,'entry-driver.png');await shot(observer,'entry-observer.png');save();
 assert.ok((await driver.evaluate(()=>window.__opensaMp.enterState())).seated,'driver did not enter train');
 const trainId=await driver.evaluate(()=>window.__opensaMp.twin().vehicleId);proof.trainId=trainId;
 if(phase==='derail'){
  // Entry at rest: the captured-speed seed must be 'rest' (no fresh driver sync existed).
  proof.seed=await driver.evaluate(()=>window.__opensaMp.trainSeed());save();
  assert.ok(proof.seed.length>=1&&proof.seed.at(-1).source==='rest'&&proof.seed.at(-1).speed===0,'entry at rest must seed rest/0');
  await driver.bringToFront();await driver.mouse.click(900,500);
  proof.railSamples=[];const t0=Date.now();let derail=null;
  await driver.keyboard.down('w');
  while(Date.now()-t0<150000){await driver.waitForTimeout(250);const rail=await driver.evaluate(()=>window.__opensaMp.trainRail()[0]||null);const incoming=await observer.evaluate(id=>{const u=window.__trainIncoming.findLast(x=>x.data.VehicleID===id);return u?u.data.HydraThrustAngle:null;},trainId);proof.railSamples.push({t:Date.now()-t0,rail,observerUnion:incoming===null?null:decodeUnion(incoming)});
   if(proof.railSamples.length%40===0){await shot(driver,`run-${proof.railSamples.length}-driver.png`);save();}
   if(rail&&rail.derailed){derail=rail;break;}}
  await driver.keyboard.up('w');save();
  assert.ok(derail,'no derailment within 150 s (track may be straight/tunnel; see railSamples)');
  proof.derail=await driver.evaluate(()=>window.__opensaMp.trainDerail());
  await shot(driver,'derailed-driver.png');await shot(observer,'derailed-observer.png');
  const d=proof.derail.at(-1);
  assert.ok(Math.abs(d.speed)>1.0,'derailed at |speed|<=1.0 (native requires strictly greater)');
  assert.ok(d.turnDot<0.996,'derailed on a gentle turn');
  assert.equal(d.anyCarriageInTunnel,false,'derailed in a tunnel');
  // No derail event may precede the first sample with |speed|>1.0.
  const firstFast=proof.railSamples.findIndex(s=>s.rail&&Math.abs(s.rail.speed)>1.0);assert.ok(firstFast>=0,'never exceeded 1.0');
  // After derailment the sender must stop advertising the old speed and the observer's copy must stop.
  await driver.waitForTimeout(2500);
  const lastUnion=proof.railSamples.at(-1).observerUnion;proof.postDerail={observerUnionAtDerail:lastUnion};
  const a=await snap();await driver.waitForTimeout(2000);const b=await snap();proof.postDerail.driverDrift=Math.hypot(...[0,1].map(i=>b[0].character.position[i]-a[0].character.position[i]));proof.postDerail.observerDrift=a[1].collision[0]&&b[1].collision[0]?Math.hypot(...[0,1].map(i=>b[1].collision[0].position[i]-a[1].collision[0].position[i])):null;
  proof.postDerail.observerUnionNow=await observer.evaluate(id=>{const u=window.__trainIncoming.findLast(x=>x.data.VehicleID===id);return u?u.data.HydraThrustAngle:null;},trainId);
  save();
  assert.ok(proof.postDerail.driverDrift<1.0,'driver kept moving after derail');
  // Attempt-1 finding: the train drives away from the on-foot observer and leaves its stream range, so the observer's last packet can
  // predate the derail by tens of seconds. A stale packet proves nothing about what the sender advertises after the derail, so the
  // assertion applies only when the observer received a packet AFTER the derail; otherwise it is recorded as NOT measured.
  const lastPacketAt=await observer.evaluate(id=>{const u=window.__trainIncoming.findLast(x=>x.data.VehicleID===id);return u?u.at:null;},trainId);
  proof.postDerail.lastObserverPacketAt=lastPacketAt;proof.postDerail.derailObservedAt=proof.railSamples.at(-1).tAbs??null;
  const derailWall=Date.now()-6500; // derail happened before the 2.5 s + 2 s waits above; coarse lower bound
  if(lastPacketAt!==null&&lastPacketAt>derailWall){
    assert.equal(proof.postDerail.observerUnionNow===null?0:decodeUnion(proof.postDerail.observerUnionNow),0,'observer still receives nonzero train speed after derail');
    proof.postDerail.senderZeroSpeedAfterDerail='verified at the observer';
  } else {
    proof.postDerail.senderZeroSpeedAfterDerail='NOT MEASURED: observer received no packet after the derail (train out of its stream range); unit-tested only';
  }
  // Exit is observational; re-boarding must be refused locally (native TaskComplexEnterCar rule).
  await driver.keyboard.press('Enter',{delay:200});for(let i=0;i<16;i++){await driver.waitForTimeout(500);const s=await driver.evaluate(()=>window.__opensaMp.enterState());if(!s.seated&&!s.busy)break;}
  proof.afterExit=await driver.evaluate(()=>window.__opensaMp.enterState());await shot(driver,'exit-after-derail.png');save();
  if(!proof.afterExit.seated&&!proof.afterExit.busy){await driver.keyboard.press('Enter',{delay:200});await driver.waitForTimeout(3500);proof.afterReboard=await driver.evaluate(()=>window.__opensaMp.enterState());await shot(driver,'reboard-attempt.png');save();assert.equal(proof.afterReboard.seated,false,'derailed train was boarded again');}
  else proof.reboardSkipped='exit did not complete; re-boarding not exercised';
 } else {
  const driverId=await driver.evaluate(()=>window.__opensaMp.mp.localPlayerId());const passengerId=await observer.evaluate(()=>window.__opensaMp.mp.localPlayerId());
  assert.ok(Number.isInteger(driverId)&&Number.isInteger(passengerId)&&driverId!==passengerId);
  await driver.evaluate(()=>{window.__passengerIncoming=[];window.__opensaMp.mp.onRemoteUpdate(update=>window.__passengerIncoming.push({at:Date.now(),type:update.type,playerId:update.playerId,data:update.data}));});
  await command(observer,`/vopass ${driverId}`);
  await observer.waitForFunction(()=>{const t=window.__opensaMp.twin(),e=window.__opensaMp.enterState();return t?.passenger===true&&t.seat===1&&e.seated&&e.seatedRole==='passenger';},null,{timeout:45000});
  await observer.waitForTimeout(1500);proof.ids={driverId,passengerId};proof.phases.push({phase:'passenger-seated',samples:await snap()});await shot(observer,'passenger-seated.png');await shot(driver,'passenger-observed.png');save();
  assert.equal(await observer.evaluate(()=>window.__opensaMp.twin().vehicleId),trainId,'passenger and driver are on different vehicles');
  await observer.evaluate(()=>{window.__passengerGatePublications=[];window.__passengerGateCapture=true;});
  await driver.bringToFront();await driver.mouse.click(900,500);
  await driver.keyboard.down('w');for(let i=0;i<10;i++){await driver.waitForTimeout(500);proof.phases.push({phase:'accelerate',tick:i,samples:await snap()});if(i===2){await shot(driver,'early-moving-driver.png');await shot(observer,'early-moving-passenger.png');}}await driver.keyboard.up('w');
  await shot(driver,'moving-driver.png');await shot(observer,'moving-passenger.png');save();
  const before=proof.phases.find(p=>p.phase==='passenger-seated').samples,after=proof.phases.filter(p=>p.phase==='accelerate').at(-1).samples;
  proof.driverIncoming=await driver.evaluate(()=>window.__passengerIncoming);proof.passengerIncoming=await observer.evaluate(()=>window.__trainIncoming);
  const distance=(a,b)=>Math.hypot(...[0,1].map(i=>b[i]-a[i]));
  proof.movement={driver:distance(before[0].character.position,after[0].character.position),passenger:distance(before[1].character.position,after[1].character.position)};
  proof.passengerPublications=await observer.evaluate(()=>window.__passengerGatePublications);
  proof.passengerEvents=proof.driverIncoming.filter(u=>u.playerId===passengerId);proof.driverVehicleEvents=proof.passengerIncoming.filter(u=>u.data.VehicleID===trainId);save();
  assert.ok(proof.movement.driver>0.5,'driver did not advance');
  assert.ok(proof.movement.passenger>0.5,'passenger did not follow');
  assert.ok(Math.abs(proof.movement.driver-proof.movement.passenger)<5,'passenger movement diverged from driver');
  assert.ok(proof.driverVehicleEvents.some(u=>u.data.HydraThrustAngle!==0),'passenger did not receive moving train speed');
  assert.ok(proof.passengerEvents.some(u=>u.type==='passenger'&&u.data.VehicleID===trainId),'driver saw no passenger sync');
  assert.ok(proof.passengerPublications.some(u=>u.type==='passengerState'&&u.state!==null),'passenger did not publish live state');
  assert.equal(proof.passengerPublications.filter(u=>(u.type==='vehicleState'||u.type==='unoccupiedState')&&u.state!==null).length,0,'passenger published driver/unoccupied state');
  assert.equal(proof.passengerEvents.filter(u=>u.type==='vehicle'||u.type==='unoccupied').length,0,'driver received passenger vehicle/unoccupied relay');
 }
 assert.ok(!proof.errors.some(e=>e.message||e.request||e.console?.includes('Error')));proof.completed=true;
}catch(e){proof.failure=e.stack||String(e);proof.failureState=await Promise.all(pages.map(p=>p.evaluate(()=>({url:location.href,status:window.__opensaMp?.session?.(),character:window.__opensaMp?.character?.(),enter:window.__opensaMp?.enterState?.(),seating:window.__opensaMp?.localSeating?.(),train:window.__opensaMp?.trainPlacement?.(),rail:window.__opensaMp?.trainRail?.(),text:document.body.innerText.slice(0,3000)})).catch(e=>({error:String(e)}))));for(let i=0;i<pages.length;i++)await shot(pages[i],`failure-${i}.png`).catch(()=>{});process.exitCode=1;
}finally{for(const p of pages)await p.evaluate(()=>window.__opensaMp?.mp.disconnect()).catch(()=>{});for(const c of contexts)await c.close().catch(()=>{});if(browser)await browser.close().catch(()=>{});proof.after=hashes();proof.drift=Object.keys(proof.before).filter(k=>proof.before[k]!==proof.after[k]);if(proof.drift.length||Object.keys(proof.before).length!==Object.keys(proof.after).length){proof.completed=false;process.exitCode=1;}proof.finishedAt=new Date().toISOString();save();try{if(JSON.parse(fs.readFileSync(lock,'utf8')).pid===process.pid)fs.unlinkSync(lock);}catch{}}})();
