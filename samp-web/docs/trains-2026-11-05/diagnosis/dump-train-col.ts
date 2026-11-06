import { closeSync, openSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseDffCollision } from '/Users/roman/Downloads/SA webasm/opensa-main/packages/renderware/src';
for (const model of ['freight','tram','streak']) {
const fd = openSync('/Users/roman/Downloads/SA webasm/GTA San Andreas/models/gta3.img','r');
const h = Buffer.alloc(8); readSync(fd,h,0,8,0);
const dir = Buffer.alloc(h.readUInt32LE(4)*32); readSync(fd,dir,0,dir.length,8);
let buf: Buffer|undefined;
for (let o=0;o<dir.length;o+=32){const n=dir.toString('ascii',o+8,o+32).split('\0')[0].toLowerCase(); if(n===model+'.dff'){const s=dir.readUInt16LE(o+6)||dir.readUInt16LE(o+4);buf=Buffer.alloc(s*2048);readSync(fd,buf,0,buf.length,dir.readUInt32LE(o)*2048);}}
buf=buf!.subarray(0,12+buf!.readUInt32LE(4));
const col:any = parseDffCollision(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength) as ArrayBuffer);
console.log(model, JSON.stringify(col.bounds), 'boxes', col.boxes.length, JSON.stringify(col.boxes.slice(0,3)), 'spheres', col.spheres.length, 'tris', col.triangles?.length ?? col.faces?.length);
console.log(JSON.stringify(col.spheres.slice(0,6)));
}
