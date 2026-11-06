/** Read-only parse/build probe of the applied additive packages (copy into opensa-main/scripts/ to run, delete after):
 *  node --import tsx scripts/applied-assets-probe.ts */
import { buildTextureMap, buildVehicle, parseDff, parseTxd } from '@opensa/renderware';

import { buildGtaSaWeaponClump } from '../packages/game/src/adapters/gta-sa-weapon-model';
import { openPackedProbeFs } from './lib/packed-probe-fs';

const fs = openPackedProbeFs('static/games/original-extend-0.2.0');
const need = (name: string): ArrayBuffer => {
  const bytes = fs.get(name);
  if (!bytes) throw new Error(`not packed: ${name}`);
  return bytes;
};
const held = `bat knifecur katana golfclub shovel poolcue nitestick brassknuckle chnsaw gun_dildo1 gun_dildo2 gun_vibe1 gun_vibe2 flowera gun_cane grenade teargas molotov rocketla heatseek flame satchel bomb spraycan fire_ex camera nvgoggles irgoggles gun_para`.split(' ');
const heldTxd: Record<string, string> = {};
let ok = 0;
for (const name of held) {
  const clump = parseDff(need(`${name}.dff`));
  const textures = buildTextureMap(parseTxd(need(`${name}.txd`)));
  const object = buildGtaSaWeaponClump(clump, textures);
  if (object.children.length === 0 && clump.atomics.length > 0) throw new Error(`${name}: empty build`);
  ok++;
}
console.log(`held models built: ${ok}/${held.length}`);
const generic = buildTextureMap(parseTxd(need('models/generic/vehicle.txd')));
const marker = { primary: [60, 255, 0], quaternary: [255, 255, 0], secondary: [255, 0, 175], tertiary: [0, 255, 255], wheelScale: [1, 1] } as Parameters<typeof buildVehicle>[2];
const comps = fs.names.filter((n) => /^(spl_b_|bnt_b_|rf_b_|wg_[lr]_b_|nto_b_|lgt_b_|exh_b_|wheel_(or1|sr\d|lr\d|gn\d)\.|stereo\.|hydralics\.|bnt[lr]_b_)/.test(n) && n.endsWith('.dff'));
let built = 0;
for (const n of comps) {
  buildVehicle(parseDff(need(n)), new Map(generic), marker);
  built++;
}
console.log(`generic-set candidate dffs matched by name: ${comps.length}, built ok: ${built}`);
const paint = fs.names.filter((n) => /^(blade|broadway|camper|elegy|flash|jester|remingtn|savanna|slamvan|stratum|sultan|tornado|uranus)\d\.txd$/.test(n));
let pj = 0;
for (const n of paint) {
  const tex = buildTextureMap(parseTxd(need(n)));
  if (tex.size < 1) throw new Error(`${n}: no texture`);
  pj++;
}
console.log(`paintjob txds parsed with >=1 texture: ${pj}/${paint.length}`);
