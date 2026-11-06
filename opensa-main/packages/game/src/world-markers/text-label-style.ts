import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { ServerTextLabel } from './types';

import { parseTextdrawRuns, type TextdrawRun } from '../textdraws/textdraw-model';
import { INVALID_PLAYER_ID, INVALID_VEHICLE_ID } from './types';

/** One styled span of a label line (color null = the label's base colour). */
export interface LabelSpan {
  color: null | number;
  text: string;
}

/** Character-cell metrics the pure layout uses (canvas measureText is DOM-only). */
export const LABEL_CHAR_WIDTH = 0.28; // world metres per monospace char at scale 1
export const LABEL_LINE_HEIGHT = 0.55; // world metres per line

/** A GTA Z-up world position of an attach target (null while unknown/unstreamed). */
export type AttachPositionOf = (playerId: number, vehicleId: number) => null | Vec3;

/**
 * Where the label anchors: ATTACHED labels follow their target and use the
 * wire `Position` as the OFFSET (open.mp attachToPlayer/Vehicle assign
 * `pos = offset` server-side); static labels sit at their `Position`.
 */
export function labelAnchorOf(label: ServerTextLabel, attachPositionOf: AttachPositionOf): null | Vec3 {
  if (label.PlayerAttachID !== INVALID_PLAYER_ID || label.VehicleAttachID !== INVALID_VEHICLE_ID) {
    const target = attachPositionOf(label.PlayerAttachID, label.VehicleAttachID);
    if (target === null) {
      return null; // target not rendered (yet): the OFFSET alone is no place to draw (≈ world origin)
    }

    return [
      target[0] + label.Position.x,
      target[1] + label.Position.y,
      target[2] + label.Position.z + LABEL_ATTACH_HEIGHT,
    ];
  }

  return [label.Position.x, label.Position.y, label.Position.z];
}

/**
 * Split parsed textdraw runs into lines of spans (`~n~` and literal newlines
 * both break). Embedded colours (`{RRGGBB}`, `~r~` …) survive per span — the
 * same grammar textdraws use, reusing their parser so both features stay
 * byte-compatible.
 */
export function labelLines(runs: readonly TextdrawRun[]): LabelSpan[][] {
  const lines: LabelSpan[][] = [[]];
  for (const run of runs) {
    if (run.kind === 'newline') {
      lines.push([]);
      continue;
    }
    if (run.kind === 'key') {
      lines[lines.length - 1].push({ color: null, text: run.name });
      continue;
    }
    lines[lines.length - 1].push({ color: run.color, text: run.text });
  }

  return lines;
}

/** Parse label text into styled lines (textdraw colour grammar + the base colour). */
export function labelLinesOf(text: string, baseColor: null | number): LabelSpan[][] {
  return labelLines(parseTextdrawRuns(text, baseColor));
}

/** World-size of a label's sprite (metres), from the character-cell metrics. */
export function labelSpriteScale(lines: readonly LabelSpan[][]): { height: number; width: number } {
  let chars = 1;
  for (const line of lines) {
    chars = Math.max(
      chars,
      line.reduce((sum, span) => sum + span.text.length, 0),
    );
  }

  return { height: Math.max(1, lines.length) * LABEL_LINE_HEIGHT, width: chars * LABEL_CHAR_WIDTH };
}

/** World metres per canvas pixel of a label texture (judgement: keeps the pre-existing em size of ~0.4 m). */
export const LABEL_METRES_PER_PX = 0.0153;

/** World size of a label sprite from its measured canvas size (proportional font, measured advances). */
export function labelWorldSize(widthPx: number, heightPx: number): { height: number; width: number } {
  return { height: Math.max(1, heightPx) * LABEL_METRES_PER_PX, width: Math.max(1, widthPx) * LABEL_METRES_PER_PX };
}

/** How far short of the label the line-of-sight ray stops, so the surface the label sits on does not hide it. */
export const LABEL_LOS_END_MARGIN = 0.5;

/**
 * The far end of the line-of-sight test for a label: the anchor pulled `margin` metres back toward the camera
 * (null when the camera is already within the margin, i.e. nothing can be in between).
 */
export function labelLosTarget(anchor: Vec3, camera: Vec3, margin: number = LABEL_LOS_END_MARGIN): null | Vec3 {
  const dx = camera[0] - anchor[0];
  const dy = camera[1] - anchor[1];
  const dz = camera[2] - anchor[2];
  const distance = Math.hypot(dx, dy, dz);
  if (distance <= margin || Number.isNaN(distance)) {
    return null;
  }
  const k = margin / distance;

  return [anchor[0] + dx * k, anchor[1] + dy * k, anchor[2] + dz * k];
}

/** Whether a label asks for (and can get) the wall test: the wire LOS flag on a STATIC label (see the system doc). */
export function labelNeedsLos(label: ServerTextLabel): boolean {
  return label.LOS && label.PlayerAttachID === INVALID_PLAYER_ID && label.VehicleAttachID === INVALID_VEHICLE_ID;
}

/** Height above the attach target's feet where labels ride (chest/over-head). */
export const LABEL_ATTACH_HEIGHT = 1.2;

/** An on-screen label rectangle in px: top-left corner plus size. */
export interface LabelScreenRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

/** The opacity fraction a label keeps while its on-screen rect is covered by a closer label's rect [JUDGEMENT]. */
export const LABEL_OVERLAP_OPACITY = 0.35;

/**
 * Whether the label is in range this frame: within its DrawDistance of the camera. The wire `LOS` flag
 * (hide behind walls) is applied by {@link TextLabelSystem} through an injected line-of-sight seam.
 */
export function labelVisible(label: ServerTextLabel, anchor: Vec3, camera: Vec3): boolean {
  const distance = Math.hypot(anchor[0] - camera[0], anchor[1] - camera[1], anchor[2] - camera[2]);

  return distance <= label.DrawDistance;
}

/**
 * [JUDGEMENT] Which labels fade when they overlap: the native client draws every visible 3D text
 * label on top of the world with NO de-overlap (D3DX sprites; no rule is decodable from the tree or
 * the shipped client), so this is the minimal legibility rule, not native behaviour. Paint order is
 * camera distance, closer first, ties broken by label key so the order is deterministic; a label
 * whose on-screen rect overlaps a CLOSER label's rect draws at {@link LABEL_OVERLAP_OPACITY} of its
 * own alpha. A dimmed label does not itself occlude, so a cluster keeps its closest member at full
 * strength and everything it covers fades, while labels that merely overlap the faded ghost stay
 * readable. Labels with no rect (behind the camera) take no part either way.
 */
export function overlappedLabelKeys(
  labels: readonly { distance: number; key: number; rect: LabelScreenRect }[],
): ReadonlySet<number> {
  const dimmed = new Set<number>();
  const order = labels
    .map((label, index) => index)
    .sort((a, b) => labels[a].distance - labels[b].distance || labels[a].key - labels[b].key);
  const kept: LabelScreenRect[] = [];
  for (const index of order) {
    const { key, rect } = labels[index];
    if (kept.some((occupied) => rectsOverlap(rect, occupied))) {
      dimmed.add(key);
    } else {
      kept.push(rect);
    }
  }

  return dimmed;
}

/** Any two rects that share area (shared edges do not count). */
function rectsOverlap(a: LabelScreenRect, b: LabelScreenRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
