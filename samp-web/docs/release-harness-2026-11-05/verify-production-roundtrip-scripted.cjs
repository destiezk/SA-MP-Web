// Scripted production round trip (2026-11-06): serves opensa-main/dist, launches headless Brave with --mute-audio (no showDirectoryPicker, so the
// webkitdirectory fallback is used through Playwright's filechooser event), picks the GTA folder, waits for CLICK TO PLAY, connects through the UI to
// <host>:7777 via the gateway on 127.0.0.1:8765, clicks SPAWN. Usage: node verify-production-roundtrip-scripted.cjs <screenshot dir> <host ip>.
// Not an acceptance gate: no lock, no source-hash pinning, OS file cache is warm (not a cold-disk measurement).
const http=require('http'),fs=require('fs'),path=require('path');
const {chromium}=require('/Users/roman/Downloads/SA webasm/opensa-main/node_modules/playwright');
const dist='/Users/roman/Downloads/SA webasm/opensa-main/dist',GTA='/Users/roman/Downloads/SA webasm/GTA San Andreas',SP=process.argv[2],HOST=process.argv[3];
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.ico':'image/x-icon','.ttf':'font/ttf','.webmanifest':'application/manifest+json'};
const srv=http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);let f=path.join(dist,p==='/'?'index.html':p);if(!f.startsWith(dist)||!fs.existsSync(f)||fs.statSync(f).isDirectory())f=path.join(dist,'index.html');r.setHeader('Content-Type',types[path.extname(f)]||'application/octet-stream');fs.createReadStream(f).pipe(r);});
const text=pg=>pg.evaluate(()=>document.body.innerText.replace(/\s+/g,' ').slice(0,500));
(async()=>{
 await new Promise(r=>srv.listen(0,'127.0.0.1',r));
 const b=await chromium.launch({executablePath:'/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',headless:true,args:['--mute-audio']});
 const ctx=await b.newContext({viewport:{width:1280,height:800}});const pg=await ctx.newPage();
 const cdp=await ctx.newCDPSession(pg);await cdp.send('Performance.enable');
 const errs=[];pg.on('pageerror',e=>errs.push('pageerror '+e));pg.on('console',m=>{if(m.type()==='error')errs.push(m.text().slice(0,200))});
 await pg.goto(`http://127.0.0.1:${srv.address().port}/`);
 await pg.getByText('RUN SAN ANDREAS [LOCAL ONLY]').click();await pg.waitForTimeout(800);
 const t0=Date.now();
 const [chooser]=await Promise.all([pg.waitForEvent('filechooser'),pg.getByText('Choose game folder').click()]);
 await chooser.setFiles(GTA);
 await pg.waitForFunction(()=>/CLICK TO PLAY/i.test(document.body.innerText),null,{timeout:300000});
 const loadMs=Date.now()-t0;
 const stats=await pg.evaluate(()=>{try{return window.__opensaAssets&&window.__opensaAssets.snapshot&&window.__opensaAssets.snapshot().local}catch(e){return String(e)}});
 const perf=await cdp.send('Performance.getMetrics');const m=Object.fromEntries(perf.metrics.map(x=>[x.name,x.value]));
 console.log('COLD LOAD',JSON.stringify({loadMs,jsHeapUsedMB:Math.round(m.JSHeapUsedSize/1048576),jsHeapTotalMB:Math.round(m.JSHeapTotalSize/1048576),local:(stats&&typeof stats==='object')?Object.fromEntries(Object.entries(stats).filter(([k,v])=>typeof v==='number')):stats}));
 await pg.screenshot({path:SP+'/rt-1-loaded.png'});
 // connection UI
 await pg.getByText('Connection settings').click().catch(()=>{});
 const addr=pg.getByLabel('Server address');await addr.fill(HOST+':7777');
 const bridge=pg.locator('[data-testid="mp-bridge-url"]');if(await bridge.count()){console.log('bridge field =',await bridge.inputValue())}
 await pg.getByRole('button',{name:'Connect',exact:true}).click();
 let last='';for(let i=0;i<25;i++){await pg.waitForTimeout(2000);const t=await text(pg);if(t!==last){console.log(`+${(i+1)*2}s`,t.slice(0,300));last=t}}
 await pg.screenshot({path:SP+'/rt-2-connected.png'});
 await pg.getByRole('button',{name:/^spawn$/i}).first().click().catch(e=>console.log('spawn click failed',e.message.slice(0,80)));
 await pg.waitForTimeout(9000);console.log('AFTER SPAWN',await text(pg));await pg.screenshot({path:SP+'/rt-3-spawned.png'});
 const snap=await pg.evaluate(()=>{try{const s=window.__opensaAssets.snapshot();return JSON.stringify(s).slice(0,900)}catch(e){return String(e)}});console.log('SNAPSHOT',snap);
 console.log('errors',JSON.stringify(errs.slice(0,8)));
 await b.close();srv.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
