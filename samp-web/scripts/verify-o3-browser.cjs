/**
 * O3 browser regression proof against the running local stack.
 * Finish headless proofs sequentially first (shared server), from samp-web/:
 *   npm run proof:scoreboard
 *   npm run proof:vehicles2
 *   npm run proof:markers
 * Then start the walker FIRST in a separate terminal:
 *   node --import tsx scripts/verify-walker.ts o3walker 300
 * Run the browser verifier while that walker remains connected:
 *   node scripts/verify-o3-browser.cjs | tee /tmp/o3-browser-proof.log
 *
 * Requires the sibling opensa-main Playwright installation and local services
 * on ports 5173, 3001, 8765, and 7777. OPENSA_BROWSER_EXECUTABLE optionally
 * selects a browser; otherwise use installed macOS Brave or Playwright's default.
 * Set O3_WALKER_NAME when using a different walker nickname (default: o3walker).
 *
 * Writes /tmp/o3-browser-proof.json, /tmp/o3-browser-proof.png,
 * /tmp/o3-browser-mobile.png, and /tmp/o3-browser-interior.png. Failures also
 * capture /tmp/o3-browser-failure.png. Server logs remain the RPC oracle.
 */
const path=require('node:path');
const {chromium}=require(path.join(__dirname,'../../opensa-main/node_modules/playwright'));
const fs=require('node:fs');
const assert=require('node:assert/strict');
const bravePath='/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const executablePath=process.env.OPENSA_BROWSER_EXECUTABLE || (fs.existsSync(bravePath) ? bravePath : undefined);
const walkerName=process.env.O3_WALKER_NAME || 'o3walker';
const result={startedAt:new Date().toISOString(),samples:[],commands:[],errors:[]};
const out=x=>console.log(JSON.stringify(x));
// Non-vacuous radar geometry: enough pixels were sampled, the canvas has the 118:100 box, the corner outside the ring is transparent
// (not an opaque 256x256 square) and a point at 0.9 of the horizontal radius (outside a circle of the vertical radius) is painted (an ellipse).
const assertRadarGeometry=sample=>{const p=sample.radarPixels;assert.ok(p,'radar canvas missing');assert.ok(p.sampled>=100,'radar sampling covered too few pixels: '+p.sampled);assert.ok(p.aspectOk,'radar canvas is not the 118:100 box: '+p.width+'x'+p.height);assert.equal(p.cornerAlpha,0,'radar canvas corner is painted (old square/circle canvas?)');assert.ok(p.wideEdgeAlpha>0,'radar is not the wide 94x76 ellipse (point at 0.9 of its half width is empty)');};
(async()=>{
 const browser=await chromium.launch({executablePath,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 const context=await browser.newContext({viewport:{width:1280,height:800}});
 const page=await context.newPage();
 page.on('pageerror',e=>{result.errors.push(e.message);out({pageerror:e.message});});
 const command=async text=>{await page.locator('input').filter({visible:true}).last().fill(text);await page.locator('input').filter({visible:true}).last().press('Enter');result.commands.push({text,at:new Date().toISOString()});out({command:text});await page.waitForTimeout(450);};
 const wait=async fn=>page.waitForFunction(fn,null,{timeout:15000});
 const sample=async tag=>{
  const row=await page.evaluate(()=>{
   const radar=window.__opensaRadar?.snapshot();
   const canvas=document.querySelector('[data-testid="radar-canvas"]');
   // The radar canvas is the native 118x100-unit ellipse box (236x200 px at 2 px/unit, larger on HiDPI), NOT a 256x256 circle:
   // sample the map ellipse (94x76 units) between 0.3 and 0.85 of its radius so the local arrow (centre), the rim blips and the
   // ring are excluded, in canvas-relative units so a resized backing store still works.
   let radarPixels=null;
   const context=canvas?.getContext('2d');
   if(canvas&&context){
    const w=canvas.width,h=canvas.height,u=w/118,cx=w/2,cy=h/2,rx=47*u,ry=38*u;
    const data=context.getImageData(0,0,w,h).data;
    const px=(x,y)=>{const i=(Math.min(h-1,Math.max(0,Math.round(y)))*w+Math.min(w-1,Math.max(0,Math.round(x))))*4;return [...data.slice(i,i+4)];};
    const colors=new Set();let sampled=0;const step=Math.max(3,Math.round(3.5*u));
    for(let y=0;y<h;y+=step)for(let x=0;x<w;x+=step){const n=Math.hypot((x-cx)/rx,(y-cy)/ry);if(n>0.3&&n<0.85){sampled++;colors.add(px(x,y).join(','));}}
    radarPixels={uniqueColors:colors.size,sampled,width:w,height:h,aspectOk:Math.abs(w*100-h*118)<=118,cornerAlpha:px(2,2)[3],wideEdgeAlpha:px(cx+0.9*rx,cy)[3]};
   }
   const icon=document.querySelector('[data-testid="weapon-icon"]');
   const vitals=document.querySelector('[data-testid="hud-vitals"]');
   const rect=el=>el?{x:el.getBoundingClientRect().x,y:el.getBoundingClientRect().y,width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}:null;
   const chat=document.querySelector('input[placeholder^="chat"]')?.parentElement;
   return {radar,rigs:window.__opensaRigs?.snapshot(),players:window.__opensaMp?.players(),session:window.__opensaMp?.session(),icon:icon?{state:icon.dataset.iconState,id:icon.dataset.weaponId,rect:rect(icon)}:null,vitals:vitals?{health:Number(vitals.dataset.health),armour:Number(vitals.dataset.armour)}:null,radarPixels,rects:{radar:rect(document.querySelector('[data-testid="radar"]')),chat:rect(chat),wanted:rect(document.querySelector('[data-testid="wanted-stars"]')),connection:rect(document.querySelector('[data-testid="mp-connection-panel"]')),vitals:rect(vitals)}};
  });
  const value={tag,at:new Date().toISOString(),...row};result.samples.push(value);out(value);return value;
 };
 try{
  await page.goto('http://localhost:5173');
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Run Extended SA')).click());
  await page.waitForTimeout(500);
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='OK')?.click());
  await page.waitForFunction(()=>!!window.__opensaRadar&&!!window.__opensaMp,null,{timeout:90000});
  const offline=await sample('offline');assert.equal(offline.radar.visible,false);
  await page.evaluate(nick=>{const input=document.querySelector('input[placeholder="nickname"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,nick);input.dispatchEvent(new Event('input',{bubbles:true}));},'o3vp'+Date.now().toString().slice(-6));
  await page.waitForTimeout(200);
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Connect').click());
  await wait(()=>[...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='SPAWN'));
  const selecting=await sample('class-selection');assert.equal(selecting.radar.visible,false);
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='SPAWN').click());
  await page.waitForFunction(name=>{const s=window.__opensaRadar?.snapshot();return s?.visible&&s.tiles.loaded.length>0&&s.blips.some(x=>x.kind==='player'&&x.name===name)&&document.querySelector('[data-testid="weapon-icon"]')?.dataset.iconState==='loaded';},walkerName,{timeout:25000});
  await page.waitForTimeout(1500);
  await page.waitForFunction(name=>window.__opensaRigs?.snapshot().players.some(x=>x.name===name&&x.hasRig&&x.clip==='walk_civi'&&x.source==='locomotion'),walkerName,{timeout:15000});
  const first=await sample('spawned');
  assertRadarGeometry(first);
  assert.ok(first.radarPixels.uniqueColors>20,'radar terrain did not draw textured pixels');
  assert.equal(first.radar.tiles.failed.length,0);assert.equal(first.icon.id,'22');assert.equal(first.icon.state,'loaded');
  const rig1=first.rigs.players.find(x=>x.name===walkerName);assert.ok(rig1?.hasRig);assert.equal(rig1.clip,'walk_civi');
  await page.waitForTimeout(1500);const second=await sample('walker-moved');
  const a=first.radar.blips.find(x=>x.name===walkerName),b=second.radar.blips.find(x=>x.name===walkerName);
  assert.ok(Math.hypot(b.x-a.x,b.y-a.y)>0.001,'remote radar blip did not move');assert.ok(second.rigs.players.find(x=>x.name===walkerName).rigClockMs>rig1.rigClockMs);
  await command('/face 90');await wait(()=>Math.abs(window.__opensaRadar.snapshot().headingRadians-Math.PI/2)<0.15);await sample('facing-west');
  await command('/icon');await wait(()=>window.__opensaRadar.snapshot().blips.some(x=>x.kind==='icon'));const icon=await sample('map-icon');assert.ok(icon.radar.blips.find(x=>x.key==='icon:1').x>0,'east icon is not right of origin');
  await command('/cp');await command('/racecp');await wait(()=>{const b=window.__opensaRadar.snapshot().blips;return b.some(x=>x.kind==='checkpoint')&&b.some(x=>x.kind==='race');});await sample('checkpoints');
  await command('/cpoff');await wait(()=>!window.__opensaRadar.snapshot().blips.some(x=>x.kind==='checkpoint'||x.kind==='race'));await sample('checkpoints-cleared');
  await command('/gz');await wait(()=>window.__opensaRadar.snapshot().gangZones.length>0);await sample('gang-zones');
  await command('/gzh');await wait(()=>window.__opensaRadar.snapshot().gangZones.length===0);
  await command('/iconh');await wait(()=>!window.__opensaRadar.snapshot().blips.some(x=>x.kind==='icon'));await sample('icon-removed');
  await command('/vitals 42 77');await wait(()=>{const e=document.querySelector('[data-testid="hud-vitals"]');return e?.dataset.health==='42'&&e.dataset.armour==='77';});await sample('scripted-vitals');
  await command('/wanted 3');const wanted=await page.locator('span').filter({hasText:/^★$/}).evaluateAll(xs=>xs.map(x=>getComputedStyle(x).color));assert.equal(wanted.filter(x=>x==='rgb(225, 225, 225)').length,3);result.wantedColors=wanted;
  await command('/armed 0');await wait(()=>{const e=document.querySelector('[data-testid="weapon-icon"]');return e?.dataset.weaponId==='0'&&e.dataset.iconState==='loaded';});await sample('fist-icon');
  await command('/armed 22');await wait(()=>{const e=document.querySelector('[data-testid="weapon-icon"]');return e?.dataset.weaponId==='22'&&e.dataset.iconState==='loaded';});
  await command('/pedanim');await page.waitForFunction(name=>window.__opensaRigs.snapshot().players.some(x=>x.name===name&&x.source==='scripted'&&x.clip==='handsup'),walkerName,{timeout:10000});await sample('o2-animation-regression');
  await command('/pedanimc');
  await command('/actor');await wait(()=>window.__opensaRigs.snapshot().actors.some(x=>x.hasRig));await command('/actanim2');await wait(()=>window.__opensaRigs.snapshot().actors.some(x=>x.hasRig&&x.clip==='handsup'&&x.source==='scripted'));await sample('authored-actor-rig');
  await command('/int 5');await wait(()=>window.__opensaRadar.snapshot().interior===5);const indoor=await sample('interior-neutral');assertRadarGeometry(indoor);assert.ok(indoor.radarPixels.uniqueColors<10,'interior still draws outdoor tiles');await page.screenshot({path:'/tmp/o3-browser-interior.png'});
  await command('/int 0');await wait(()=>{const s=window.__opensaRadar.snapshot();return s.interior===0&&s.tiles.loaded.includes(118)&&Math.abs(s.origin.x-2495)<10&&Math.abs(s.origin.y+1675)<10;});const ganton=await sample('ganton-tiles');assertRadarGeometry(ganton);assert.ok(ganton.radarPixels.uniqueColors>20);assert.equal(ganton.radar.tiles.failed.length,0);
  await command('/icon');await command('/cp');await command('/racecp');await command('/vitals 72 55');await command('/camoff');
  await page.evaluate(()=>{document.activeElement?.blur();[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='Dismiss'||x.title==='Dismiss'||x.textContent==='×')?.click();});
  await page.screenshot({path:'/tmp/o3-browser-proof.png'});await sample('final-desktop');
  await page.setViewportSize({width:390,height:700});await page.waitForTimeout(600);const small=await sample('mobile-portrait');
  assert.ok(small.rects.radar.x>=0&&small.rects.radar.x+small.rects.radar.width<=390);if(small.rects.chat)assert.ok(small.rects.chat.y+small.rects.chat.height<=small.rects.radar.y,'chat overlaps radar');
  assert.ok(small.rects.wanted.y+small.rects.wanted.height<=small.rects.chat.y,'chat covers wanted stars');assert.ok(small.rects.connection.x+small.rects.connection.width<=small.rects.vitals.x,'connection panel covers vitals');assert.ok(small.rects.connection.x+small.rects.connection.width<=small.icon.rect.x,'connection panel covers weapon icon');
  await page.screenshot({path:'/tmp/o3-browser-mobile.png'});
  await page.setViewportSize({width:640,height:360});await page.waitForTimeout(600);const landscape=await sample('small-landscape');if(landscape.rects.chat)assert.ok(landscape.rects.chat.y+landscape.rects.chat.height<=landscape.rects.radar.y,'landscape chat overlaps radar');
  await page.setViewportSize({width:1280,height:800});
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Disconnect').click());
  await wait(()=>{const s=window.__opensaRadar.snapshot();return !s.visible&&s.blips.length===0&&s.gangZones.length===0;});await sample('disconnected');
  assert.equal(result.errors.length,0,'browser page errors');result.completed=true;
 }catch(e){result.error=e.stack;out({error:e.message});await sample('failure').catch(()=>{});await page.screenshot({path:'/tmp/o3-browser-failure.png',timeout:5000}).catch(()=>{});}
 finally{fs.writeFileSync('/tmp/o3-browser-proof.json',JSON.stringify(result,null,2));await browser.close();process.exitCode=result.completed?0:1;}
})();
