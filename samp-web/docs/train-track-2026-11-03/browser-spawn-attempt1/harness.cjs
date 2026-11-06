/** Two-client local initial train placement; no driving, no wire injection. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../../..');const {chromium}=require(path.join(root,'opensa-main/node_modules/playwright'));
const out=process.env.ENGINE_PROOF_OUTPUT_DIR;assert.ok(out&&!fs.existsSync(out),'fresh output required');
for(const f of ['/tmp/samp-overnight.lock','/tmp/verify-public-run.lock'])assert.ok(!fs.existsSync(f),`${f} exists`);
fs.mkdirSync(out,{recursive:true});const lock='/tmp/samp-overnight.lock';fs.writeFileSync(lock,JSON.stringify({pid:process.pid,owner:'train-initial-placement',output:out}),{flag:'wx'});
const hashes=()=>{const a=[];const visit=d=>{for(const e of fs.readdirSync(path.join(root,d),{withFileTypes:true})){const n=path.join(d,e.name);if(e.isDirectory())visit(n);else if(e.isFile())a.push(n);}};for(const d of ['opensa-main/packages/game/src','opensa-main/apps/web/src','samp-web/src'])visit(d);a.push('omp-server/gamemodes/derby.pwn','omp-server/gamemodes/derby.amx','opensa-main/static/games/original-extend-0.2.0/manifest.json');return Object.fromEntries(a.sort().map(n=>[n,createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]));};
const proof={startedAt:new Date().toISOString(),scope:'Local fixture RPC 164 initial train placement, no driving or rail ownership.',before:hashes(),errors:[],screenshots:[],phases:[],completed:false};
const save=()=>fs.writeFileSync(path.join(out,'proof.json'),JSON.stringify(proof,null,2));let browser,contexts=[],pages=[];
const boot=async(page,nick)=>{page.on('pageerror',e=>proof.errors.push({nick,message:e.message}));await page.goto('http://localhost:5173');await page.getByRole('button',{name:'Run Extended SA [local only]'}).click();const ok=page.getByRole('button',{name:'OK',exact:true});if(await ok.isVisible().catch(()=>false))await ok.click();await page.waitForFunction(()=>!!window.__opensaMp?.trainPlacement,null,{timeout:180000});await page.evaluate(()=>document.querySelector('button[aria-label="Dismiss"]')?.click());await page.locator('input[placeholder="nickname"]').fill(nick);await page.getByRole('button',{name:'Connect',exact:true}).first().click();await page.getByRole('button',{name:'SPAWN',exact:true}).click();await page.waitForFunction(()=>window.__opensaMp.session().session==='spawned',null,{timeout:60000});};
const command=async(page,value)=>{const input=page.locator('input[placeholder^="T to chat"]');await input.fill(value);await input.press('Enter');};
const shot=async(page,name)=>{await page.screenshot({path:path.join(out,name)});proof.screenshots.push(name);save();};
(async()=>{try{
 browser=await chromium.launch({executablePath:'/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',headless:true,args:['--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
 contexts=await Promise.all([0,1].map(()=>browser.newContext({viewport:{width:1280,height:800}})));pages=await Promise.all(contexts.map(c=>c.newPage()));
 const suffix=String(Date.now()).slice(-5);await boot(pages[0],'TrainA'+suffix);await boot(pages[1],'TrainB'+suffix);await command(pages[1],'/trainwatch');await pages[1].waitForTimeout(1500);
 for(const model of [537,538,449]){
  await command(pages[0],`/trainsetup ${model}`);
  for(const page of pages)await page.waitForFunction(m=>window.__opensaMp.trainPlacement().some(t=>t.modelId===m&&t.applied===true),model,{timeout:60000});
  await pages[0].waitForTimeout(1000);const sample=await Promise.all(pages.map(p=>p.evaluate(m=>({session:window.__opensaMp.session(),character:window.__opensaMp.character(),events:window.__opensaMp.trainPlacement().filter(x=>x.modelId===m),pool:Array.from(window.__opensaMp.mp.vehiclesOf().values()).filter(x=>x.ModelID===m)}),model)));
  proof.phases.push({model,sample});save();await shot(pages[0],`${model}-owner.png`);await shot(pages[1],`${model}-observer.png`);
 }
 assert.deepEqual(proof.errors,[]);proof.completed=true;
}catch(e){proof.failure=e.stack||String(e);for(let i=0;i<pages.length;i++)await shot(pages[i],`failure-${i}.png`).catch(()=>{});process.exitCode=1;
}finally{for(const p of pages)await p.evaluate(()=>window.__opensaMp?.mp.disconnect()).catch(()=>{});for(const c of contexts)await c.close().catch(()=>{});if(browser)await browser.close().catch(()=>{});proof.after=hashes();proof.drift=Object.keys(proof.before).filter(k=>proof.before[k]!==proof.after[k]);if(proof.drift.length||Object.keys(proof.before).length!==Object.keys(proof.after).length){proof.completed=false;process.exitCode=1;}proof.finishedAt=new Date().toISOString();save();try{if(JSON.parse(fs.readFileSync(lock,'utf8')).pid===process.pid)fs.unlinkSync(lock);}catch{}}})();
