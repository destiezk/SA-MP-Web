export interface WeaponAnimationGroup {
  bank: string;
  crouchFire: null | string;
  crouchReload: null | string;
  fire: string;
  reload: null | string;
}

/** AnimAssocDefinitions/AnimAssocAnimations map association groups to actual IFP banks and clips. */
export function resolveWeaponAnimationGroup(group: string): null | WeaponAnimationGroup {
  const key = group.toLowerCase();
  const mapped = Object.prototype.hasOwnProperty.call(GROUPS, key) ? GROUPS[key] : undefined;

  return mapped ? { ...mapped } : null;
}

function group(
  bank: string,
  fire: string,
  reload: null | string,
  crouchFire: null | string,
  crouchReload: null | string,
): WeaponAnimationGroup {
  return { bank: `${bank}.ifp`, crouchFire, crouchReload, fire, reload };
}
const COLT = group('colt45', 'colt45_fire', 'colt45_reload', 'colt45_crouchfire', 'colt45_crouchreload');
const PYTHON = group('python', 'python_fire', 'python_reload', 'python_crouchfire', 'python_crouchreload');
const SHOTGUN = group('shotgun', 'shotgun_fire', null, 'shotgun_crouchfire', null);
const BUDDY = group('buddy', 'buddy_fire', 'buddy_reload', 'buddy_crouchfire', 'buddy_crouchreload');
const UZI = group('uzi', 'uzi_fire', 'uzi_reload', 'uzi_crouchfire', 'uzi_crouchreload');
const RIFLE = group('rifle', 'rifle_fire', 'rifle_load', 'rifle_crouchfire', 'rifle_crouchload');
const GROUPS: Readonly<Record<string, WeaponAnimationGroup>> = {
  buddy: BUDDY,
  buddybad: { ...BUDDY, fire: 'buddy_fire_poor' },
  colt45: COLT,
  colt45pro: { ...COLT, crouchFire: '2guns_crouchfire' },
  ['colt_cop']: { ...COLT, fire: 'colt45_fire_2hands' },
  flame: group('flame', 'flame_fire', null, null, null),
  python: PYTHON,
  pythonbad: { ...PYTHON, fire: 'python_fire_poor' },
  rifle: RIFLE,
  riflebad: { ...RIFLE, fire: 'rifle_fire_poor' },
  rocket: group('rocket', 'rocketfire', null, null, null),
  sawnoff: { ...COLT, reload: 'sawnoff_reload' },
  sawnoffpro: { ...COLT, crouchFire: '2guns_crouchfire', reload: 'sawnoff_reload' },
  shotgun: SHOTGUN,
  shotgunbad: { ...SHOTGUN, fire: 'shotgun_fire_poor' },
  silenced: group('silenced', 'silence_fire', 'silence_reload', 'silencecrouchfire', 'crouchreload'),
  sniper: RIFLE,
  uzi: UZI,
  uzibad: { ...UZI, fire: 'uzi_fire_poor' },
};
