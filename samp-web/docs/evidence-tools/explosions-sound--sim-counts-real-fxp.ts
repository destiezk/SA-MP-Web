import { readFileSync } from 'node:fs';
import { parseFxp } from '../../../../opensa-main/packages/renderware/src/parsers/text/fxp.parser';
import { LayerSim } from '../../../../opensa-main/packages/game/src/adapters/gta-sa-one-shot-fx-sim';
const systems = parseFxp(readFileSync('/Users/roman/Downloads/SA webasm/GTA San Andreas/models/effects.fxp', 'utf8'));
let seed = 12345;
const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
for (const name of ['explosion_small', 'explosion_medium', 'explosion_large', 'explosion_molotov', 'explosion_tiny', 'camflash']) {
  const system = systems.get(name)!;
  let total = 0;
  const lines: string[] = [];
  for (const emitter of system.emitters) {
    const sim = LayerSim.create(emitter, random, { length: 0.1 });
    if (!sim) { lines.push(`  ${emitter.name}: none`); continue; }
    // peak extents + visible particle statistics at 0.5 s and 1.5 s
    const stats = [0.5, 1.5].map((t) => {
      const s = LayerSim.create(emitter, random, { length: 0.1 })!;
      for (let i = 0; i < t * 60; i++) s.step(1 / 60);
      let live = 0, maxR = 0, maxZ = -1e9, maxSize = 0;
      for (let i = 0; i < s.count; i++) if (s.sizes[i] > 0) { live++; maxR = Math.max(maxR, Math.hypot(s.positions[i*3], s.positions[i*3+1])); maxZ = Math.max(maxZ, s.positions[i*3+2]); maxSize = Math.max(maxSize, s.sizes[i]); }
      return `t=${t}s live=${live} maxHoriz=${maxR.toFixed(1)}m maxZ=${maxZ.toFixed(1)}m maxSize=${maxSize.toFixed(1)}`;
    });
    total += sim.count;
    lines.push(`  ${emitter.name} (${emitter.texture}): count=${sim.count} lifetime=${sim.lifetime.toFixed(2)}s | ${stats.join(' | ')}`);
  }
  console.log(`${name}: cull=${system.cullDist} total particles=${total}`); console.log(lines.join('\n'));
}
