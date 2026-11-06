'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { require: tsxRequire } = require('tsx/cjs/api');
const { PhysicsWorld } = tsxRequire('../../opensa-main/packages/game/src/physics/physics-world.ts', __filename);
const { initRapier } = tsxRequire('../../opensa-main/packages/game/src/physics/rapier.ts', __filename);
const { fixedSideGeometry } = require('./verify-passenger-driveby-predicates.cjs');
const { LIMITS, assertSafety, candidates, capsuleQuery, movement } = require('./passenger-target-positioning.cjs');
const direction = [.92355,-.09282,.37208].map((v, _, all) => v/Math.hypot(...all));
function live(patch = {}) {
  return { origin: [1.4,0,1.4], direction, zones: [{ bodypart:9, boneId:5, center:[7,0,1.8], radius:.15 }], peerRoot:[7,0,.9],
    character:{ bodyPosition:[7,0,.9], halfExtents:[.3,.3,.9], grounded:true }, world:null, ...patch };
}
function safe() {
  const check = { query:capsuleQuery([2,0,.92],[.3,.3,.9]), sweep:null, floor:{ body:20, point:[2,0,0] } };
  return { character:{grounded:true}, enter:{busy:false}, twin:null, vitals:{health:100}, cameraScript:false,
    car:{body:9,authored:true,enabled:true},cameraCollisionAudit:[{body:99,cameraCollision:true}],
    checks:{current:structuredClone(check),candidate:structuredClone(check),preview:structuredClone(check)} };
}
describe('bounded ordinary victim positioning negative cases', () => {
  it('does not turn an unsafe or unobserved barrel/peer/height into a proposal', () => {
    for (const patch of [{direction:[0,0,0]}, {direction:[0,0,1]}, {origin:[NaN,0,1]}, {peerRoot:[9,0,.9]},
      {character:{...live().character,grounded:false}}, {zones:[]}, {world:{toi:NaN}},
      {zones:[{bodypart:9,center:[7,0,.9],radius:.15}]}]) assert.equal(candidates(live(patch)).proposals.length,0);
  });
  it('never places a target behind the carrying solid or outside the bounded walking budget', () => {
    assert.equal(candidates(live({world:{toi:.1,body:9}})).proposals.length,0);
    assert.equal(candidates(live(),{...LIMITS,maxWalk:.1}).proposals.length,0);
  });
  it('does not treat a predicted XY proposal as strict current HAnim exposure', () => {
    const input=live();assert.ok(candidates(input).proposals.length>0);
    assert.equal(fixedSideGeometry({...input,carryingBody:9}).exposed,false);
    const goal=candidates(input).proposals[0].body;
    assert.equal(goal[2],input.character.bodyPosition[2]); // no body Z/root write is proposed
    assert.deepEqual(input.zones,live().zones);
  });
  it('rejects absent authored floor, car-top support, actual intersection, task/life changes and camera-filter holes', () => {
    for (const mutate of [(v)=>{v.checks.candidate.floor=null;},(v)=>{v.checks.candidate.floor.body=9;},
      (v)=>{v.checks.candidate.sweep=0;},(v)=>{v.checks.preview.floor.point[2]=.5;},(v)=>{v.cameraCollisionAudit[0].cameraCollision=false;},
      (v)=>{v.enter.busy=true;},(v)=>{v.twin={passenger:true};},(v)=>{v.vitals.health=0;},(v)=>{v.cameraScript=true;},
      (v)=>{v.car.enabled=false;},(v)=>{v.character.grounded=false;}]) {
      const input=safe();mutate(input);assert.throws(()=>assertSafety(input));
    }
  });
  it('refuses degenerate camera axes instead of inventing a facing or rotating the camera', () => {
    assert.throws(()=>movement([0,0,1],[1,0,1],[0,0,1]));
    assert.throws(()=>movement([0,0,1],[1,0,1],[NaN,0,0]));
    assert.throws(()=>movement([0,0,1],[1,0,1],[0,1,0],NaN));
    assert.throws(()=>capsuleQuery([0,0,1],[.05,.05,.3]));
  });
  it('uses a real Rapier capsule-volume sweep to reject carrying-car and wall intersections',async()=>{
    const physics=new PhysicsWorld(await initRapier());
    try {
      physics.createStaticBox([0,0,-.05],[10,10,.05]);
      const car=physics.createKinematicObjectCollider({boxes:[{min:[-.8,-2,0],max:[.8,2,2]}],spheres:[],vertices:new Float32Array(),indices:new Uint32Array()},[0,0,0],[0,0,0,1]);
      const own=physics.createKinematicCapsule([7,0,.92],.3,.6);
      const wall=physics.createStaticBox([4,0,1],[.1,2,1]);physics.step(1/60);
      const sweep=(body)=>{const q=capsuleQuery(body,[.3,.3,.9]);return physics.sweepCamera(q.origin,q.direction,q.distance,q.radius,[own.body]);};
      assert.equal(sweep([2,0,.92]),null);assert.equal(sweep([.5,0,.92]),0);assert.equal(sweep([4,0,.92]),0);
      physics.setCameraCollision(wall,false);assert.equal(sweep([4,0,.92]),null);
      const sample=safe();sample.car.body=car;sample.cameraCollisionAudit=[{body:wall,cameraCollision:false}];
      assert.throws(()=>assertSafety(sample)); // a clear camera query is insufficient with a known filter hole
    }finally{physics.dispose();}
  });
});
describe('bounded ordinary victim positioning positive cases',()=>{
  it('solves an interior of an actual observed zone-height interval along the unchanged elevated barrel',()=>{
    const input=live(), result=candidates(input);assert.ok(result.proposals.length>0);
    const p=result.proposals[0];assert.ok(p.t>=LIMITS.minRay && p.t<=LIMITS.maxRay);
    assert.ok(Math.abs(p.point[2]-p.observedZone.center[2])<=p.observedZone.radius/2+1e-8);
    assert.ok(p.body[0]>2 && p.body[0]<3);assert.equal(p.body[2],.9);assert.ok(p.walk<8);
  });
  it('supports a truly horizontal observed barrel only when the observed zone height already overlaps',()=>{
    const input=live({direction:[1,0,0],origin:[1.4,0,1.8]});assert.ok(candidates(input).proposals.length>0);
    assert.equal(candidates(live({direction:[1,0,0]})).proposals.length,0);
  });
  it('uses real camera-relative W/A/S/D axes, including rotation and bounded preview/pulse',()=>{
    const w=movement([0,0,1],[1,0,1],[1,0,0]);assert.deepEqual(w.keys,['KeyW']);
    const d=movement([0,0,1],[1,0,1],[0,1,0]);assert.deepEqual(d.keys,['KeyD']);
    const a=movement([0,0,1],[-1,0,1],[0,1,0]);assert.deepEqual(a.keys,['KeyA']);
    const diagonal=movement([0,0,1],[1,1,1],[0,1,0]);assert.deepEqual(diagonal.keys,['KeyW','KeyD']);
    assert.ok(Math.hypot(diagonal.preview[0],diagonal.preview[1])<=LIMITS.previewDistance+1e-8);
    assert.ok(diagonal.pulseMs<=100 && diagonal.pulseMs>=30);
    assert.equal(movement([0,0,1],[.01,0,1],[0,1,0]),null);
  });
  it('maps the observed upright capsule exactly to one vertical radius sweep and accepts authored flat-road clearance',()=>{
    assert.deepEqual(capsuleQuery([2,3,1],[.3,.3,.9]),{origin:[2,3,.3999999999999999],direction:[0,0,1],radius:.3,distance:1.2000000000000002});
    assertSafety(safe());
  });
});
