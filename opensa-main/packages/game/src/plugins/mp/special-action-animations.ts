export interface SpecialActionAnimation {
  action: number;
  clip: string;
  /** open.mp constant name. */
  constant: string;
  evidence: SpecialActionEvidence;
  lib: string;
  note: string;
}

/**
 * SA-MP special actions that play a clip from a NON-PED library, and the ones that stay unmapped.
 *
 * Evidence tags (`samp-web/docs/NATIVE_EVIDENCE.md#inference-evidence-2026-10-23` section 3.e):
 *  - `string`        the clip name is a stand-alone string of the user's samp.dll (R1) and a row of its
 *                    animation table; WHICH action uses it is still inference unless the note says otherwise;
 *  - `documented`    stated by open.mp / SA-MP documentation;
 *  - `recollection`  remembered, not local evidence.
 * Nothing here is read from SA-MP code: the case bodies of the client's special-action switch are unread.
 * The clip assignments below are the strongest local candidates, not a proof.
 */
export type SpecialActionEvidence = 'documented' | 'recollection' | 'string';

/**
 * Library clips played for a remote's special action (only through the library store, so the policy still
 * gates them and the flag still switches them off). The ped.ifp ones (HANDSUP 10, USECELLPHONE 11, STOPUSECELLPHONE
 * 13, SITTING 12, DUCK 1) stay in `remote-ped-rig.ts` (`SPECIAL_ACTION_CLIPS`), untouched.
 */
export const SPECIAL_ACTION_ANIMATIONS: readonly SpecialActionAnimation[] = [
  {
    action: 20,
    clip: 'dnk_stndm_loop',
    constant: 'SPECIAL_ACTION_DRINK_BEER',
    evidence: 'string',
    lib: 'bar',
    note: 'BAR:dnk_stndF/M_loop are stand-alone samp.dll strings next to smkcig_prtl. Which of beer/wine/sprunk uses which clip, and the F/M choice, is NOT evidenced: ONE clip (the M variant) for all three drinks.',
  },
  {
    action: 21,
    clip: 'smkcig_prtl',
    constant: 'SPECIAL_ACTION_SMOKE_CIGGY',
    evidence: 'string',
    lib: 'gangs',
    note: 'GANGS:smkcig_prtl (table 609; the _F variant is 610) is a stand-alone samp.dll string; native flags PARTIAL (AnimAssocDescriptions.h:420-423). The clip animates 16 upper-body bones only (measured in anim.img): played as a single action the legs are not animated.',
  },
  {
    action: 22,
    clip: 'dnk_stndm_loop',
    constant: 'SPECIAL_ACTION_DRINK_WINE',
    evidence: 'string',
    lib: 'bar',
    note: 'see DRINK_BEER: one drink clip for all drinks.',
  },
  {
    action: 23,
    clip: 'dnk_stndm_loop',
    constant: 'SPECIAL_ACTION_DRINK_SPRUNK',
    evidence: 'string',
    lib: 'bar',
    note: 'see DRINK_BEER. VENDING:vend_drink_p (table 1657) is a candidate but unevidenced (the stand-alone VENDING string is VEND_EAT_P): not used.',
  },
  {
    action: 25,
    clip: 'crry_prtial',
    constant: 'SPECIAL_ACTION_CARRY',
    evidence: 'string',
    lib: 'carry',
    note: 'CARRY:crry_prtial is a stand-alone samp.dll string and table row 259 (documented by open.mp); native flags PARTIAL (AnimAssocDescriptions.h:476). The clip animates 22 upper-body bones only (measured in anim.img): played as a single action the legs are not animated.',
  },
  {
    action: 68,
    clip: 'piss_loop',
    constant: 'SPECIAL_ACTION_PISSING',
    evidence: 'string',
    lib: 'paulnmac',
    note: 'PAULNMAC:piss_loop is a samp.dll string, but paulnmac is DENIED by the animation library policy (adult/crude): it is listed for documentation, resolves to a silent block and never loads. No bypass.',
  },
];

/** Special actions deliberately left unmapped (the cube marker stays), with the reason. */
export const UNMAPPED_SPECIAL_ACTIONS: readonly { action: number; constant: string; reason: string }[] = [
  { action: 2, constant: 'SPECIAL_ACTION_USEJETPACK', reason: 'jetpack is a separate system, not a library clip' },
  {
    action: 5,
    constant: 'SPECIAL_ACTION_DANCE1',
    reason: 'which DANCING clip is not evidenced (no string outside the table)',
  },
  { action: 6, constant: 'SPECIAL_ACTION_DANCE2', reason: 'which DANCING clip is not evidenced' },
  { action: 7, constant: 'SPECIAL_ACTION_DANCE3', reason: 'which DANCING clip is not evidenced' },
  { action: 8, constant: 'SPECIAL_ACTION_DANCE4', reason: 'which DANCING clip is not evidenced' },
  { action: 24, constant: 'SPECIAL_ACTION_CUFFED', reason: 'no clip with "cuff" in any of the 1,812 table names' },
];

const BY_ACTION = new Map(SPECIAL_ACTION_ANIMATIONS.map((entry) => [entry.action, entry]));

/** The library clip of a special action, null when it has none (PED-mapped, unmapped or unknown ids). */
export function libraryClipOfSpecialAction(action: number): null | { clip: string; lib: string } {
  const entry = BY_ACTION.get(action);

  return entry === undefined ? null : { clip: entry.clip, lib: entry.lib };
}
