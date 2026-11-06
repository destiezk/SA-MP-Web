import { closeSync, openSync, readSync } from 'node:fs';
import { Box3, Mesh, Vector3 } from '/Users/roman/Downloads/SA webasm/opensa-main/node_modules/three/build/three.module.js';
import { parseDff } from '/Users/roman/Downloads/SA webasm/opensa-main/packages/renderware/src';
import { buildVehicle } from '/Users/roman/Downloads/SA webasm/opensa-main/packages/renderware/src/three/build-vehicle';
const model=process.argv[2];
const fd = openSync('/Users/roman/Downloads/SA webasm/GTA San Andreas/models/gta3.img','r');
const h = Buffer.alloc(8); readSync(fd,h,0,8,0);
const dir = Buffer.alloc(h.readUInt32LE(4)*32); readSync(fd,dir,0,dir.length,8);
let buf: Buffer|undefined;
for (let o=0;o<dir.length;o+=32){const n=dir.toString('ascii',o+8,o+32).split('\0')[0].toLowerCase(); if(n===model+'.dff'){const s=dir.readUInt16LE(o+6)||dir.readUInt16LE(o+4);buf=Buffer.alloc(s*2048);readSync(fd,buf,0,buf.length,dir.readUInt32LE(o)*2048);}}
buf=buf!.subarray(0,12+buf!.readUInt32LE(4));
const clump = parseDff(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength) as ArrayBuffer);
const built = buildVehicle(clump, new Map(), { primary:[200,0,0], secondary:[0,0,200], wheelScale:[1,1] });
built.root.updateMatrixWorld(true);
console.log('doors',built.doors.length,'parts',built.parts.length,'wheels',built.wheels.length,'lod',!!built.lod, 'seats', !!built.seats.frontseat);
built.root.traverse((o)=>{ if((o as Mesh).isMesh){const b=new Box3().setFromObject(o);const mats=Array.isArray((o as Mesh).material)?(o as Mesh).material:[(o as Mesh).material];
 let vis=true;for(let p:any=o;p;p=p.parent)if(!p.visible)vis=false;
 console.log(vis?'VIS':'hid', JSON.stringify(o.name||o.parent?.name), 'min',b.min.toArray().map(v=>v.toFixed(2)).join(','),'max',b.max.toArray().map(v=>v.toFixed(2)).join(','), 'tris', ((o as Mesh).geometry.index?.count??0)/3,'mats',mats.length)}});
for(const d of built.doors){const p=d.pivot.position;console.log('door',d.side,'pivot',p.toArray().map(v=>v.toFixed(2)).join(','))}
for(const w of built.wheels){console.log('wheel',w.connection.map(v=>v.toFixed(2)).join(','),'front',w.front,'r',w.radius.toFixed(2))}
