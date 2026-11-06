/** Isolated browser proof of VFS rail loading/interpolation, not train gameplay.
 * Requires Vite :5173 + assets :3001; run serially with caffeinate -dimsu.
 * Output directory must be fresh. No account, fixture or UDP server is used. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const root = path.resolve(__dirname, '../../..');
const {chromium} = require(path.join(root, 'opensa-main/node_modules/playwright'));
const out = process.env.ENGINE_PROOF_OUTPUT_DIR;
assert.ok(out && !fs.existsSync(out), 'fresh ENGINE_PROOF_OUTPUT_DIR required');
for (const lock of ['/tmp/samp-overnight.lock', '/tmp/verify-public-run.lock']) assert.ok(!fs.existsSync(lock), `${lock} exists`);
fs.mkdirSync(out, {recursive:true});
const lock = '/tmp/samp-overnight.lock';
fs.writeFileSync(lock, JSON.stringify({pid:process.pid, owner:'train-rail-body-browser', output:out}), {flag:'wx'});
const hashes = () => {
 const files=[];
 const visit=(dir)=>{ for (const e of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {const n=path.join(dir,e.name); if(e.isDirectory()) visit(n); else if(e.isFile()) files.push(n);}};
 for(const dir of ['opensa-main/packages/game/src','opensa-main/apps/web/src','samp-web/src']) visit(dir);
 files.push('opensa-main/packages/vfs/src/vfs.ts','opensa-main/static/games/original-extend-0.2.0/manifest.json','opensa-main/static/games/original-extend-0.2.0/data-2c4a715cf5d3.zip');
 return Object.fromEntries(files.sort().map(n=>[n,createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]));
};
const proof={startedAt:new Date().toISOString(),scope:'Standalone train rail body using real VFS tracks in Brave; no game train integration.',before:hashes(),errors:[],screenshots:[],completed:false};
const save=()=>fs.writeFileSync(path.join(out,'proof.json'),JSON.stringify(proof,null,2));
let browser,context,page;
(async()=>{
 try {
  browser=await chromium.launch({executablePath:'/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',headless:true,args:['--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
  context=await browser.newContext({viewport:{width:1280,height:800}}); page=await context.newPage();
  page.on('pageerror',e=>proof.errors.push(e.message));
  await page.goto('http://127.0.0.1:5173/',{waitUntil:'domcontentloaded'});
  proof.result=await page.evaluate(async()=>{
   const {Vfs}=await import('/packages/vfs/src/vfs.ts');
   const {loadTrainTracks,projectTrainOnTrack,trainTrackPosition,TRAIN_TRACK_FILES}=await import('/packages/game/src/vehicle/train-track.ts');
   const {trainRailBodyPose,stepTrainRailBody}=await import('/packages/game/src/vehicle/train-rail-body.ts');
   const response=await fetch('http://127.0.0.1:3001/games/original-extend-0.2.0/data-2c4a715cf5d3.zip');
   if(!response.ok) throw Error('asset HTTP '+response.status);
   const bytes=new Uint8Array(await response.arrayBuffer());
   const vfs=new Vfs(); let ensureCalls=0;
   vfs.setCatalog([...TRAIN_TRACK_FILES],async()=>{ensureCalls++;vfs.addChunk('data','data-2c4a715cf5d3.zip',bytes);});
   const tracks=await loadTrainTracks(vfs); const probes=tracks.map(t=>t.nodes[0].position.map((v,i)=>(v+t.nodes[1].position[i])/2)); const projections=tracks.map((t,i)=>projectTrainOnTrack(t,probes[i],4));
   const rail=tracks[0]; let body=trainRailBodyPose(rail,{speed:0,distance:rail.nodes[330].distance},4,0.75,true); const motion=[body];
   for(let i=0;i<600;i++) {body=stepTrainRailBody(rail,body,{length:4,height:0.75,clockwise:true,accelerate:256,brake:0,carriagesPulled:0,seconds:1/60});motion.push(body);}
   if(!body || body.state.distance<=motion[0].state.distance || body.state.speed<=0) throw Error('rail movement failed');
   document.body.innerHTML='<canvas width="1280" height="800"></canvas>';
   document.body.style.cssText='margin:0;background:#101820';
   const ctx=document.querySelector('canvas').getContext('2d'); ctx.fillStyle='#101820';ctx.fillRect(0,0,1280,800);ctx.font='20px sans-serif';
   const results=[];
   for(let i=0;i<tracks.length;i++){
    const track=tracks[i], left=(i%2)*640,top=Math.floor(i/2)*400;
    const xs=track.nodes.map(n=>n.position[0]),ys=track.nodes.map(n=>n.position[1]);
    const minx=Math.min(...xs),maxx=Math.max(...xs),miny=Math.min(...ys),maxy=Math.max(...ys),scale=Math.min(540/(maxx-minx||1),300/(maxy-miny||1));
    const pt=p=>[left+50+(p[0]-minx)*scale,top+350-(p[1]-miny)*scale];
    ctx.strokeStyle='#7fd3ff';ctx.lineWidth=1.2;ctx.beginPath(); track.nodes.forEach((n,j)=>{const [x,y]=pt(n.position);j?ctx.lineTo(x,y):ctx.moveTo(x,y);});ctx.closePath();ctx.stroke();
    const samples=[0,.25,.5,.75,1].map(t=>trainTrackPosition(track,track.totalDistance*t));
    for(const p of samples){const [x,y]=pt(p);ctx.fillStyle='#ffc35c';ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.fill();}
    if(i===0){const [mx,my]=pt(body.position);ctx.fillStyle='#ff4050';ctx.beginPath();ctx.arc(mx,my,7,0,Math.PI*2);ctx.fill();ctx.fillStyle='#fff';ctx.fillText('Rail body: 600 steps; speed '+body.state.speed.toFixed(3)+' m/frame',left+20,top+55);}
    const [qx,qy]=pt(probes[i]);ctx.strokeStyle='#ff5188';ctx.lineWidth=3;ctx.beginPath();ctx.arc(qx,qy,9,0,Math.PI*2);ctx.stroke(); ctx.fillStyle='#fff';ctx.fillText(`${TRAIN_TRACK_FILES[i]} · ${track.nodes.length} nodes · ${track.totalDistance.toFixed(1)} m`,left+20,top+28);
    results.push({name:TRAIN_TRACK_FILES[i],nodes:track.nodes.length,total:track.totalDistance,first:track.nodes[0],samples});
   }
   return {ensureCalls,chunkBytes:bytes.length,residency:vfs.residency,tracks:results,probes,projections,motion};
  });
  assert.deepEqual(proof.result.projections.map(x=>x?.segmentIndex),[0,0,0,0]); for(const p of proof.result.projections) assert.ok(Math.abs(p.fraction-.5)<0.00001); assert.equal(proof.result.ensureCalls,1); assert.deepEqual(proof.result.tracks.map(t=>t.nodes),[926,67,300,656]);
  for(const t of proof.result.tracks) assert.deepEqual(t.samples[0],t.samples[4]);
  await page.screenshot({path:path.join(out,'tracks.png')});proof.screenshots.push('tracks.png');
  assert.ok(proof.result.motion[600].state.distance>proof.result.motion[0].state.distance);assert.deepEqual(proof.errors,[]);proof.completed=true;
 } catch(e){proof.failure=e.stack||String(e);if(page){await page.screenshot({path:path.join(out,'failure.png')}).then(()=>proof.screenshots.push('failure.png')).catch(()=>{});}process.exitCode=1;}
 finally {
  if(context) await context.close().catch(()=>{});if(browser) await browser.close().catch(()=>{});
  proof.finishedAt=new Date().toISOString();proof.after=hashes();proof.drift=Object.keys(proof.before).filter(k=>proof.before[k]!==proof.after[k]);
  if(proof.drift.length||Object.keys(proof.before).length!==Object.keys(proof.after).length){proof.completed=false;process.exitCode=1;}
  save();try{if(JSON.parse(fs.readFileSync(lock,'utf8')).pid===process.pid)fs.unlinkSync(lock);}catch{}
 }
})();
