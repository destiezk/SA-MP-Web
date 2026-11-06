import { charAdvanceUnits } from '/Users/roman/Downloads/SA webasm/opensa-main/packages/game/src/textdraws/font-metrics';
for (const s of [0,1,2,3]) console.log(s, ['0','5','9','A','$','!'].map(c=>c+'='+charAdvanceUnits(c,s,true,0)).join(' '));
