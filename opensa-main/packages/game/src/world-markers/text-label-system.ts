import type { Object3D } from 'three';

import { textLabelKey } from '@samp-web/client/samp-session.js';
import { CanvasTexture, Group, Sprite, SpriteMaterial } from 'three';

import type { System } from '../core/system';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { ServerTextLabel } from './types';

import {
  type AttachPositionOf,
  LABEL_OVERLAP_OPACITY,
  labelAnchorOf,
  labelLinesOf,
  labelLosTarget,
  labelNeedsLos,
  type LabelScreenRect,
  labelSpriteScale,
  labelVisible,
  labelWorldSize,
  overlappedLabelKeys,
} from './text-label-style';

/**
 * Label texture metrics (canvas pixels; {@link labelWorldSize} maps them to world metres). JUDGEMENT, not native:
 * a proportional bold sans face with a black outline replaces the old fixed-advance Courier, which spread glyphs
 * (double gaps around colour runs) and had no outline, so it vanished over busy floors.
 */
const FONT_PX = 26;
const LINE_PX = 34;
const OUTLINE_PX = 4;
const PAD_PX = OUTLINE_PX;
const LABEL_FONT = `bold ${FONT_PX}px Arial, "Helvetica Neue", Helvetica, sans-serif`;
/** Fallback advance (no `measureText`, e.g. a stub context): the pre-existing 18 px character cell. */
const FALLBACK_CHAR_PX = 18;
/** Wall tests per label are cached this long, and at most this many run per frame (staggered across labels). */
const LOS_RECHECK_MS = 200;
const LOS_TESTS_PER_FRAME = 6;

/** The canvas seam (DOM in the browser; tests inject a stub — three only stores it). */
export interface LabelCanvas {
  getContext(type: '2d'): CanvasRenderingContext2D | null;
  height: number;
  width: number;
}

/** Everything the label world needs from the host app. */
export interface TextLabelDeps {
  /** Resolves an attach target's GTA Z-up position (null while unstreamed). */
  attachPositionOf?: AttachPositionOf;
  /** The camera's GTA Z-up position (culling at DrawDistance). */
  cameraPosition: () => Vec3;
  /** Canvas factory (defaults to `document.createElement`; tests stub it). */
  createCanvas?: () => LabelCanvas;
  /** Root for server entities (native GTA Z-up; `game.getEntityRoot()`). */
  entityRoot: Object3D;
  /**
   * Wall test for labels whose wire `LOS` flag is set: true when nothing solid lies between the two GTA Z-up
   * points. Omitted = the flag is ignored (labels show through walls, the pre-seam behaviour).
   */
  lineOfSight?: (from: Vec3, to: Vec3) => boolean;
  /** Wall clock in ms for the line-of-sight cache (defaults to `performance.now`). */
  now?: () => number;
  /**
   * On-screen projection seam for the overlap resolve: a visible label's rect in px, or null when it is not
   * on screen (behind the camera). Absent = no de-overlap (labels overlap freely, the pre-seam behaviour).
   */
  projectRect?: (anchor: Vec3, size: { height: number; width: number }) => LabelScreenRect | null;
}

interface LabelEntry {
  /** The wire alpha as 0..1 (the label's own {@link LABEL_OVERLAP_OPACITY} dim multiplies it). */
  baseOpacity: number;
  info: ServerTextLabel;
  /** Last wall-test result (true = clear) and when it ran; labels start clear until their first test. */
  losAtMs: number;
  losClear: boolean;
  material: SpriteMaterial;
  sprite: Sprite;
}

/**
 * Renders server 3D text labels (RPC 36/58): one always-on-top three.js
 * sprite per label — canvas-textured colored text (`{RRGGBB}`/`~r~` embeds via
 * the textdraw grammar), culled at the label's DrawDistance from the camera.
 * ATTACHED labels (attach ids ≠ INVALID) ride their target's position with
 * the wire `Position` as the offset plus a chest-height lift (see
 * {@link labelAnchorOf}); static labels sit at their `Position`.
 *
 * Wire `LOS` (the script's `testLOS`: "the label cannot be seen through objects"): a STATIC label with the flag
 * is hidden while {@link TextLabelDeps.lineOfSight} reports a solid between the camera and the label (ray from
 * the camera to a point {@link LABEL_LOS_END_MARGIN} short of the label, so its own wall does not hide it;
 * cached {@link LOS_RECHECK_MS} per label, {@link LOS_TESTS_PER_FRAME} tests per frame). Attached labels skip the
 * test (the ray would end inside their own target's collider). Labels without the flag always draw over the
 * world. Overlapping labels: with a `projectRect` seam the closer label wins the pixels and the covered ones
 * fade ({@link overlappedLabelKeys}, a labelled judgement — the native client de-overlaps nothing); without
 * one they overlap freely (the server decides placement). Fits the game loop's `System`
 * interface (`update` per frame).
 */
export class TextLabelSystem implements System {
  readonly name = 'server-text-labels';

  private readonly createCanvas: () => LabelCanvas;
  private readonly deps: TextLabelDeps;
  private readonly entries = new Map<number, LabelEntry>();
  private readonly now: () => number;
  private readonly root = new Group();

  constructor(deps: TextLabelDeps) {
    this.deps = deps;
    this.now = deps.now ?? ((): number => performance.now());
    this.createCanvas = deps.createCanvas ?? ((): LabelCanvas => document.createElement('canvas'));
    deps.entityRoot.add(this.root);
  }

  /** Remove every label but keep the system mounted (disconnect reset — the root stays). */
  clear(): void {
    for (const key of [...this.entries.keys()]) {
      this.hide(key);
    }
  }

  /** Remove every label (disconnect teardown). */
  dispose(): void {
    for (const key of [...this.entries.keys()]) {
      this.hide(key);
    }
    this.deps.entityRoot.remove(this.root);
  }

  /** RPC 58 relayed (unknown keys are a no-op). */
  hide(key: number): void {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return;
    }
    this.entries.delete(key);
    this.root.remove(entry.sprite);
    entry.material.map?.dispose();
    entry.material.dispose();
  }

  /** RPC 36 relayed (re-sent ids replace the sprite wholesale — colour/text change). */
  show(label: ServerTextLabel): void {
    this.hide(textLabelKey(label));
    const canvas = drawLabel(label, this.createCanvas);
    const material = new SpriteMaterial({
      depthTest: false, // always-on-top like vanilla labels
      // three only stores the canvas until GPU upload; the seam type is cast
      // here so tests can inject a stub without a DOM.
      map: new CanvasTexture(canvas as unknown as HTMLCanvasElement),
      opacity: label.Col.a / 255,
      transparent: true,
    });
    const sprite = new Sprite(material);
    const scale =
      canvas.width > 0 ? labelWorldSize(canvas.width, canvas.height) : labelSpriteScale(labelLinesOf(label.Text, 0));
    sprite.scale.set(scale.width, scale.height, 1);
    this.root.add(sprite);
    this.entries.set(textLabelKey(label), {
      baseOpacity: label.Col.a / 255,
      info: label,
      losAtMs: Number.NEGATIVE_INFINITY,
      losClear: true,
      material,
      sprite,
    });
  }

  update(): void {
    const camera = this.deps.cameraPosition();
    const attachPositionOf = this.deps.attachPositionOf;
    const lineOfSight = this.deps.lineOfSight;
    const nowMs = this.now();
    let budget = LOS_TESTS_PER_FRAME;
    const visible: { anchor: Vec3; distance: number; entry: LabelEntry; key: number }[] = [];
    for (const [key, entry] of this.entries) {
      const anchor = labelAnchorOf(entry.info, attachPositionOf ?? ((): null => null));
      if (anchor === null) {
        entry.sprite.visible = false; // attached to a target we do not render (yet)

        continue;
      }
      entry.sprite.position.set(anchor[0], anchor[1], anchor[2]);
      const inRange = labelVisible(entry.info, anchor, camera);
      if (
        inRange &&
        lineOfSight !== undefined &&
        labelNeedsLos(entry.info) &&
        budget > 0 &&
        nowMs - entry.losAtMs >= LOS_RECHECK_MS
      ) {
        budget -= 1;
        entry.losAtMs = nowMs;
        const target = labelLosTarget(anchor, camera);
        try {
          entry.losClear = target === null || lineOfSight(camera, target);
        } catch {
          entry.losClear = true; // a failing seam never hides labels
        }
      }
      entry.sprite.visible = inRange && (lineOfSight === undefined || !labelNeedsLos(entry.info) || entry.losClear);
      if (entry.sprite.visible) {
        visible.push({
          anchor,
          distance: Math.hypot(anchor[0] - camera[0], anchor[1] - camera[1], anchor[2] - camera[2]),
          entry,
          key,
        });
      } else {
        entry.material.opacity = entry.baseOpacity;
      }
    }
    this.resolveOverlaps(visible);
  }

  /**
   * The overlap resolve ({@link overlappedLabelKeys}): only with a projector seam, and only for labels
   * currently visible. Off-screen labels keep the last opacity they drew with (they render nothing);
   * hidden ones were reset in the loop above.
   */
  private resolveOverlaps(
    visible: readonly { anchor: Vec3; distance: number; entry: LabelEntry; key: number }[],
  ): void {
    const projectRect = this.deps.projectRect;
    if (projectRect === undefined || visible.length === 0) {
      return;
    }
    const projected: { distance: number; key: number; rect: LabelScreenRect }[] = [];
    for (const item of visible) {
      const rect = projectRect(item.anchor, { height: item.entry.sprite.scale.y, width: item.entry.sprite.scale.x });
      if (rect !== null) {
        projected.push({ distance: item.distance, key: item.key, rect });
      }
    }
    const dimmed = overlappedLabelKeys(projected);
    for (const item of visible) {
      item.entry.material.opacity = item.entry.baseOpacity * (dimmed.has(item.key) ? LABEL_OVERLAP_OPACITY : 1);
    }
  }
}

/** Text advance in canvas px (measured; a fixed 18 px cell where the context cannot measure). */
function advanceOf(ctx: CanvasRenderingContext2D, text: string): number {
  return typeof ctx.measureText === 'function' ? ctx.measureText(text).width : text.length * FALLBACK_CHAR_PX;
}

/** Draw one label onto a fresh canvas (colored runs, proportional advance, black outline). */
function drawLabel(label: ServerTextLabel, createCanvas: () => LabelCanvas): LabelCanvas {
  const base = (label.Col.r << 16) | (label.Col.g << 8) | label.Col.b;
  const lines = labelLinesOf(label.Text, base);
  const canvas = createCanvas();
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    canvas.width = 1;
    canvas.height = 1;

    return canvas; // no 2d context: the sprite renders an empty texture
  }
  ctx.font = LABEL_FONT; // set before measuring; resizing the canvas below resets the context state
  const measureWidths = lines.map((line) => line.reduce((sum, span) => sum + advanceOf(ctx, span.text), 0));
  canvas.width = Math.max(1, Math.ceil(Math.max(0, ...measureWidths)) + 2 * PAD_PX);
  canvas.height = Math.max(1, lines.length) * LINE_PX + 2 * PAD_PX;
  ctx.font = LABEL_FONT;
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.lineWidth = OUTLINE_PX;
  ctx.strokeStyle = '#000000';
  // Two passes: every outline first, so a neighbouring run's stroke never overpaints the previous run's fill.
  for (const pass of ['stroke', 'fill'] as const) {
    lines.forEach((line, lineIndex) => {
      let x = PAD_PX;
      const y = PAD_PX + lineIndex * LINE_PX + (LINE_PX - FONT_PX) / 2;
      for (const span of line) {
        if (pass === 'stroke') {
          ctx.strokeText(span.text, x, y);
        } else {
          ctx.fillStyle = `#${(span.color ?? base).toString(16).padStart(6, '0')}`;
          ctx.fillText(span.text, x, y);
        }
        x += advanceOf(ctx, span.text);
      }
    });
  }

  return canvas;
}
