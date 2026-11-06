"use strict";
const assert=require('node:assert/strict');
const {describe,it}=require('node:test');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const {transitionAim,peerDelta,combatDelta,MOTION,clock,calibrateClocks,assertW,assertCoast,assertShotCapture,assertNativeCoast,coastExposurePlan,assertLiveExposureFire,windowCorridorStations,assertWindowPlacement,assertNumericAck,coastWindowInterval,needsExposureRefinement,assertWalkStep,carSettled}=require('./moving-driveby-predicates.cjs');
const foreground={available:true,focused:true,hidden:false};
const stamp=(epoch)=>({epoch,perf:epoch-1000,timeOrigin:1000,wallMs:epoch});
const frame=(epoch,y)=>({...stamp(epoch),input:foreground,active:{vehicleId:10,passenger:false,seated:true,authoredCollision:true,externallyDriven:false,
 position:[0,y,1],velocity:[0,.7,0],groundedWheels:4}});
const coast=()=>({frames:[frame(1000,0),frame(1100,.07),frame(1150,.105),frame(1200,.14)],startEpoch:999,focusEpoch:1099,endEpoch:1201,vehicleId:10});
const keys=()=>[...['keydown','keyup'].map((type,i)=>({...stamp(1000+i*200),type,code:'KeyW',trusted:true,input:foreground}))];
const shotCapture=()=>({...stamp(1200),finishedEpoch:1201,driverId:1,input:foreground,
 fireInput:{...stamp(1199),type:'pointerdown',button:0,buttons:3,pointerType:'mouse',targetTag:'CANVAS',trusted:false,input:foreground},
 aimInput:{...stamp(1150),type:'pointerdown',button:2,buttons:2,pointerType:'mouse',targetTag:'CANVAS',trusted:false,input:foreground},
 shot:{weapon:29,hitType:1,hitId:3,origin:{x:0,y:0,z:1},hitPos:{x:0,y:4,z:1}},
 combat:{controlsEnabled:true,shots:[{at:1200}],passengerCombat:{context:{kind:'passenger',vehicleId:10,seat:1,origin:[0,0,1],direction:[0,1,0]},eligible:true,
 muzzlePose:{origin:[0,0,1],direction:[0,1,0]},visual:{clip:'Gang_DrivebyRHS',time:.26669999957084656}}},
 carrying:{vehicleId:10,status:'ready',authored:true,claimed:true,enabled:false,body:8,twinBody:9},
 physicalVehicle:{vehicleId:10,passenger:true,seated:true,authoredCollision:true,body:9,position:[0,0,1]},
 latestVehicle:{epoch:1180,type:'vehicle',playerId:1,data:{VehicleID:10,Position:{x:0,y:0,z:1},Velocity:{x:0,y:.014,z:0}}},latestVictim:{epoch:1180,type:'foot',playerId:3},
 peerRoot:[0,4,1],targetMeshes:[{uuid:'actual-skinned-target',effectiveVisible:true,vertices:3,bones:1}],zones:[{center:[0,4,1],radius:.2,boneId:3,bodypart:3}],world:null,backward:{body:9},carryingQueries:[]});
const line=(tag,y,updates,keys=0,velocity='.014',ud=0)=>`[pmcheck] player=1 tag=${tag} state=2 vehicle=10 seat=0 interior=0 pos=0,${y},1 car=0,${y},1 quat=1,0,0,0 velocity=0,${velocity},0 keys=${keys} ud=${ud} lr=0 updates=${updates},0,0 health=100 armour=0 aimMode=4 weapon=0 ammo=0`;
// The in-pulse received-sync row carries the real W-pulse upDown=-128; only post-release
// rows (keys=0) are required to settle back to zero accelerate axes.
const native=()=>[line('md-start-case',0,1),line('received-sync',.07,11,8,'.014',-128),'[vcshot] player=2 weapon=29 type=1 hit=3 offset=0,0,0',line('received-sync',.2,21),line('md-end-case',.3,25)].join('\n');
const nativeOptions={tag:'case',driverId:1,passengerId:2,vehicleId:10};
// 2026-10-22 in-coast live-exposure shapes: a clocked exposed geometry witness plus the canvas
// fire chord that must ride it promptly (see coastExposurePlan/assertLiveExposureFire).
const windowZones=()=>[{center:[0,4,1],radius:.2,boneId:3,bodypart:3}];
const windowBase={origin:[0,0,1],direction:[0,1,0],zones:windowZones(),axis:[1,0,0]};
const liveWitness=(epoch=1150)=>({...stamp(epoch),decision:{exposed:true,reason:'exposed'}});
const liveFire=(epoch=1180)=>({...stamp(epoch),type:'pointerdown',button:0,buttons:3,pointerType:'mouse',targetTag:'CANVAS',trusted:false,input:foreground});
const liveCoast={minSpeed:.7,lastAgeMs:40};
// 2026-10-22 revision 4 (attempt-5 postmortem): exact oracle ack shapes. derby.pwn renders float32
// GetVehiclePos/ZAngle round-trips with %.5f, so the authored z=12.9 acknowledges as 12.89999.
const roadAckLog='[2026-10-23T05:18:51+0000] [Info] [vproad] player=2 vehicle=1 pos=2443.00000,-1660.00000,12.89999 angle=90.00000';
const headingAckLog='[2026-10-23T05:18:41+0000] [Info] [vpcheck] player=2 tag=clear-road-heading180 vehicle=1 model=424 engine=-1 lights=-1 alarm=-1 doors=-1 bonnet=-1 boot=-1 objective=-1 state=1 seat=-1';
const roadAckSegments=(z=12.9,player=2)=>['[vproad] player=',player,' vehicle=',1,' pos=',2443,',',-1660,',',z,' angle=',90];
const headingAckSegments=(tag='clear-road-heading180')=>['[vpcheck] player=',2,' tag=',tag,' vehicle=',1,' '];
describe('moving coast offline negative predicates (not live acceptance)',()=>{
 it('rejects inconsistent/nonfinite page clocks',()=>{for(const patch of [{epoch:NaN},{timeOrigin:0},{wallMs:1230}])assert.throws(()=>clock({...stamp(1200),...patch}));});
 it('calibrates a shared offset but rejects missing, unstable or different context clocks',()=>{
  const groups=()=>Array.from({length:3},()=>Array.from({length:5},()=>({epoch:1000,wallMs:1008})));
  assert.equal(calibrateClocks(groups()),8);clock({...stamp(1200),wallMs:1208,clockOffset:8});
  assert.throws(()=>clock({...stamp(1200),wallMs:1214,clockOffset:8}));
  assert.throws(()=>calibrateClocks(groups().slice(1)));
  const unstable=groups();unstable[0][0].wallMs=1011;assert.throws(()=>calibrateClocks(unstable));
  const different=groups();different[1].forEach((r)=>r.wallMs=1011);assert.throws(()=>calibrateClocks(different));
  const bad=groups();bad[2][0].wallMs=NaN;assert.throws(()=>calibrateClocks(bad));
 });
 it('rejects no trusted W input, held background W and no physical release',()=>{
  for(const rows of [[],[keys()[0]],keys().map(k=>({...k,trusted:false})),keys().map(k=>({...k,input:{...foreground,focused:false}}))])
   assert.throws(()=>assertW(rows,{downAfter:999,upBefore:1201}));
 });
 it('rejects too-short and unlimited driver acceleration',()=>{for(const duration of [1,600]){const rows=keys();Object.assign(rows[1],stamp(1000+duration));assert.throws(()=>assertW(rows,{downAfter:999,upBefore:2000}));}});
 it('rejects frozen background driver frames even with a nonzero cached velocity',()=>{const value=coast();value.frames=value.frames.map(r=>({...r,active:{...r.active,position:[0,0,1]}}));assert.throws(()=>assertCoast(value));});
 it('rejects missing post-focus frames and stale body snapshots',()=>{for(const patch of [{frames:coast().frames.slice(0,2)},{endEpoch:1500}])assert.throws(()=>assertCoast({...coast(),...patch}));});
 it('rejects gaps in actual driver frames and rewound/nonincreasing clocks',()=>{for(const epochs of [[1100,1140,1140],[1001,1140,1200]]){const value=coast();value.focusEpoch=1000;value.frames=epochs.map((e,i)=>frame(e,.1*i));assert.throws(()=>assertCoast(value));}});
 it('rejects driver losing seat/identity/collision/authority/support',()=>{for(const patch of [{vehicleId:11},{passenger:true},{seated:false},{authoredCollision:false},{externallyDriven:true},{groundedWheels:0}]){const value=coast();value.frames[2].active={...value.frames[2].active,...patch};assert.throws(()=>assertCoast(value));}});
 it('rejects stopped coast, excessive speed and long displacement',()=>{for(const patch of [{velocity:[0,0,0]},{velocity:[0,4,0]},{position:[0,4,1]}]){const value=coast();value.frames[2].active={...value.frames[2].active,...patch};assert.throws(()=>assertCoast(value));}});
 it('rejects missing/throwing same-stack shot witness',()=>{for(const value of [null,{...shotCapture(),error:'getter failed'}])assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));});
 it('rejects hidden/unfocused/disabled passenger at actual publication',()=>{for(const patch of [{focused:false},{hidden:true},{available:false}]){const value=shotCapture();Object.assign(value.input={...value.input},patch);assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));}});
 it('rejects non-chord/blurred/missing canvas mouse input and invisible/missing actual skinned target',()=>{for(const modify of [
   v=>v.fireInput.buttons=0, // default synthetic mask reconciles to no gesture
   v=>v.fireInput.targetTag='BODY', // page.mouse-style overlay target, not the canvas
   v=>v.fireInput.pointerType='touch',
   v=>v.fireInput.button=2,
   v=>v.aimInput.buttons=3, // aim down must publish the RMB-only mask, not the fire chord
   v=>v.aimInput=null,v=>v.fireInput.input={...foreground,focused:false},
   v=>v.targetMeshes=[],v=>v.targetMeshes[0].effectiveVisible=false,v=>v.targetMeshes[0].vertices=0,v=>v.targetMeshes[0].bones=0]){const value=shotCapture();modify(value);assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));}});
 it('rejects slow capture and delayed/rewound actual shot wall clock',()=>{for(const patch of [{finishedEpoch:1230},{wallMs:1230},{wallMs:1190}])assert.throws(()=>assertShotCapture({...shotCapture(),...patch},{victimId:3,vehicleId:10}));});
 it('rejects wrong seat, unavailable current pose and fabricated clip/frame',()=>{for(const modify of [v=>v.combat.passengerCombat.context.seat=0,v=>v.combat.passengerCombat.muzzlePose=null,v=>v.combat.passengerCombat.visual.time=0,v=>v.combat.passengerCombat.visual.clip='idle',v=>v.combat.controlsEnabled=false]){const value=shotCapture();modify(value);assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));}});
 it('rejects stale or unrelated relayed200/207 source poses',()=>{for(const key of ['latestVehicle','latestVictim'])for(const patch of [{epoch:900},{epoch:1300},{playerId:7}]){const value=shotCapture();Object.assign(value[key],patch);assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));}});
 it('rejects native-relayed zero velocity and stale passenger car pose',()=>{for(const modify of [v=>v.latestVehicle.data.Velocity={x:0,y:0,z:0},v=>v.physicalVehicle.position=[0,1,1]]){const value=shotCapture();modify(value);assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));}});
 it('rejects old geometry substituted after the car/barrel moved',()=>{for(const modify of [v=>v.combat.passengerCombat.context.origin=[0,.1,1],v=>v.combat.passengerCombat.muzzlePose.origin=[0,.1,1],v=>v.combat.passengerCombat.muzzlePose.direction=[1,0,0],v=>v.shot.hitPos={x:4,y:0,z:1}]){const value=shotCapture();modify(value);assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));}});
 it('rejects missing HAnim or retired/disabled/substituted carrying COL',()=>{for(const modify of [v=>v.zones=[],v=>v.zones[0].boneId=null,v=>v.backward=null,v=>v.physicalVehicle.body=8,v=>v.carrying.authored=false]){const value=shotCapture();modify(value);assert.throws(()=>assertShotCapture(value,{victimId:3,vehicleId:10}));}});
 it('never treats a current real car/world solid before HAnim as an exposed moving ped',()=>{for(const body of [9,99]){const value=shotCapture();value.world={body,toi:2};assert.equal(assertShotCapture(value,{victimId:3,vehicleId:10}).decision.exposed,false);}});
 it('rejects missing native callback or received moving200 before/after it',()=>{for(const logs of [native().replace('[vcshot]','[missing]'),native().split('\n').filter(l=>!l.includes('updates=11')).join('\n'),native().split('\n').map(l=>l.includes('updates=21')?l.replace('velocity=0,.014,0','velocity=0,0,0'):l).join('\n')])assert.throws(()=>assertNativeCoast(logs,nativeOptions));});
 it('rejects native wrong owner/seat or passenger authority and stale counters',()=>{for(const [from,to] of [['state=2','state=3'],['seat=0','seat=1'],['vehicle=10','vehicle=11'],['updates=21,0,0','updates=11,0,0'],['updates=21,0,0','updates=21,1,0']])assert.throws(()=>assertNativeCoast(native().replaceAll(from,to),nativeOptions));});
 it('rejects native retained accelerate after W release and motionless native car',()=>{for(const logs of [
   native().replace('keys=0 ud=0 lr=0 updates=21','keys=8 ud=0 lr=0 updates=21'),
   native().replace('keys=0 ud=0 lr=0 updates=21','keys=0 ud=-128 lr=0 updates=21'), // ud stuck after release
   native().replace('car=0,0.2,1','car=0,0.07,1')])assert.throws(()=>assertNativeCoast(logs,nativeOptions));});
 it('rejects steer axes on any driver row, including inside the real W pulse',()=>{for(const logs of [
   native().replace('keys=8 ud=-128 lr=0 updates=11','keys=8 ud=-128 lr=127 updates=11'),
   native().replace('keys=0 ud=0 lr=0 updates=21','keys=0 ud=0 lr=127 updates=21')])assert.throws(()=>assertNativeCoast(logs,nativeOptions));});
 it('rejects invalid travel axes, unanchored windows, oversized walks and too-narrow sweep intervals',()=>{
  for(const patch of [{axis:[2,0,0]},{axis:[0,0,1]},{axis:[0,1,0]}, // non-unit, vertical, parallel to the barrel
   {zones:[{center:[4,0,1],radius:.2,boneId:3,bodypart:3}]}, // no rest exposure to anchor the window
   {zones:[{center:[0,4,1],radius:.05,boneId:3,bodypart:3}]}, // narrower than the poll/fire budget
   {openTravel:1.9}]) // walk beyond the bounded placement budget
   assert.throws(()=>coastExposurePlan({...windowBase,...patch}));
 });
 it('rejects searched window placements outside the measured poll-timing band or with an uncleared corridor',()=>{
  // 2026-10-22 revision 3: attempt-3 measured the first pollable read near 0.866 m of travel and
  // attempt-4 capped the collider-clear walk at ~.40 m (openTravel <~ .32) — a placement must sit
  // inside [.55,.90] AND have every corridor capsule station swept clear, or the candidate fails.
  const searched={openTravel:MOTION.windowOpenTravel,walk:.88,width:.24,stationsTotal:3,stationsCleared:3};
  for(const patch of [{openTravel:.4},{openTravel:.95},{walk:0},{walk:1.3},{width:.1},
   {stationsCleared:2},{stationsTotal:0},{stationsTotal:3,stationsCleared:2.5}])
   assert.throws(()=>assertWindowPlacement({...searched,...patch}));
 });
 it('rejects fixture acknowledgments outside the numeric epsilon, inexact non-numeric fields and missing acks',()=>{
  // 2026-10-22 revision 4: an ack expectation must tolerate the %.5f float32 rendering
  // (12.89999 vs 12.9) but never a genuinely different number (12.5, or just past epsilon at
  // 12.8998), never an identity drift (player 3 vs 2) and never an inexact non-numeric field.
  assert.throws(()=>assertNumericAck(roadAckLog,roadAckSegments(12.5)),
   /acknowledged numeric values \[2,1,2443,-1660,12\.89999,90\] differ from expected \[2,1,2443,-1660,12\.5,90\]/);
  for(const segments of [roadAckSegments(12.8998),roadAckSegments(2443.2),roadAckSegments(12.9,3),
   headingAckSegments('clear-road-heading90'),headingAckSegments('road-south-heading180')])
   assert.throws(()=>assertNumericAck(roadAckLog+'\n'+headingAckLog,segments));
  assert.throws(()=>assertNumericAck(roadAckLog,headingAckSegments())); // ack line absent from this log
  assert.throws(()=>assertNumericAck('',roadAckSegments())); // empty oracle log
 });
 it('rejects fires that precede or lag the live exposure witness or ride a stopped/stale coast',()=>{
  for(const value of [{...liveWitness(),decision:{exposed:false}},{...liveWitness(),decision:null},{...liveWitness(),wallMs:1300}])
   assert.throws(()=>assertLiveExposureFire({witness:value,fire:liveFire(),capture:shotCapture(),coast:liveCoast}));
  for(const patch of [{epoch:1149},{epoch:1350},{button:2},{buttons:2},{input:{...foreground,focused:false}}])
   assert.throws(()=>assertLiveExposureFire({witness:liveWitness(),fire:{...liveFire(),...patch},capture:shotCapture(),coast:liveCoast}));
  assert.throws(()=>assertLiveExposureFire({witness:liveWitness(),fire:liveFire(),capture:shotCapture(),coast:{minSpeed:.1,lastAgeMs:40}}));
  assert.throws(()=>assertLiveExposureFire({witness:liveWitness(),fire:liveFire(),capture:shotCapture(),coast:{minSpeed:.7,lastAgeMs:300}}));
  const latePublication={...shotCapture(),epoch:1801,perf:801,wallMs:1801};
  assert.throws(()=>assertLiveExposureFire({witness:liveWitness(),fire:liveFire(),capture:latePublication,coast:liveCoast}));
 });
});
describe('moving coast offline positive shapes (not live acceptance)',()=>{
 it('accepts one foreground trusted bounded W pulse followed by ordinary release',()=>assert.equal(assertW(keys(),{downAfter:999,upBefore:1201}).held,200));
 it('accepts progressing post-focus actual driver physics and retains precise freshness',()=>{const value=assertCoast(coast());assert.equal(value.frames,3);assert.ok(value.travel>.035);assert.equal(value.lastAgeMs,1);});
 it('accepts current same-stack actual206/authored muzzle/current HAnim geometry',()=>{const value=assertShotCapture(shotCapture(),{victimId:3,vehicleId:10});assert.equal(value.decision.exposed,true);assert.equal(value.captureMs,1);assert.equal(value.shotAgeMs,0);});
 it('keeps actual ordinary spread misses separate and never accepts them as a moving ped',()=>{const value=shotCapture();value.zones[0].center=[1,4,1];const actual=assertShotCapture(value,{victimId:3,vehicleId:10});assert.equal(actual.decision.reason,'no-ped');assert.equal(actual.decision.exposed,false);});
 it('accepts received native moving driver200 bracketing actual206, including in-pulse ud=-128 rows',()=>{const value=assertNativeCoast(native(),nativeOptions);assert.equal(value.after.driverUpdates,21);assert.equal(value.nativeVelocityScale,50);});
 it('places the proven exposure interval to open mid-coast along the travel axis',()=>{const plan=coastExposurePlan(windowBase);
  assert.ok(Math.abs(plan.lo+.2)<=.011&&Math.abs(plan.hi-.2)<=.011,'Contiguous sweep interval around the anchored rest exposure');
  assert.ok(Math.abs(plan.width-.4)<=.021,'Interval width matches the actual zone diameter');
  assert.ok(Math.abs(plan.walk-(MOTION.windowOpenTravel+.2))<=.011,'Victim walk opens the window at the target coast travel');
 });
 it('accepts a prompt in-coast fire riding a live exposed witness while the coast still moves',()=>{
  assertLiveExposureFire({witness:liveWitness(1150),fire:liveFire(1180),capture:shotCapture(),coast:liveCoast});
 });
 it('enumerates corridor probe stations covering the whole window walk with the walked goal last',()=>{
  assert.deepEqual(windowCorridorStations(.88),[.35,.7,.88]); // attempt-4's walk would need [preview, mid, goal]
  assert.deepEqual(windowCorridorStations(.48),[.35,.48]);
  assert.deepEqual(windowCorridorStations(1.05),[.35,.7,1.05]);
  assert.deepEqual(windowCorridorStations(.2),[.2]); // shorter than one cadence step: goal only
  assert.deepEqual(windowCorridorStations(.7),[.35,.7]); // exactly divisible: no duplicate goal
  for(const invalid of [0,-.1,NaN,Infinity]) assert.throws(()=>windowCorridorStations(invalid));
 });
 it('accepts a searched placement whose whole corridor was swept clear inside the measured timing band',()=>{
  assert.equal(assertWindowPlacement({openTravel:MOTION.windowOpenTravel,walk:.88,width:.24,stationsTotal:3,stationsCleared:3}),true);
  assert.equal(assertWindowPlacement({openTravel:.55,walk:.63,width:.24,stationsTotal:2,stationsCleared:2}),true);
  assert.equal(assertWindowPlacement({openTravel:.90,walk:.98,width:.24,stationsTotal:3,stationsCleared:3}),true);
 });
 it('accepts fixture acknowledgments whose %.5f float32 renderings sit inside the numeric epsilon',()=>{
  // The exact attempt-5 oracle line that died as a string literal: authored z=12.9 acknowledges
  // as 12.89999 (float32 round-trip under %.5f) and must verify numerically; exact renderings
  // and values just inside the epsilon verify too, and non-numeric fields stay exact matches.
  const road=assertNumericAck(roadAckLog,roadAckSegments());
  assert.equal(road.numbers[4].parsed,12.89999);assert.equal(road.numbers[4].expected,12.9);
  assert.ok(assertNumericAck(roadAckLog.replace('12.89999','12.90000'),roadAckSegments()));
  assert.ok(assertNumericAck(roadAckLog,roadAckSegments(12.8999))); // 9e-5 <= epsilon 1e-4
  const heading=assertNumericAck(headingAckLog,headingAckSegments());
  assert.deepEqual(heading.numbers,[{expected:2,parsed:2},{expected:1,parsed:1}]);
 });
});
// Execute the exact staged init observer in a sandbox; no Chromium, socket, game or worker is started.
function observer(hooks={}) {
 const source=fs.readFileSync(path.join(__dirname,'verify-moving-passenger-driveby-browser.cjs'),'utf8');
 const begin=source.indexOf('await page.addInitScript(() => {')+'await page.addInitScript('.length;
 const end=source.indexOf('\n    });\n    await page.goto',begin);
 const init='('+source.slice(begin,end)+'\n    })';
 const calls=[],listeners={};let now=200;
 function Worker(){};Worker.prototype.postMessage=function(...args){calls.push({receiver:this,args});return 'original-result';};
 const context={Worker,structuredClone,Date:{now:()=>1200},performance:{timeOrigin:1000,now:()=>now+=.1},requestAnimationFrame:()=>0,
  document:{hidden:false,hasFocus:()=>true,addEventListener:(type,fn)=>{listeners[type]=fn;}},window:null};context.window=context;
 Object.assign(context,{__opensaMp:{inputAvailable:()=>true,mp:{vehiclesOf:()=>new Map([[10,{Position:{x:0,y:0,z:1}}]])},raycast:()=>null},
  __opensaCombat:{snapshot:()=>shotCapture().combat},__opensaVehicleCollisions:{snapshot:()=>[shotCapture().carrying]},__opensaVehicles:{snapshot:()=>({active:shotCapture().physicalVehicle})},
  __opensaPlayerAttachments:{playerRootOf:()=>null}},hooks);
 vm.runInNewContext(init+'()',context);
 context.__mdTracing=true;context.__mdConfig={victimId:3,vehicleId:10,driverId:1};
 return {context,calls,worker:new Worker()};
}
describe('exact prepared passive Worker observer delegation',()=>{
 it('preserves original receiver, exact message identity/bytes, transfer arguments and return value',()=>{
  const {context,calls,worker}=observer();const message={type:'bulletSync',shot:shotCapture().shot,inputRevision:7},extra={transfer:[]};const before=JSON.stringify(message);
  assert.equal(worker.postMessage(message,extra),'original-result');assert.equal(calls.length,1);assert.equal(calls[0].receiver,worker);assert.equal(calls[0].args[0],message);assert.equal(calls[0].args[1],extra);assert.equal(JSON.stringify(message),before);
  assert.equal(context.__mdShots.length,1);assert.equal(context.__mdShots[0].shot.hitId,3);
 });
 it('preserves exact delegation and failed diagnostics when a read-only getter throws',()=>{
  const {context,calls,worker}=observer({__opensaCombat:{snapshot:()=>{throw Error('read failed');}}});const message={type:'bulletSync',shot:shotCapture().shot};
  worker.postMessage(message);assert.equal(calls[0].args[0],message);assert.match(context.__mdShots[0].error,/read failed/);
 });
 it('does not create shot evidence for unrelated/null retirements or tracing disabled',()=>{
  const {context,calls,worker}=observer();worker.postMessage({type:'vehicleState',state:null});context.__mdTracing=false;worker.postMessage({type:'bulletSync',shot:shotCapture().shot});assert.equal(context.__mdShots.length,0);assert.equal(calls.length,2);
 });
});


describe('peer ring cursor',()=>{
  const snapshot=(first,last)=>({peerCursor:last,peer:Array.from({length:last-first+1},(_,i)=>({seq:first+i,type:'event'}))});
  it('returns only post-boundary events when the full ring wraps',()=>{
    const before=snapshot(1,12000),after=snapshot(3,12002);
    assert.deepEqual(peerDelta(before,after).map(row=>row.seq),[12001,12002]);
  });
  it('does not admit a matching event before the boundary',()=>{
    const before=snapshot(1,3),after=snapshot(2,4);
    after.peer[1].type='incomingBullet';
    assert.equal(peerDelta(before,after).filter(row=>row.type==='incomingBullet').length,0);
  });
  it('rejects an evicted post-boundary event',()=>assert.throws(()=>peerDelta(snapshot(1,3),snapshot(5,7)),/evicted/));
  it('rejects missing, duplicate, skipped, malformed or reversed sequences',()=>{
    for(const after of [
      {peerCursor:4,peer:[{seq:2},{seq:2},{seq:4}]},
      {peerCursor:4,peer:[{seq:2},{seq:4}]},
      {peerCursor:4,peer:[{seq:2},{seq:3}]},
      {peerCursor:NaN,peer:[]}, snapshot(1,2),
    ]) assert.throws(()=>peerDelta(snapshot(1,3),after));
  });
  it('accepts no new events and an initially empty buffer',()=>{
    assert.deepEqual(peerDelta(snapshot(1,3),snapshot(1,3)),[]);
    assert.deepEqual(peerDelta({peerCursor:0,peer:[]},snapshot(1,2)).map(row=>row.seq),[1,2]);
  });
});


describe('aim transition sequencing',()=>{
  it('requires an observed release before pressing and the ready state afterwards',async()=>{
    const steps=[];
    await transitionAim({release:async()=>steps.push('up'),waitReleased:async()=>steps.push('false'),
      press:async()=>steps.push('down'),waitReady:async()=>steps.push('ready')});
    assert.deepEqual(steps,['up','false','down','ready']);
  });
  it('rejects a release timeout without pressing or accepting stale aim',async()=>{
    const steps=[];
    await assert.rejects(transitionAim({release:async()=>steps.push('up'),waitReleased:async()=>{throw Error('timeout waiting for false');},
      press:async()=>steps.push('down'),waitReady:async()=>steps.push('ready')}),/timeout/);
    assert.deepEqual(steps,['up']);
  });
  it('rejects a missing post-press ready transition',async()=>{
    const steps=[];
    await assert.rejects(transitionAim({release:async()=>steps.push('up'),waitReleased:async()=>steps.push('false'),
      press:async()=>steps.push('down'),waitReady:async()=>{throw Error('no ready transition');}}),/no ready/);
    assert.deepEqual(steps,['up','false','down']);
  });
});

describe('bounded combat history delta',()=>{
  it('selects only newly appended decisions, excluding an old accepted hit',()=>{
    const old={at:1,accepted:true}, fresh={at:2,accepted:false};
    assert.deepEqual(combatDelta([old],[{...old},fresh]),[fresh]);
  });
  it('rejects a full post-shot ring even if the length-based suffix is empty',()=>{
    const before=Array.from({length:256},(_,i)=>({at:i,accepted:false}));
    const after=[...before.slice(1),{at:256,accepted:true}];
    assert.throws(()=>combatDelta(before,after),/capacity/);
  });
  it('rejects histories reaching capacity from below',()=>{
    const before=Array.from({length:255},(_,i)=>({at:i}));
    assert.throws(()=>combatDelta(before,[...before,{at:255,accepted:true}]),/capacity/);
  });
  it('rejects a reset or altered prefix rather than accepting an empty veto delta',()=>{
    assert.throws(()=>combatDelta([{at:1}],[]),/shrank/);
    assert.throws(()=>combatDelta([{at:1}],[{at:2}]),/baseline changed/);
    assert.throws(()=>combatDelta(null,[]),/required/);
  });
  it('accepts an empty interval when both histories are below capacity',()=>{
    assert.deepEqual(combatDelta([{at:1}],[{at:1}]),[]);
  });
});

// Revision 18 (attempts 22/24/26 postmortem): placement-search quality only. Every physical,
// network, timing, visibility, hit and authority assertion is unchanged; these predicates only
// stop mis-classifying (a) a grazing first-exposed stop as a final placement, (b) a host key-hold
// stall as an obstacle and (c) a still-settling teleported car as drift.
describe('revision 18 placement-search predicates (offline, not live acceptance)',()=>{
  const wide=()=>coastWindowInterval(windowBase);
  it('measures the contiguous exposure interval exactly as the plan does, without asserting a minimum',()=>{
    const value=wide();const plan=coastExposurePlan(windowBase);
    assert.deepEqual([value.lo,value.hi,value.width],[plan.lo,plan.hi,plan.width]);
    const grazing={...windowBase,zones:[{center:[0,4,1.19],radius:.2,boneId:3,bodypart:3}]};
    const narrow=coastWindowInterval(grazing);
    assert.ok(narrow.width<MOTION.minWindowWidth,'a grazing chord is measured as narrow, not thrown');
    assert.throws(()=>coastExposurePlan(grazing),/wide enough/,'the plan assertion itself is unchanged');
  });
  it('returns null (never a fabricated width) when the rest geometry is not exposed or the axis is invalid',()=>{
    assert.equal(coastWindowInterval({...windowBase,zones:[{center:[5,4,1],radius:.2,boneId:3,bodypart:3}]}),null);
    assert.equal(coastWindowInterval({...windowBase,axis:[0,1,0]}),null,'barrel-parallel axis is rejected');
    assert.equal(coastWindowInterval({...windowBase,axis:[Number.NaN,0,0]}),null);
    assert.equal(coastWindowInterval({...windowBase,zones:[]}),null);
  });
  it('asks for more walking only for a measured narrow exposure with refinement budget left',()=>{
    assert.equal(needsExposureRefinement({width:.23,refinements:0}),true);
    assert.equal(needsExposureRefinement({width:.24,refinements:0}),true,'the minimum is not the preferred margin');
    assert.equal(needsExposureRefinement({width:MOTION.preferredWindowWidth,refinements:0}),false);
    assert.equal(needsExposureRefinement({width:.3,refinements:0}),false);
    assert.equal(needsExposureRefinement({width:.2,refinements:MOTION.maxExposureRefinements}),false,'bounded search');
    assert.equal(needsExposureRefinement({width:null,refinements:0}),false,'unmeasured never loops');
    assert.equal(needsExposureRefinement({width:Number.NaN,refinements:0}),false);
  });
  it('keeps the ordinary obstacle/nonconvergence refusal for normally timed steps',()=>{
    const ok={moved:.2,progress:.19,stalled:0,heldMs:105,pulseMs:100,stallsSoFar:0};
    assert.deepEqual(assertWalkStep(ok),{hostStall:false});
    assert.throws(()=>assertWalkStep({...ok,moved:.7}),/obstacle/);
    assert.throws(()=>assertWalkStep({...ok,progress:-.1}),/obstacle/);
    assert.throws(()=>assertWalkStep({...ok,stalled:3}),/obstacle/);
  });
  it('a 100 ms pulse held for 250 ms (inside slack) is still judged as an ordinary step',()=>{
    assert.deepEqual(assertWalkStep({moved:.4,progress:.4,stalled:0,heldMs:350,pulseMs:100,stallsSoFar:0}),{hostStall:false});
    assert.throws(()=>assertWalkStep({moved:.7,progress:.4,stalled:0,heldMs:350,pulseMs:100,stallsSoFar:0}),/obstacle/);
  });
  it('classifies the recorded attempt-26 2386 ms hold (moved 1.545 m) as a bounded host stall, not an obstacle',()=>{
    assert.deepEqual(assertWalkStep({moved:1.545,progress:.149,stalled:0,heldMs:2386,pulseMs:100,stallsSoFar:0}),{hostStall:true});
    assert.deepEqual(assertWalkStep({moved:.947,progress:.2,stalled:0,heldMs:489,pulseMs:100,stallsSoFar:1}),{hostStall:true},'attempt-22 489 ms hold');
  });
  it('still refuses an overshoot the hold duration cannot explain, repeated stalls and malformed values',()=>{
    assert.throws(()=>assertWalkStep({moved:6,progress:0,stalled:0,heldMs:2386,pulseMs:100,stallsSoFar:0}),/unexplained/);
    assert.throws(()=>assertWalkStep({moved:1.5,progress:.1,stalled:0,heldMs:2386,pulseMs:100,stallsSoFar:MOTION.maxHostStalls}),/Repeated/);
    for(const bad of [{moved:Number.NaN},{progress:undefined},{heldMs:-1},{pulseMs:0},{stalled:-1},{stallsSoFar:-1}])
      assert.throws(()=>assertWalkStep({moved:.2,progress:.2,stalled:0,heldMs:105,pulseMs:100,stallsSoFar:0,...bad}),/finite|Finite/);
  });
  it('a settled car needs both low speed and negligible displacement between consecutive reads',()=>{
    const read=(x,y,v=0)=>({position:[x,y,13],velocity:[v,0,0]});
    assert.equal(carSettled(read(2443.588,-1659.614),read(2443.056,-1659.948)),false,'recorded attempt-26 /vproad transient');
    assert.equal(carSettled(read(2443.056,-1659.948),read(2443.056,-1659.948)),true);
    assert.equal(carSettled(read(2443.056,-1659.948),read(2443.056,-1659.948,.2)),false);
    assert.equal(carSettled({position:[2443.4,-1655.1,13.05],velocity:[.0007,-.0097,-.0612]},{position:[2443.4,-1655.1,13.05],velocity:[.0006,-.0025,-.0612]}),true,'recorded attempt-27 resting car (constant vz -0.061)');
    assert.equal(carSettled(read(0,0),read(.019,0)),true);
    assert.equal(carSettled(read(0,0),read(.03,0)),false);
    assert.equal(carSettled(null,read(0,0)),false);
    assert.equal(carSettled({position:[0,0],velocity:[0,0,0]},read(0,0)),false);
  });
});
