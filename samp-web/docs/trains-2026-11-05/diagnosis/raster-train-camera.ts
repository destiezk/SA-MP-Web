import { closeSync, openSync, readSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { parseDff } from '/Users/roman/Downloads/SA webasm/opensa-main/packages/renderware/src';
const [,, model, camY, camZ, lookZ, cull, out, yawDeg='0', fovDeg='70'] = process.argv;
const fd = openSync('/Users/roman/Downloads/SA webasm/GTA San Andreas/models/gta3.img','r');
const h = Buffer.alloc(8); readSync(fd,h,0,8,0);
const dir = Buffer.alloc(h.readUInt32LE(4)*32); readSync(fd,dir,0,dir.length,8);
let buf: Buffer|undefined;
for (let o=0;o<dir.length;o+=32){const n=dir.toString('ascii',o+8,o+32).split('\0')[0].toLowerCase(); if(n===model+'.dff'){const s=dir.readUInt16LE(o+6)||dir.readUInt16LE(o+4);buf=Buffer.alloc(s*2048);readSync(fd,buf,0,buf.length,dir.readUInt32LE(o)*2048);}}
buf=buf!.subarray(0,12+buf!.readUInt32LE(4));
const c = parseDff(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength) as ArrayBuffer);
// world matrices
type M=number[]; // 3x3 + t
const world=(i:number):{R:number[];t:number[]}=>{const f=c.frames[i];const r=f.rotation;const t=f.position;if(f.parentIndex<0||f.parentIndex===i)return{R:r,t};const p=world(f.parentIndex);
 // rotation row-major 3x3, row-vector convention in RW: v' = v*R ; assume rows are basis vectors (RW stores right,up,at rows)
 const mul=(a:number[],b:number[])=>{const o=Array(9).fill(0);for(let i=0;i<3;i++)for(let j=0;j<3;j++)for(let k=0;k<3;k++)o[i*3+j]+=a[i*3+k]*b[k*3+j];return o;};
 const R=mul(r,p.R);const tt=[0,1,2].map(j=>t[0]*p.R[j]+t[1]*p.R[3+j]+t[2]*p.R[6+j]+p.t[j]);return{R,t:tt};};
const names=process.argv[9]?process.argv[9].split(','):null;
const W=1280,H=800;
const img=Buffer.alloc(W*H*3,40);const idb:any[]=new Array(W*H);const zb=new Float32Array(W*H).fill(1e9);
const camPos=[0,Number(camY),Number(camZ)];const look=[0,0,Number(lookZ)];
const yaw=Number(yawDeg)*Math.PI/180;
const rot=(p:number[])=>[p[0]*Math.cos(yaw)-p[1]*Math.sin(yaw),p[0]*Math.sin(yaw)+p[1]*Math.cos(yaw),p[2]];
const cp=rot(camPos);
const fw=(()=>{const d=[look[0]-cp[0],look[1]-cp[1],look[2]-cp[2]];const l=Math.hypot(...d);return d.map(v=>v/l);})();
const up0=[0,0,1];const rt=(()=>{const x=[fw[1]*up0[2]-fw[2]*up0[1],fw[2]*up0[0]-fw[0]*up0[2],fw[0]*up0[1]-fw[1]*up0[0]];const l=Math.hypot(...x);return x.map(v=>v/l);})();
const up=[rt[1]*fw[2]-rt[2]*fw[1],rt[2]*fw[0]-rt[0]*fw[2],rt[0]*fw[1]-rt[1]*fw[0]];
const f=1/Math.tan(Number(fovDeg)*Math.PI/360);
const colors=[[220,60,60],[60,200,60],[60,60,220],[220,220,60],[60,220,220],[220,60,220],[240,140,40],[140,140,140],[90,40,40],[200,200,200],[100,200,100],[40,100,200]];
const proj=(p:number[])=>{const d=[p[0]-cp[0],p[1]-cp[1],p[2]-cp[2]];const x=d[0]*rt[0]+d[1]*rt[1]+d[2]*rt[2];const y=d[0]*up[0]+d[1]*up[1]+d[2]*up[2];const z=d[0]*fw[0]+d[1]*fw[1]+d[2]*fw[2];return{x,y,z};};
for(const a of c.atomics){const fr=c.frames[a.frameIndex];const nm=fr.name.toLowerCase();if(nm.endsWith('_vlo')||nm.endsWith('_dam')||nm==='wheel')continue;if(names&&!names.includes(nm))continue;
 const g=c.geometries[a.geometryIndex];const w=world(a.frameIndex);
 const P:number[][]=[];for(let i=0;i<g.positions.length;i+=3){const v=[g.positions[i],g.positions[i+1],g.positions[i+2]];
  const tr=[0,1,2].map(j=>v[0]*w.R[j]+v[1]*w.R[3+j]+v[2]*w.R[6+j]+w.t[j]);P.push(rot(tr));}
 for(const t of g.triangles){const A=proj(P[t.a]),B=proj(P[t.b]),C=proj(P[t.c]);if(A.z<0.1||B.z<0.1||C.z<0.1)continue;
  const sx=(q:any)=>W/2+(q.x/q.z)*f*(H/2);const sy=(q:any)=>H/2-(q.y/q.z)*f*(H/2);
  const x0=sx(A),y0=sy(A),x1=sx(B),y1=sy(B),x2=sx(C),y2=sy(C);
  const area=(x1-x0)*(y2-y0)-(x2-x0)*(y1-y0);
  // front face = CCW in screen with y up; screen y flipped => area<0 is CCW
  const front=area<0;
  if(cull==='1'&&!front)continue;
  const col=colors[t.materialIndex%colors.length].map(v=>front?v:v*0.45);
  const minx=Math.max(0,Math.floor(Math.min(x0,x1,x2))),maxx=Math.min(W-1,Math.ceil(Math.max(x0,x1,x2)));
  const miny=Math.max(0,Math.floor(Math.min(y0,y1,y2))),maxy=Math.min(H-1,Math.ceil(Math.max(y0,y1,y2)));
  if(Math.abs(area)<1e-6)continue;
  const zc=(A.z+B.z+C.z)/3;
  for(let y=miny;y<=maxy;y++)for(let x=minx;x<=maxx;x++){const px=x+0.5,py=y+0.5;
   const w0=((x1-px)*(y2-py)-(x2-px)*(y1-py))/area,w1=((x2-px)*(y0-py)-(x0-px)*(y2-py))/area,w2=1-w0-w1;
   if(w0<0||w1<0||w2<0)continue;const z=zc;if(z<zb[y*W+x]){zb[y*W+x]=z;const o=(y*W+x)*3;idb[y*W+x]={atomic:fr.name,mat:t.materialIndex,tri:[P[t.a],P[t.b],P[t.c]],front};img[o]=col[0];img[o+1]=col[1];img[o+2]=col[2];}}
 }}
// PNG
const raw=Buffer.alloc((W*3+1)*H);for(let y=0;y<H;y++){raw[y*(W*3+1)]=0;img.copy(raw,y*(W*3+1)+1,y*W*3,(y+1)*W*3);}
const crc=(b:Buffer)=>{let c=~0;for(const x of b){c^=x;for(let k=0;k<8;k++)c=(c>>>1)^(0xedb88320&-(c&1));}return ~c>>>0;};
const chunk=(t:string,d:Buffer)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const cr=Buffer.alloc(4);cr.writeUInt32BE(crc(td));return Buffer.concat([l,td,cr]);};
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(W,0);ihdr.writeUInt32BE(H,4);ihdr[8]=8;ihdr[9]=2;
writeFileSync(out,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));

for(const [px,py] of [[640,160],[640,300],[420,300],[860,300],[640,450],[640,700],[500,300]]){const r=idb[py*W+px];if(!r){console.log(px,py,'none');continue;}
 const bb=[0,1,2].map(ax=>{const v=r.tri.map((p:number[])=>p[ax]);return [Math.min(...v).toFixed(2),Math.max(...v).toFixed(2)];});
 console.log(px,py,r.atomic,'mat',r.mat,'front',r.front,'bbox',JSON.stringify(bb));}
