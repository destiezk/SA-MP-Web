const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { require: tsxRequire } = require('tsx/cjs/api');
const { PhysicsWorld } = tsxRequire('../../opensa-main/packages/game/src/physics/physics-world.ts', __filename);
const { initRapier } = tsxRequire('../../opensa-main/packages/game/src/physics/rapier.ts', __filename);
const { assertSpreadMiss, assertWallPreserved, assertPeerFootVitals, carryingSource, assertPedBullet, assertWallGeometry, assertMp5Damage, damageRows, fixedSideGeometry, assertBlockedDamage, assertNoAuthorityPublication, assertPassengerAuthority, assertPeerPassenger, nativeRows } = require('./verify-passenger-driveby-predicates.cjs');
const zone = { bodypart: 3, center: [0, 4, 1.4], radius: .2 };
async function geometry(wallY, carrying) {
  const physics = new PhysicsWorld(await initRapier());
  const body = physics.createStaticBox([0, wallY, 1.4], [.5, .1, 1]); physics.step(1 / 60);
  const origin = [0, 0, 1.4], direction = [0, 1, 0];
  return { physics, sample: () => fixedSideGeometry({ origin, direction, zones: [zone],
    world: physics.raycast(origin, direction, 45), carryingBody: carrying ? body : body + 1 }) };
}
const authority = () => ({ playerId: 4, vehicleId: 10, state: 3, seat: 1, keys: 132, leftRight: 0,
  upDown: 0, passengerUpdates: 10, driverUpdates: 0, footUpdates: 0, weapon: 29 });
const peer = (data = {}) => ({ type: 'passenger', playerId: 4,
  data: { VehicleID: 10, Keys: 132, DriveBySeatAdditionalKeyWeapon: (29 << 8) | 65, ...data } });
const expected = { playerId: 4, vehicleId: 10, keys: 132, driveBy: true };
describe('prepared fixed-side passenger verifier', () => {
  describe('negative cases', () => {
    it('keeps carrying-car authored COL and an unrelated real wall in front of a real zone solid', async () => {
      for (const carrying of [true, false]) {
        const s = await geometry(2, carrying);
        try { assert.equal(s.sample().exposed, false); assert.equal(s.sample().reason, carrying ? 'carrying-col' : 'world-col'); }
        finally { s.physics.dispose(); }
      }
    });
    it('rejects invalid/nonunit barrel vectors and a ray that misses HAnim instead of rotating the shot', () => {
      for (const direction of [[0, 0, 0], [0, 2, 0], [NaN, 1, 0], [1, 0, 0]])
        assert.equal(fixedSideGeometry({ origin: [0, 0, 1.4], direction, zones: [zone], world: null }).exposed, false);
    });
    it('rejects a cached client role, empty native observations and every native wrong primary', () => {
      assert.throws(() => assertPassengerAuthority([], expected));
      for (const patch of [{ state: 2 }, { seat: 0 }, { vehicleId: 11 }, { driverUpdates: 1 },
        { footUpdates: 1 }, { passengerUpdates: 0 }, { leftRight: 128 }, { upDown: -128 }, { keys: 4 }, { weapon: 22 }])
        assert.throws(() => assertPassengerAuthority([{ ...authority(), ...patch }], expected));
    });
    it('rejects any nonnull local driver/unoccupied publication while allowing explicit null retirement', () => {
      assert.throws(()=>assertNoAuthorityPublication([],NaN));
      for (const type of ['vehicleState', 'unoccupiedState'])
        assert.throws(() => assertNoAuthorityPublication([{ at: 100, type, state: { vehicleId: 10 } }], 90));
      assertNoAuthorityPublication([{ at: 100, type: 'vehicleState', state: null },
        { at: 100, type: 'passengerState', state: { vehicleId: 10 } }], 90);
    });
    it('never treats independent GiveDamage as permission for victim loss after veto, or as a valid wall hit', () => {
      assert.throws(() => assertBlockedDamage('veto', { giveDelta: 1, takeDelta: 1 }));
      assert.throws(() => assertBlockedDamage('veto', { giveDelta: 2, takeDelta: 0 }));
      assert.throws(() => assertBlockedDamage('wall', { giveDelta: 1, takeDelta: 0 }));
    });
    it('rejects peer200/207/209, missing211 and false driveBy/weapon/key fields', () => {
      assert.throws(() => assertPeerPassenger([], expected));
      for (const type of ['foot', 'vehicle', 'unoccupied'])
        assert.throws(() => assertPeerPassenger([peer(), { type, playerId: 4 }], expected));
      for (const patch of [{ Keys: 0 }, { DriveBySeatAdditionalKeyWeapon: (29 << 8) | 1 },
        { DriveBySeatAdditionalKeyWeapon: (22 << 8) | 65 }, { VehicleID: 11 }])
        assert.throws(() => assertPeerPassenger([peer(patch)], expected));
    });
  });
  describe('positive cases', () => {
    it('accepts the actual authored barrel ray only when a real zone precedes actual solids', async () => {
      const s = await geometry(8, false);
      try { const sample = s.sample(); assert.equal(sample.exposed, true); assert.equal(sample.ped.bodypart, 3);
        assert.ok(Math.abs(sample.ped.toi - 3.8) < 1e-8); assert.ok(sample.world.toi > sample.ped.toi); }
      finally { s.physics.dispose(); }
    });
    it('accepts real passive peer211 while keeping separate real driver200 events legal', () => {
      assertPassengerAuthority([authority()], expected);
      assertPeerPassenger([peer(), { type: 'vehicle', playerId: 2 }], expected);
    });
    it('records the independent native shooter report while a vetoed bullet causes no victim TakeDamage', () => {
      assert.deepEqual(assertBlockedDamage('veto', { giveDelta: 1, takeDelta: 0 }), { giveDelta: 1, takeDelta: 0 });
      assert.deepEqual(assertBlockedDamage('wall', { giveDelta: 0, takeDelta: 0 }), { giveDelta: 0, takeDelta: 0 });
    });
    it('parses native key/primary/weapon evidence from independent pmcheck getters', () => {
      const line = '[pmcheck] player=4 tag=received-sync state=3 vehicle=10 seat=1 interior=0 pos=1,2,3 car=1,2,3 quat=1,0,0,0 velocity=0,0,0 keys=132 ud=0 lr=0 updates=0,10,0 health=100.00000 armour=0.00000 aimMode=53 weapon=29 ammo=30';
      const rows = nativeRows(line); assert.equal(rows.length, 1); assertPassengerAuthority(rows, expected);
    });
  });
});

const { MpHealth } = tsxRequire('../../opensa-main/packages/game/src/plugins/mp/mp-health.ts', __filename);
const shotEvidence = () => ({ shot: { weapon: 29, hitType: 1, hitId: 7 },
  callback: '[vcshot] player=4 weapon=29 type=1 hit=7 offset=0,0,0', victimId: 7, bodypart: 3,
  geometry: { exposed: true, ped: { bodypart: 3 } } });
const damageEvidence = (bodypart = 3) => ({ before: { health: 100, armour: 3 }, after: { health: 94.75, armour: 0 },
  authoredDamage: 25, bodypart,
  accepted: { weapon: 29, bodypart, healthBefore: 100, armourBefore: 3, healthAfter: 94.75, armourAfter: 0 },
  give: { weapon: 29, bodypart, amount: 8.3 }, take: { weapon: 29, bodypart, amount: 8.2 } });
describe('actual veto, wall identity and exact MP5 damage acceptance', () => {
  describe('negative cases', () => {
    it('rejects a vetoed world miss/wrong target/part even if callback count and zero damage would pass', () => {
      for (const patch of [{ shot: { weapon: 29, hitType: 0, hitId: 0 } },
        { callback: '[vcshot] player=4 weapon=29 type=0 hit=0 offset=0,0,0' },
        { callback: '[vcshot] player=4 weapon=29 type=1 hit=8 offset=0,0,0' },
        { geometry: { exposed: false, ped: { bodypart: 3 } } },
        { geometry: { exposed: true, ped: { bodypart: 9 } } }])
        assert.throws(() => assertPedBullet({ ...shotEvidence(), ...patch }));
    });
    it('rejects an unrelated real solid as3055 and missing/disabled/mismatched object identity', async () => {
      const s = await geometry(2, false);
      try {
        const decision = s.sample(), world = decision.world;
        const view = { world, decision, wall: { modelId: 3055, body: world.body, collision: { status: 'ready', bodies: 1 } } };
        for (const patch of [{ modelId: 560 }, { body: world.body + 1 }, { body: null },
          { collision: { status: 'disabled', bodies: 0 } }, { collision: { status: 'pending', bodies: 0 } }])
          assert.throws(() => assertWallGeometry({ ...view, wall: { ...view.wall, ...patch } }));
      } finally { s.physics.dispose(); }
    });
    it('rejects arbitrary health loss, armour bypass, head multiplier and incorrect native damage/part', () => {
      for (const patch of [{ after: { health: 99, armour: 3 } }, { after: { health: 91.75, armour: 3 } },
        { after: { health: 83.5, armour: 0 } }, { authoredDamage: 50 },
        { give: { weapon: 29, bodypart: 3, amount: 1 } }, { take: { weapon: 29, bodypart: 9, amount: 8.3 } }])
        assert.throws(() => assertMp5Damage({ ...damageEvidence(), ...patch }));
    });
  });
  describe('positive cases', () => {
    it('accepts the intended native ped veto geometry independently of absent relay/Give permission', () => {
      assertPedBullet(shotEvidence());
    });
    it('accepts exact real Rapier body identity for the ready3055 control', async () => {
      const s = await geometry(2, false);
      try { const decision = s.sample(); assertWallGeometry({ decision, world: decision.world,
        wall: { modelId: 3055, body: decision.world.body, collision: { status: 'ready', bodies: 1 } } }); }
      finally { s.physics.dispose(); }
    });
    it('matches actual MpHealth across every gun bodypart, including armour overflow and raw primary truncation', () => {
      for (let bodypart = 3; bodypart <= 9; bodypart++) {
        const evidence = damageEvidence(bodypart), health = new MpHealth({ 29: 8.25 }); health.setArmour(3);
        assert.equal(health.applyHit(29, bodypart), 8.25);
        evidence.after = { health: health.health(), armour: health.armour() };
        const expected = assertMp5Damage(evidence);
        assert.equal(expected.health, 94.75); assert.equal(expected.primaryHealth, 94); assert.equal(expected.primaryArmour, 0);
      }
      assert.deepEqual(damageRows('[dmg] take 7 from 4 amount=8.3 weapon=29 bodypart=3', 4, 7, true), [{ amount: 8.3, weapon: 29, bodypart: 3 }]);
    });
  });
});

describe('claimed carrying-car collision ownership', () => {
  const registry = () => ({vehicleId:9,status:'ready',authored:true,claimed:true,enabled:false,body:4,twinBody:5});
  const active = () => ({vehicleId:9,passenger:true,seated:true,authoredCollision:true,body:5});
  it('rejects missing, mismatched, nonauthored or unseated physical twin and a duplicate enabled wrapper', () => {
    for (const value of [null,{...active(),body:6},{...active(),vehicleId:10},{...active(),authoredCollision:false},{...active(),passenger:false},{...active(),seated:false}])
      assert.throws(()=>carryingSource(registry(),value,9));
    assert.throws(()=>carryingSource({...registry(),enabled:true},active(),9));
    assert.throws(()=>carryingSource({...registry(),claimed:false},null,9));
  });
  it('selects the actual retained authored physical body hit by Rapier after wrapper retirement', async () => {
    const physics = new PhysicsWorld(await initRapier());
    try {
      const wrapper=physics.createStaticBox([0,2,1],[.5,.2,.5]);
      const twin=physics.createStaticBox([0,3,1],[.5,.2,.5]);
      physics.setBodyEnabled(wrapper,false); physics.step(1/60);
      const selected=carryingSource({...registry(),body:wrapper,twinBody:twin},{...active(),body:twin},9);
      assert.equal(selected.body,twin);assert.equal(selected.wrapperBody,wrapper);
      assert.equal(physics.raycast([0,0,1],[0,1,0],5).body,selected.body);
      assert.notEqual(selected.body,wrapper);
    } finally {physics.dispose();}
  });
  it('retains the actual enabled unclaimed wrapper without inventing a local twin',()=>{
    const selected=carryingSource({...registry(),claimed:false,enabled:true},null,9);
    assert.equal(selected.body,4);assert.equal(selected.owner,'remote-wrapper');
  });
});

describe('peer on-foot compression is distinct from raw native primary bytes', () => {
  const event = (health,armour,playerId=7) => ({type:'foot',playerId,data:{HealthArmour:{x:health,y:armour}}});
  it('rejects raw94, stale100, unrelated player and vacuous observations for expected raw94/0',()=>{
    for(const rows of [[event(94,0)],[event(100,0)],[event(98,0,8)],[]])
      assert.throws(()=>assertPeerFootVitals(rows,{playerId:7,primaryHealth:94,primaryArmour:0}));
  });
  it('requires exact compressed boundaries including94→98,3→7 and99→100',()=>{
    for(const [raw,compressed] of [[0,0],[1,7],[7,7],[8,14],[94,98],[98,98],[99,100],[100,100]]){
      const result=assertPeerFootVitals([event(compressed,compressed)],{playerId:7,primaryHealth:raw,primaryArmour:raw});
      assert.equal(result.health,compressed);assert.equal(result.armour,compressed);assert.equal(result.observations,1);
    }
    assert.equal(assertPeerFootVitals([event(98,0)],{playerId:7,primaryHealth:94,primaryArmour:0}).health,98);
  });
});


describe('native wall-only fixture preserves actual target placement', () => {
  const expected = { playerId: 7, objectId: 6, position: [2449.55,-1654.79,13.22469] };
  const marker = (before='2449.55000,-1654.79000,13.22469', after=before, state=1) =>
    `[playwallkeep] player=7 object=6 model=3055 state=${state} before=${before} after=${after}`;
  describe('negative cases', () => {
    it('rejects absent/duplicate, wrong identity, seated, relocated and nonfinite native observations', () => {
      for (const logs of ['', marker()+'\n'+marker(), marker().replace('object=6','object=8'), marker(undefined,undefined,3),
        marker('2450.00000,-1655.00000,13.22469'), marker(undefined,'2449.56000,-1654.79000,13.22469'),
        marker('NaN,-1654.79000,13.22469')]) assert.throws(() => assertWallPreserved(logs,expected));
    });
  });
  describe('positive cases', () => {
    it('accepts one independent native on-foot getter with unchanged actual positioned body', () => {
      const result=assertWallPreserved(marker(),expected);assert.deepEqual(result.before,expected.position);
      assert.deepEqual(result.after,result.before);
    });
  });
});


describe('bounded real spread misses never become accepted geometry', () => {
  const miss = () => ({ shooterId:4,shot:{weapon:29,hitType:0,hitId:0},
    callback:'[vcshot] player=4 weapon=29 type=0 hit=0 offset=0,0,1',
    geometry:{exposed:false,reason:'no-ped',ped:null,world:null},
    before:{health:100,armour:3},after:{health:100,armour:3},giveDelta:0,takeDelta:0,acceptedCount:0 });
  describe('negative cases', () => {
    it('rejects unproven native callbacks, ped hits, geometry hits, intervening solids and any damage', () => {
      for(const patch of [{callback:''},{shooterId:5},{callback:'[vcshot] player=4 weapon=29 type=1 hit=7 offset=0,0,0'},
        {shot:{weapon:29,hitType:1,hitId:7}},{shot:{weapon:22,hitType:0,hitId:0}},
        {geometry:{exposed:true,reason:'exposed',ped:{bodypart:9},world:null}},
        {geometry:{exposed:false,reason:'world-col',ped:{bodypart:9},world:{body:8}}},
        {geometry:{exposed:false,reason:'no-ped',ped:null,world:{body:8}}},
        {after:{health:99,armour:3}},{after:{health:100,armour:2}},{giveDelta:1},{takeDelta:1},{acceptedCount:1}])
        assert.throws(()=>assertSpreadMiss({...miss(),...patch}));
    });
    it('rejects wrong wall model, collision lifetime and body even for a genuine no-ped spread ray',()=>{
      const wall={modelId:3055,body:8,collision:{status:'ready',bodies:1}};
      const geometry={exposed:false,reason:'no-ped',ped:null,world:{body:8}};
      for(const patch of [{modelId:560},{body:9},{body:null},{collision:{status:'disabled',bodies:0}}])
        assert.throws(()=>assertSpreadMiss({...miss(),geometry,wall:{...wall,...patch}}));
    });
  });
  describe('positive cases',()=>{
    it('records only diagnostic nonacceptance for an actual native no-damage spread miss',()=>{
      assert.deepEqual(assertSpreadMiss(miss()),{reason:'actual-published-spread-miss',accepted:false});
    });
    it('requires the exact retained authored wall for the separate diagnostic wall miss',()=>{
      const data={...miss(),geometry:{exposed:false,reason:'no-ped',ped:null,world:{body:8}},
        wall:{modelId:3055,body:8,collision:{status:'ready',bodies:1}}};
      assert.equal(assertSpreadMiss(data).accepted,false);
      assert.throws(()=>assertWallGeometry({wall:data.wall,world:data.geometry.world,decision:data.geometry}),
        'An actual spread miss can never satisfy strict HAnim-behind-wall acceptance');
    });
  });
});
