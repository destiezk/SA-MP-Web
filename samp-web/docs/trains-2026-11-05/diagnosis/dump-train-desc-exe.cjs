// Read-only: extracts CVehicleModelInfo::ms_vehicleDescs[VEHICLE_TYPE_TRAIN] (VA 0x8A7740 + 6*4) from gta_sa.exe.
// node dump-train-desc-exe.cjs [path/to/gta_sa.exe]    (default: ../../../../GTA San Andreas/gta_sa.exe)
// Entry layout (gta-reversed RwObjectNameIdAssocation.h): { char* name; u32 hierarchyId; u32 flags } (12 bytes), terminated by name==0.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const exe = process.argv[2] ?? path.join(__dirname, '../../../../GTA San Andreas/gta_sa.exe');
const buf = fs.readFileSync(exe);
const sha = crypto.createHash('sha256').update(buf).digest('hex');
const peOff = buf.readUInt32LE(0x3c);
const nSec = buf.readUInt16LE(peOff + 6);
const optSize = buf.readUInt16LE(peOff + 20);
const base = buf.readUInt32LE(peOff + 24 + 28);
const secOff = peOff + 24 + optSize;
const sections = [];
for (let i = 0; i < nSec; i++) {
  const o = secOff + i * 40;
  sections.push({ name: buf.toString('ascii', o, o + 8).replace(/\0+$/, ''), va: buf.readUInt32LE(o + 12), vsize: buf.readUInt32LE(o + 8), raw: buf.readUInt32LE(o + 20), rawSize: buf.readUInt32LE(o + 16) });
}
const off = (va) => {
  const rva = va - base;
  const s = sections.find((x) => rva >= x.va && rva < x.va + Math.max(x.vsize, x.rawSize));
  if (!s) throw new Error('VA not mapped ' + va.toString(16));
  return s.raw + (rva - s.va);
};
const cstr = (va) => { let o = off(va); let e = o; while (buf[e] !== 0) e++; return buf.toString('latin1', o, e); };
const FLAGS = { 0: 'VEH_STRUCT_PART', 1: 'DAMAGEABLE', 2: 'WHEEL', 3: 'DUMMY', 4: 'DOOR', 5: 'LEFT', 6: 'RIGHT', 7: 'FRONT', 8: 'REAR', 9: 'EXTRA', 10: 'HAS_ALPHA', 11: 'GLASS', 12: 'CULL', 13: 'REAR_DOOR', 14: 'FRONT_DOOR', 15: 'SWINGING', 16: 'MAIN_WHEEL', 17: 'UPGRADE', 18: 'DISABLE_REFLECTIONS', 20: 'TRAIN_FRONT_BOGIE', 21: 'TRAIN_REAR_BOGIE', 22: 'RENDER_ALWAYS' };
const typeNames = ['AUTOMOBILE', 'MTRUCK', 'QUAD', 'HELI', 'PLANE', 'BOAT', 'TRAIN', 'FHELI', 'FPLANE', 'BIKE', 'BMX', 'TRAILER'];
const which = process.argv[3] ? Number(process.argv[3]) : 6;
const tablePtr = buf.readUInt32LE(off(0x8a7740 + which * 4));
console.log(`gta_sa.exe sha256 ${sha}`);
console.log(`ms_vehicleDescs[${which}] (${typeNames[which]}) -> VA 0x${tablePtr.toString(16)}`);
const start = off(tablePtr);
const raw = [];
for (let i = 0; ; i++) {
  const o = start + i * 12;
  const namePtr = buf.readUInt32LE(o);
  if (namePtr === 0) { raw.push(buf.subarray(start, o + 12)); break; }
  const id = buf.readUInt32LE(o + 4);
  const flags = buf.readUInt32LE(o + 8);
  const names = Object.entries(FLAGS).filter(([bit]) => (flags >>> Number(bit)) & 1).map(([, n]) => n);
  console.log(`${String(i).padStart(2)} ${cstr(namePtr).padEnd(18)} id=${String(id).padStart(2)} flags=0x${flags.toString(16).padStart(8, '0')} ${names.join('|')}`);
  raw.push(buf.subarray(o, o + 12));
}
console.log('table raw bytes sha256', crypto.createHash('sha256').update(Buffer.concat(raw)).digest('hex'), 'bytes', Buffer.concat(raw).length);
