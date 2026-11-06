"use strict";
const assert = require('node:assert/strict');
const { carryingSource, fixedSideGeometry, nativeRows } = require('./verify-passenger-driveby-predicates.cjs');
// Verifier search/freshness bounds, not new native gameplay constants. windowOpenTravel/windowSweep/
// windowStep/minWindowWidth/maxWindowWalk are the 2026-10-22 in-coast live-exposure search bounds:
// after attempt-2 proved the rigid car-relative barrel cannot keep stationary-coast-end exposure, the
// victim is walked so the proven exposure interval first opens at windowOpenTravel metres of coast
// travel and the shot fires on the first actually exposed in-motion frame.
// minWindowOpenTravel/maxWindowOpenTravel/corridorStep are the 2026-10-22 revision-3 placement-search
// bounds: attempt-3 measured the first pollable read near 0.866 m of travel (window may not open
// before ~.55 with re-aim variance) and the coast budget caps it at ~.90, while attempt-4 measured
// the collider cap at ~.32 — an empty intersection at the fixed spawn orientation. The accepted
// placement must therefore sit inside the timing band AND have a capsule-cleared window corridor.
const MOTION = Object.freeze({ maxWMs: 500, minWMs: 120, minSpeed: .25, maxSpeed: 2.5,
  minCoastTravel: .035, maxTravel: 1.25, maxPhaseMs: 1800, maxFrameGapMs: 125,
  maxPeerAgeMs: 200, maxCaptureMs: 25, maxShotAgeMs: 25, maxAttempts: 4,
  windowOpenTravel: .86, windowSweep: 1.5, windowStep: .01, minWindowWidth: .24, maxWindowWalk: 1.2,
  pollGapMs: 30, pollReserveMs: 800, maxFireLagMs: 400,
  minWindowOpenTravel: .55, maxWindowOpenTravel: .90, corridorStep: .35,
  // Revision 18 search-quality constants (never acceptance relaxations): a measured exposure interval
  // below `preferredWindowWidth` makes the ordinary WASD search keep walking toward its own zone
  // proposal; `minWindowWidth` itself is unchanged and still gates every placement.
  preferredWindowWidth: .26, maxExposureRefinements: 6, holdStallSlackMs: 300, maxHostStalls: 2,
  stalledMoveSpeed: 2.2, stalledMoveSlack: .3, carSettleSpeed: .15, carSettleDrift: .02 });
const tuple = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const distance = (a,b) => Math.hypot(...a.map((x,i)=>x-b[i]));
const planar = (v) => Math.hypot(v[0],v[1]);
const position = (v) => [v.x,v.y,v.z];
function clock(row) {
  assert.ok(Number.isFinite(row?.epoch) && Number.isFinite(row?.perf) && Number.isFinite(row?.timeOrigin));
  assert.ok(Math.abs(row.epoch-row.timeOrigin-row.perf)<.01,'Same performance clock formula required');
  const reference=row.clockOffset ?? 0;
  assert.ok(Number.isFinite(reference)&&Number.isFinite(row.wallMs)&&Math.abs(row.wallMs-row.epoch-reference)<=5,'Calibrated same-host performance epoch vs wall clock required');
}
/** Common wall/performance offset, from three independent contexts; retain every raw sample. */
function calibrateClocks(groups) {
  assert.ok(Array.isArray(groups)&&groups.length===3,'Three context calibrations required');
  const medians=groups.map((samples)=>{
    assert.ok(Array.isArray(samples)&&samples.length===5,'Five samples per context required');
    const offsets=samples.map((s)=>{assert.ok(Number.isFinite(s?.wallMs)&&Number.isFinite(s?.epoch));return s.wallMs-s.epoch;}).sort((a,b)=>a-b);
    assert.ok(offsets[4]-offsets[0]<=2.5,'Unstable context clock calibration');return offsets[2];
  }).sort((a,b)=>a-b);
  assert.ok(medians[2]-medians[0]<=2.5,'Context clocks disagree');
  return medians[1];
}
function assertInput(value) {
  assert.deepEqual(value,{available:true,focused:true,hidden:false},'Real available foreground input required');
}
function assertDriverFrame(row,{vehicleId}) {
  clock(row); const car=row.active;
  assert.ok(car && car.vehicleId===vehicleId && car.passenger===false && car.seated===true && car.authoredCollision===true);
  assert.equal(car.externallyDriven,false,'Actual driver rigid body must retain local physics authority');
  assert.ok(tuple(car.position)&&tuple(car.velocity)&&car.groundedWheels>0,'Current actual supported driver body required');
  assert.ok(planar(car.velocity)<=MOTION.maxSpeed,'Bounded straight proof speed only');
}
function assertW(keys,{downAfter,upBefore}) {
  const events=keys.filter((k)=>k.code==='KeyW' && k.epoch>=downAfter && k.epoch<=upBefore);
  assert.deepEqual(events.map((k)=>k.type),['keydown','keyup'],'Exactly one real W acceleration pulse followed by release');
  for(const event of events) {clock(event);assert.equal(event.trusted,true);assertInput(event.input);}
  const held=events[1].epoch-events[0].epoch;
  assert.ok(held>=MOTION.minWMs&&held<=MOTION.maxWMs+80,'Bounded real driver acceleration hold');
  return {down:events[0].epoch,up:events[1].epoch,held};
}
function assertCoast({frames,startEpoch,focusEpoch,endEpoch,vehicleId}) {
  assert.ok(Number.isFinite(startEpoch)&&Number.isFinite(focusEpoch)&&Number.isFinite(endEpoch));
  assert.ok(startEpoch<focusEpoch&&focusEpoch<endEpoch&&endEpoch-startEpoch<=MOTION.maxPhaseMs);
  const active=frames.filter((r)=>r.epoch>=startEpoch && r.epoch<=endEpoch);
  const coast=active.filter((r)=>r.epoch>=focusEpoch);
  assert.ok(coast.length>=3,'At least three measured real driver frames after passenger focus');
  for(const frame of active) assertDriverFrame(frame,{vehicleId});
  for(let i=1;i<coast.length;i++) assert.ok(coast[i].epoch>coast[i-1].epoch && coast[i].epoch-coast[i-1].epoch<=MOTION.maxFrameGapMs,
    'Fresh progressing driver physics while passenger owns input; stopped background loop is a failure');
  assert.ok(endEpoch-coast.at(-1).epoch<=MOTION.maxFrameGapMs,'Current driver pose required at shot boundary');
  for(const frame of coast) assert.ok(planar(frame.active.velocity)>=MOTION.minSpeed,'Actual driver must still coast throughout observed shot window');
  const first=coast[0].active.position,last=coast.at(-1).active.position;
  assert.ok(distance(first,last)>=MOTION.minCoastTravel,'Nonzero physical coast displacement after passenger focus required');
  const baseline=active[0].active.position;
  assert.ok(active.every((r)=>distance(r.active.position,baseline)<=MOTION.maxTravel),'No long run or relocation in a short bounded coast gate');
  return {frames:coast.length,travel:distance(first,last),minSpeed:Math.min(...coast.map((r)=>planar(r.active.velocity))),
    lastAgeMs:endEpoch-coast.at(-1).epoch,firstEpoch:coast[0].epoch,lastEpoch:coast.at(-1).epoch};
}
function assertShotCapture(capture,{victimId,vehicleId}) {
  assert.ok(capture && !capture.error,'Same-stack actual bullet publication witness required');
  clock(capture);assertInput(capture.input);
  // Input discipline is the accepted 2026-10-22 canvas pointer chord, not isTrusted: the only
  // working real-input route on this build is canvas-dispatched PointerEvents (isTrusted false
  // by construction — the accepted lifecycle gate precedent), while Playwright page.mouse lands
  // on overlays and a default synthetic buttons:0 reconciles to no gesture. Require the exact
  // pointer type, canvas target and cumulative mask: RMB aim button 2/buttons 2, LMB fire
  // while aiming button 0/buttons 3.
  for(const [key,button,buttons] of [['fireInput',0,3],['aimInput',2,2]]) {
    const event=capture[key];clock(event);assertInput(event.input);
    assert.equal(event.type,'pointerdown');assert.equal(event.button,button);assert.equal(event.buttons,buttons);
    assert.equal(event.pointerType,'mouse','Real mouse pointer type required');
    assert.equal(event.targetTag,'CANVAS','Canvas-dispatched pointer required; page.mouse lands on overlays');
    assert.ok(event.epoch<=capture.epoch&&capture.epoch-event.epoch<=1500,'Actual available canvas mouse input must precede this short shot');
  }
  assert.ok(Number.isFinite(capture.finishedEpoch)&&capture.finishedEpoch>=capture.epoch&&capture.finishedEpoch-capture.epoch<=MOTION.maxCaptureMs);
  assert.equal(capture.shot.weapon,29);assert.equal(capture.combat.controlsEnabled,true);
  const p=capture.combat.passengerCombat;
  assert.equal(p?.context.kind,'passenger');assert.equal(p.context.vehicleId,vehicleId);assert.equal(p.context.seat,1);
  assert.equal(p.eligible,true);assert.ok(p.muzzlePose&&p.visual,'Actual authored current passenger muzzle and animation required');
  assert.equal(p.visual.clip,'Gang_DrivebyRHS');
  assert.ok(Math.abs(p.visual.time-.26669999957084656)<1e-5,'Actual ready-frame fixed-side authored animation required at resolution');
  const shotRow=capture.combat.shots.at(-1);
  assert.ok(shotRow && shotRow.at<=capture.wallMs && capture.wallMs-shotRow.at<=MOTION.maxShotAgeMs,'Actual shot and capture must share the same bounded synchronous task');
  const origin=position(capture.shot.origin),point=position(capture.shot.hitPos),delta=point.map((x,i)=>x-origin[i]);
  assert.ok(tuple(origin)&&tuple(point)&&Math.hypot(...delta)>0);
  const direction=delta.map((x)=>x/Math.hypot(...delta));
  assert.ok(distance(origin,p.context.origin)<1e-4,'Exact actual accepted context origin, not a later car pose');
  assert.ok(distance(origin,p.muzzlePose.origin)<.03,'Current authored model muzzle must agree with actual206 origin');
  assert.ok(direction.reduce((sum,x,i)=>sum+x*p.context.direction[i],0)>.99,'Only ordinary authored spread allowed');
  assert.ok(distance(p.muzzlePose.direction,p.context.direction)<.01,'Same current authored model barrel direction required');
  const vehicle=capture.latestVehicle;
  assert.ok(vehicle && vehicle.playerId===capture.driverId && vehicle.type==='vehicle' && vehicle.data.VehicleID===vehicleId);
  assert.ok(vehicle.epoch<=capture.epoch&&capture.epoch-vehicle.epoch<=MOTION.maxPeerAgeMs,'Fresh actually relayed driver200 before shot');
  assert.ok(tuple(position(vehicle.data.Position))&&tuple(position(vehicle.data.Velocity)));
  assert.ok(planar(position(vehicle.data.Velocity))*50>=MOTION.minSpeed,'Current real native-relayed driver velocity, scaled by source nativeVelocity, must remain moving');
  assert.ok(tuple(capture.physicalVehicle?.position)&&distance(capture.physicalVehicle.position,position(vehicle.data.Position))<=.35,'Current passenger physical COL/model pose must follow the fresh actual200, not a stale parked car');
  const target=capture.latestVictim;
  assert.ok(target&&target.playerId===victimId&&target.type==='foot');
  assert.ok(target.epoch<=capture.epoch&&capture.epoch-target.epoch<=MOTION.maxPeerAgeMs,'Fresh actually relayed victim207 before shot');
  const car=carryingSource(capture.carrying,capture.physicalVehicle,vehicleId);
  assert.ok([capture.backward,...capture.carryingQueries].some((hit)=>hit?.body===car.body),'Retained carrying COL must be independently ray-hittable at shot time');
  assert.ok(tuple(capture.peerRoot)&&capture.zones.length>0,'Actual current rendered HAnim target required');
  assert.ok(capture.targetMeshes?.some((mesh)=>mesh.effectiveVisible&&mesh.vertices>0&&mesh.bones>0&&typeof mesh.uuid==='string'),
    'A real visible animated skinned target mesh is required, not a hidden or missing HAnim diagnostic');
  assert.ok(capture.zones.every((zone)=>tuple(zone.center)&&Number.isFinite(zone.radius)&&zone.radius>0&&Number.isInteger(zone.boneId)));
  const decision=fixedSideGeometry({origin,direction,zones:capture.zones,world:capture.world,carryingBody:car.body});
  return {origin,direction,decision,carrying:car,peerAgeMs:capture.epoch-vehicle.epoch,targetAgeMs:capture.epoch-target.epoch,
    captureMs:capture.finishedEpoch-capture.epoch,shotAgeMs:capture.wallMs-shotRow.at};
}
function assertNativeCoast(logs,{tag,driverId,passengerId,vehicleId}) {
  const lines=logs.split('\n');
  const start=lines.findIndex((l)=>l.includes(`[pmcheck] player=${driverId} tag=md-start-${tag} `));
  const end=lines.findIndex((l)=>l.includes(`[pmcheck] player=${driverId} tag=md-end-${tag} `));
  assert.ok(start>=0&&end>start,'Exact native driver trace interval required');
  const segment=lines.slice(start+1,end);
  const shotIndices=segment.flatMap((l,i)=>l.includes(`[vcshot] player=${passengerId} weapon=29 `)?[i]:[]);
  assert.equal(shotIndices.length,1,'One actual native206 callback inside driver motion trace');
  const observed=segment.flatMap((l,i)=>nativeRows(l).filter((r)=>r.playerId===driverId&&r.tag==='received-sync').map((r)=>({...r,lineIndex:i})));
  const moving=observed.filter((r)=>planar(r.velocity)*50>=MOTION.minSpeed);
  assert.ok(moving.some((r)=>r.lineIndex<shotIndices[0])&&moving.some((r)=>r.lineIndex>shotIndices[0]),
    'Actual native driver200 position/velocity observations must bracket real206 callback in server log order');
  for(const row of observed) {
    assert.equal(row.state,2);assert.equal(row.seat,0);assert.equal(row.vehicleId,vehicleId);
    assert.ok(row.driverUpdates>0);assert.equal(row.passengerUpdates,0);assert.equal(row.footUpdates,0);
    assert.equal(row.leftRight,0,'Straight-line proof must never carry steer axes');
    // Zero accelerate axis is required only on post-release rows (keys===0): received-sync
    // rows stamped inside the real W pulse legitimately carry upDown=-128 and must not flake
    // the phase (review issue 4 — the every-10th-update native log may land inside the pulse).
    if(row.keys===0) assert.equal(row.upDown,0,'Zero accelerate axis required on post-release rows');
  }
  const before=moving.filter((r)=>r.lineIndex<shotIndices[0]).at(-1),after=moving.find((r)=>r.lineIndex>shotIndices[0]);
  assert.ok(after.driverUpdates>before.driverUpdates&&distance(after.car,before.car)>=MOTION.minCoastTravel,'Native actual pose and200 counters must progress across shot');
  assert.equal(after.keys,0,'Native post-W coast must not retain accelerate8');
  return {before,after,observations:observed.length,nativeVelocityScale:50,clockLimit:'Ordered native callback/received-sync logs have no millisecond field; exact synchronous geometry clock is browser-side.'};
}
/** In-coast exposure window plan (2026-10-22 revision). The strict-exposure witness ray is rigid
 * with the carrying car, so as the car sweeps forward along the travel axis the same zone set is
 * exposed over one contiguous interval of car travel. This anchors that interval at the witness
 * (d=0 is exposed by construction) and returns the signed ordinary-WASD victim walk that makes the
 * interval first open at `openTravel` metres of coast travel. Pure geometry over the actual
 * witness zones; world/car COL precedence stays live-checked per poll, not assumed here. */
function coastExposurePlan({ origin, direction, zones, axis, openTravel = MOTION.windowOpenTravel,
  sweep = MOTION.windowSweep, step = MOTION.windowStep }) {
  assert.ok(tuple(origin) && tuple(direction) && Math.abs(Math.hypot(...direction) - 1) <= 1e-6, 'Finite unit authored barrel required');
  assert.ok(Array.isArray(zones) && zones.length > 0, 'Actual witness HAnim zones required');
  assert.ok(tuple(axis) && Math.abs(axis[2]) < 1e-6 && Math.abs(Math.hypot(axis[0], axis[1]) - 1) <= 1e-6,
    'Planar unit travel axis from the carrying car required');
  assert.ok(Math.abs(axis[0] * direction[0] + axis[1] * direction[1]) <= .35,
    'Travel axis must be the barrel-perpendicular sweep direction, not the barrel itself');
  assert.ok(Number.isFinite(openTravel) && openTravel > 0 && Number.isFinite(sweep) && sweep > 0
    && Number.isFinite(step) && step > 0 && step <= .05, 'Finite window search bounds required');
  const exposing = (d) => fixedSideGeometry({
    origin: [origin[0] + d * axis[0], origin[1] + d * axis[1], origin[2]], direction, zones, world: null,
  }).exposed;
  assert.ok(exposing(0), 'Rest strict-exposure geometry required to anchor the coast window');
  let lo = 0; while (lo > -sweep && exposing(lo - step)) lo -= step;
  let hi = 0; while (hi < sweep && exposing(hi + step)) hi += step;
  const walk = openTravel - lo;
  assert.ok(hi - lo >= MOTION.minWindowWidth, 'Live-exposure sweep interval must be wide enough to poll and fire inside');
  assert.ok(Math.abs(walk) <= MOTION.maxWindowWalk, 'Bounded ordinary victim walk to place the coast window');
  return { lo, hi, walk, width: hi - lo, openTravel, axis: [...axis] };
}
/** Measured contiguous exposure interval (same scan as coastExposurePlan) WITHOUT any acceptance
 * assertion, for search-quality decisions only. Returns null for malformed or unexposed input;
 * never fabricates a width. coastExposurePlan/assertWindowPlacement still gate every placement. */
function coastWindowInterval({ origin, direction, zones, axis, sweep = MOTION.windowSweep, step = MOTION.windowStep }) {
  if (!tuple(origin) || !tuple(direction) || Math.abs(Math.hypot(...direction) - 1) > 1e-6 || !Array.isArray(zones) || zones.length === 0) return null;
  if (!tuple(axis) || Math.abs(axis[2]) >= 1e-6 || Math.abs(Math.hypot(axis[0], axis[1]) - 1) > 1e-6) return null;
  if (Math.abs(axis[0] * direction[0] + axis[1] * direction[1]) > .35) return null;
  const exposing = (d) => fixedSideGeometry({
    origin: [origin[0] + d * axis[0], origin[1] + d * axis[1], origin[2]], direction, zones, world: null,
  }).exposed;
  if (!exposing(0)) return null;
  let lo = 0; while (lo > -sweep && exposing(lo - step)) lo -= step;
  let hi = 0; while (hi < sweep && exposing(hi + step)) hi += step;
  return { lo, hi, width: hi - lo };
}
/** The first exposed WASD step often only grazes a zone (recorded widths .23-.24 against the .24
 * minimum). Keep walking toward the planner's own proposal (inner half of the zone) while the
 * measured width is below the preferred margin and the bounded refinement budget remains. */
function needsExposureRefinement({ width, refinements }) {
  return Number.isFinite(width) && Number.isInteger(refinements) && refinements >= 0
    && width < MOTION.preferredWindowWidth && refinements < MOTION.maxExposureRefinements;
}
/** Ordinary WASD step judgement. A key held far longer than its planned pulse (recorded: 2386 ms for a
 * 100 ms pulse in attempt 26, 489 ms in attempt 22) is a host/Playwright stall, not an obstacle: it is
 * accepted at most `maxHostStalls` times, only when the displacement is explained by the actual hold
 * duration at the measured walking speed, and the caller re-plans from the live position with the
 * unchanged per-step safety, grounded, elevation and travel/walk budgets. Normal steps keep the exact
 * original obstacle/nonconvergence refusal. */
function assertWalkStep({ moved, progress, stalled, heldMs, pulseMs, stallsSoFar }) {
  assert.ok([moved, progress, stalled, heldMs, pulseMs, stallsSoFar].every(Number.isFinite) && heldMs >= 0 && pulseMs > 0 && stalled >= 0 && stallsSoFar >= 0,
    'Finite walk-step measurements required');
  if (heldMs - pulseMs > MOTION.holdStallSlackMs) {
    assert.ok(stallsSoFar < MOTION.maxHostStalls, 'Repeated host key-hold stalls refuse the placement');
    assert.ok(moved <= MOTION.stalledMoveSpeed * heldMs / 1000 + MOTION.stalledMoveSlack, 'Displacement unexplained by the measured key-hold duration refuses the placement');
    return { hostStall: true };
  }
  assert.ok(moved < .6 && progress > -.08 && stalled < 3, 'Actual obstacle/nonconvergent movement refuses the geometry search');
  return { hostStall: false };
}
/** A teleported car (/vproad) keeps settling for ~2 s (recorded 0.59 m transient). The stationary baseline
 * is taken only from two consecutive reads that are slow (same 0.15 m/s bound as the existing stationary
 * assertion; a rock-still resting car reports a constant vz of about -0.061, attempt 27) and co-located (<0.02 m). */
function carSettled(a, b) {
  const ok = (r) => r && tuple(r.position) && tuple(r.velocity);
  if (!ok(a) || !ok(b)) return false;
  return Math.hypot(...b.velocity) < MOTION.carSettleSpeed && distance(a.position, b.position) < MOTION.carSettleDrift;
}
/** Corridor-probe station enumeration (2026-10-22 revision 3). The window walk covers the victim
 * path from the strict-exposure settle to the walked goal (walk = openTravel − lo metres along the
 * travel axis), i.e. it must stay collider-clear for the whole window-OPEN side of the sweep
 * interval. Enumerates capsule-sweep stations at the planner's own preview cadence, always ending
 * exactly at the walked goal, so the accepted placement is probed, not assumed. Pure geometry. */
function windowCorridorStations(walk, step = MOTION.corridorStep) {
  assert.ok(Number.isFinite(walk) && walk > 0, 'Finite positive window walk required for corridor enumeration');
  assert.ok(Number.isFinite(step) && step > 0 && step <= .5, 'Finite corridor probe cadence required');
  const stations = [];
  for (let station = step; station < walk - 1e-9; station += step) stations.push(Number(station.toFixed(6)));
  stations.push(Number(walk.toFixed(6)));
  return stations;
}
/** Placement-search acceptance (2026-10-22 revision 3, attempt-4 postmortem). The fixed spawn
 * orientation geometrically cannot satisfy timing and clearance at once (attempt-3 poll-0 ≈ 0.866 m
 * travel wants the window opening inside [.55,.90]; attempt-4's collider band capped the walk at
 * ≈ .40 m → openTravel ≲ .32). A placement is accepted only when the plan's window-open travel sits
 * inside the measured poll-timing band, its walk/width stay bounded, and every enumerated corridor
 * capsule station was actually swept clear by the planner's safety machinery before the walk. */
function assertWindowPlacement({ openTravel, walk, width, stationsTotal, stationsCleared }) {
  assert.ok(Number.isFinite(openTravel) && openTravel >= MOTION.minWindowOpenTravel && openTravel <= MOTION.maxWindowOpenTravel,
    'Window-open travel must stay inside the measured poll-timing band');
  assert.ok(Number.isFinite(walk) && Math.abs(walk) > 0 && Math.abs(walk) <= MOTION.maxWindowWalk,
    'Bounded ordinary victim walk to place the coast window');
  assert.ok(Number.isFinite(width) && width >= MOTION.minWindowWidth, 'Live-exposure sweep interval must be wide enough to poll and fire inside');
  assert.ok(Number.isInteger(stationsTotal) && stationsTotal >= 1 && Number.isInteger(stationsCleared)
    && stationsCleared === stationsTotal, 'Every coast-window corridor capsule station must be collider-cleared before the walk');
  return true;
}
/** The in-motion shot coupling (2026-10-22 revision): the fire act must ride an actually exposed
 * in-coast witness frame, promptly, and the publication must follow promptly while the measured
 * coast through the shot is still above the moving floor. Nothing here replaces assertShotCapture;
 * it adds the live-exposure/in-motion discipline the mid-coast design enables. */
function assertLiveExposureFire({ witness, fire, capture, coast }) {
  clock(witness);
  assert.equal(witness.decision?.exposed, true, 'The fire act must ride an actually exposed in-coast frame, not a predicted window');
  clock(fire);assertInput(fire.input);
  assert.equal(fire.type, 'pointerdown');assert.equal(fire.button, 0);assert.equal(fire.buttons, 3);
  assert.ok(fire.epoch >= witness.epoch, 'Fire must not precede its live exposure witness');
  assert.ok(fire.epoch - witness.epoch <= MOTION.maxFrameGapMs,
    'Fire must follow the live exposure witness within one driver frame gap');
  clock(capture);
  assert.ok(capture.epoch >= fire.epoch && capture.epoch - fire.epoch <= MOTION.maxFireLagMs,
    'The actual publication must follow the fire act promptly while the car is still moving');
  assert.ok(Number.isFinite(coast?.minSpeed) && coast.minSpeed >= MOTION.minSpeed,
    'The shot frame itself must sit in a coast still at or above the moving floor');
  assert.ok(Number.isFinite(coast.lastAgeMs) && coast.lastAgeMs >= 0 && coast.lastAgeMs <= MOTION.maxFrameGapMs,
    'A current driver pose is required at the shot boundary');
}
/** Numeric fixture-acknowledgment comparison (2026-10-22 revision 4, attempt-5 postmortem).
 * derby.pwn renders float32 GetVehiclePos/GetVehicleZAngle round-trips with %.5f, so the float32
 * round-trip of an authored decimal (12.9 → 12.899999618… → "12.89999") must not fail an
 * exact-string oracle expectation — attempt-5 died whole-run on exactly that one fifth-decimal
 * digit. The expected acknowledgment is a segment list: string segments must occur verbatim and
 * in order (non-numeric fields stay byte-exact checks), numeric segments open a parsed decimal
 * slot compared within epsilon (1e-4 absorbs the 1e-5 %.5f quantisation at these magnitudes).
 * Returns the first matching line plus its parsed-vs-expected numbers; when a structurally
 * matching line disagrees it throws with both value lists, so a caller can record them. Pure. */
function assertNumericAck(log, segments, { epsilon = 1e-4, label = 'Native fixture acknowledgment required' } = {}) {
  assert.ok(typeof log === 'string', 'Oracle log text required for the acknowledgment check');
  assert.ok(Array.isArray(segments) && segments.length > 0, 'Non-empty acknowledgment expectation segments required');
  for (const segment of segments) assert.ok(typeof segment === 'string' ? segment.length > 0
    : typeof segment === 'number' && Number.isFinite(segment), 'Acknowledgment segments must be non-empty strings or finite numbers');
  assert.ok(Number.isFinite(epsilon) && epsilon > 0, 'Finite positive numeric acknowledgment epsilon required');
  const numberText = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/;
  const scan = (line, tolerance) => {
    let cursor = 0; const numbers = [];
    for (const segment of segments) {
      if (typeof segment === 'string') {
        const at = line.indexOf(segment, cursor);
        if (at < 0) return null;
        cursor = at + segment.length;
      } else {
        const text = numberText.exec(line.slice(cursor));
        if (!text) return null;
        const parsed = Number(text[0]);
        if (!(Math.abs(parsed - segment) <= tolerance)) return null;
        numbers.push({ expected: segment, parsed });
        cursor += text[0].length;
      }
    }
    return numbers;
  };
  let structural = null;
  for (const line of log.split('\n')) {
    const numbers = scan(line, epsilon);
    if (numbers) return { line, numbers };
    if (!structural) {
      const loose = scan(line, Number.POSITIVE_INFINITY);
      if (loose) structural = { line, numbers: loose };
    }
  }
  if (structural) assert.fail(label + '; acknowledged numeric values ' + JSON.stringify(structural.numbers.map((row) => row.parsed))
    + ' differ from expected ' + JSON.stringify(structural.numbers.map((row) => row.expected)) + ' within epsilon ' + epsilon + ': ' + structural.line.trim());
  assert.fail(label + '; no oracle acknowledgment line matched the expected fields');
}
// Keep the false -> true aim transition non-vacuous; failures must not reach the next step.
async function transitionAim({ release, waitReleased, press, waitReady }) {
  await release();
  await waitReleased();
  await press();
  await waitReady();
}
// Validate both snapshots and fail closed if any post-boundary event was evicted.
function peerDelta(before, after) {
  function validate(snapshot) {
    assert.ok(snapshot && Number.isSafeInteger(snapshot.peerCursor) && snapshot.peerCursor >= 0, 'Valid peer cursor required');
    assert.ok(Array.isArray(snapshot.peer), 'Peer buffer required');
    const rows = snapshot.peer;
    for (let i = 0; i < rows.length; i++) {
      assert.ok(Number.isSafeInteger(rows[i].seq) && rows[i].seq > 0, 'Valid peer sequence required');
      if (i) assert.equal(rows[i].seq, rows[i - 1].seq + 1, 'Peer sequence must be contiguous');
    }
    assert.equal(rows.length ? rows[rows.length - 1].seq : 0, snapshot.peerCursor, 'Peer cursor must match buffer tail');
  }
  validate(before); validate(after);
  assert.ok(after.peerCursor >= before.peerCursor, 'Peer cursor must not move backwards');
  if (after.peerCursor > before.peerCursor) {
    assert.ok(after.peer.length && after.peer[0].seq <= before.peerCursor + 1, 'Post-boundary peer events were evicted');
  }
  return after.peer.filter(row => row.seq > before.peerCursor);
}
// The combat diagnostic history is a 256-entry ring, but exposes no cursor.
// Refuse a full history: its tail cannot prove absence of an evicted event.
function combatDelta(before, after) {
  assert.ok(Array.isArray(before) && Array.isArray(after), 'Combat histories required');
  assert.ok(before.length < 256 && after.length < 256, 'Combat history at capacity; interval is ambiguous');
  assert.ok(after.length >= before.length, 'Combat history shrank');
  assert.deepEqual(after.slice(0, before.length), before, 'Combat history baseline changed');
  return after.slice(before.length);
}
module.exports={transitionAim,peerDelta,combatDelta,MOTION,clock,calibrateClocks,assertInput,assertDriverFrame,assertW,assertCoast,assertShotCapture,assertNativeCoast,coastExposurePlan,assertLiveExposureFire,windowCorridorStations,assertWindowPlacement,assertNumericAck,coastWindowInterval,needsExposureRefinement,assertWalkStep,carSettled};
