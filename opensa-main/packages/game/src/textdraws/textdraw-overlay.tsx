import { type CSSProperties, memo, type ReactElement, type ReactNode, useEffect, useState } from 'react';

import type { NativeTextGlyphs, NativeTextRenderFn } from './native-text-render';
import type { TextLine } from './text-lines';
import type { TextdrawRun, TextdrawView } from './textdraw-model';
import type { TextdrawColour } from './types';

import { GOTHIC_STACK, MENU_STACK, MONOSPACE_STACK, PRICEDOWN_STACK, SUBTITLES_STACK } from './font-stacks';
import { WARM_NATIVE_REQUEST } from './native-text-render';
import { fitScaleOf, type TextMeasurer } from './text-measure';
import { DESIGN_WIDTH, layoutOf, type TextdrawLayout, type TextdrawViewport } from './textdraw-geometry';
import { hoverView, selectableHits } from './textdraw-select';
import { TEXTDRAW_FONT } from './types';

/**
 * Resolve a style-5 model preview (`Model`/`Rotation`/`Zoom`/`Color1`/`Color2`)
 * to a CSS `background-image` value (e.g. a cached `url(blob:…)` snapshot of an
 * offscreen render). Null keeps the "Model N" placeholder; `'none'` draws the
 * bare backdrop (pending / unsupported model — never the placeholder text).
 * `createModelPreviewResolver` (model-preview.ts) is the implementation; the
 * app wires its model loader (textdraw-sprites-models-2026-10-23 (historical report, removed)).
 */
export type ModelPreviewResolver = (draw: TextdrawView) => null | string;

/**
 * Resolve a style-4 sprite (`Text` carries the `txd:texture` pair) to a CSS
 * `background-image` value. Returning null renders the dashed placeholder
 * frame instead; a resolved image renders bare (no placeholder border/fill).
 * TextdrawLayer injects the general resolver (`createSpriteResolver`: flat-colour
 * fast paths, then lazy TXD textures tinted by LetterColour). A resolver that
 * wants "draw nothing, show no name" returns `'none'` (`HIDDEN_IMAGE`): any
 * non-null result renders the bare frame.
 */
export type SpriteResolver = (draw: TextdrawView) => null | string;

/**
 * Selection mode (RPC 83): while present, the selectable textdraws get
 * pointer-enabled hit areas and the hovered one is drawn in `hoverColour`.
 * Absent = the whole layer stays `pointer-events: none`.
 */
export interface TextdrawSelection {
  /** The hover colour the server gave in RPC 83. */
  hoverColour: TextdrawColour;
  /** Key ({@link TextdrawView.key}) of the hovered textdraw, if any. */
  hoverKey: null | string;
  onClick: (view: TextdrawView) => void;
  onHover: (key: null | string) => void;
}

/**
 * v1 web font stacks per textdraw style 0-3 = the native `CFont` styles
 * (gta-reversed `eFontStyle`: 0 GOTHIC, 1 SUBTITLES, 2 MENU, 3 PRICEDOWN;
 * open.mp's names Beckett Regular / Aharoni Bold / Bank Gothic / Pricedown).
 * The native style order is evidenced (that SA-MP style n = CFont style n is
 * recollection); the glyph shapes are NOT: these system stacks only approximate
 * the faces. Metrics (advance widths) come from the real
 * FONTS.DAT table in font-metrics.ts, so layout/culling are native even though
 * the pixels are not. FUTURE: rasterize the native font atlases (fonts.txd).
 */
const FONT_STACKS: Readonly<Record<number, string>> = {
  0: GOTHIC_STACK,
  1: SUBTITLES_STACK,
  2: MENU_STACK,
  3: PRICEDOWN_STACK,
};

/** `rgba()` of a wire colour ({ a, r, g, b } bytes). */
function cssRgba(color: TextdrawColour): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${(color.a / 255).toFixed(3)})`;
}

/**
 * Every visual line as a fixed-width slot (its NATIVE FONTS.DAT width x the grid
 * scale, so alignment and neighbours land where the stock client puts them)
 * holding the web-font text, stretched horizontally to that width when a
 * measurer is available. Lines are separated by `<br>`. The web faces are not
 * the SA glyph shapes, and without this `LetterSize.x` would be ignored (a
 * 0.2-wide label measures about 2x too wide in Arial Black).
 */
function linesToChildren(
  lines: readonly TextLine[],
  letterAlpha: number,
  fit: null | { font: string; measure: TextMeasurer; scaleX: number },
): ReactNode[] {
  return lines.flatMap((line, index): ReactNode[] => {
    if (line.width <= 0) {
      // Native glyph width = advance x LetterSize.x: a zero-width line draws
      // NOTHING. Servers rely on it (`_` with LetterSize.x 0 is the standard
      // invisible text that only sizes a box), so the web glyph must not show.
      const empty = <span key={`line${index}`} style={{ display: 'inline-block', verticalAlign: 'top', width: 0 }} />;

      return index === lines.length - 1 ? [empty] : [empty, <br key={`br${index}`} />];
    }
    const slotPx = line.width * (fit?.scaleX ?? 1);
    const scale = fit === null ? 1 : fitScaleOf(slotPx, fit.measure(plainTextOf(line.runs), fit.font));
    const slot = (
      <span
        key={`line${index}`}
        style={{
          display: 'inline-block',
          // Never centre the inner box: when the web text is NARROWER than its native slot (scale > 1) a centred box would
          // be offset by half the difference BEFORE the left-origin stretch, shifting the line right and out of the screen.
          textAlign: 'left',
          verticalAlign: 'top',
          whiteSpace: 'pre',
          width: fit === null ? undefined : slotPx,
        }}
      >
        <span
          style={{
            display: 'inline-block',
            transform: scale === 1 ? undefined : `scaleX(${scale})`,
            transformOrigin: 'left center',
          }}
        >
          {runsToChildren(line.runs, letterAlpha)}
        </span>
      </span>
    );

    return index === lines.length - 1 ? [slot] : [slot, <br key={`br${index}`} />];
  });
}

/** The plain text of a line (keys as their `[NAME]` placeholder): what the measurer sets. */
function plainTextOf(runs: readonly TextdrawRun[]): string {
  return runs.map((run) => (run.kind === 'key' ? `[${run.name}]` : run.kind === 'text' ? run.text : '')).join('');
}

/** 0xRRGGBB of a wire colour (the native renderer's colour form). */
function rgbOf(color: TextdrawColour): number {
  return (color.r << 16) | (color.g << 8) | color.b;
}

/** A run's 0xRRGGBB override combined with the letter colour's alpha byte. */
function runCssColor(rgb: number, alpha: number): string {
  return `rgba(${(rgb >>> 16) & 0xff}, ${(rgb >>> 8) & 0xff}, ${rgb & 0xff}, ${(alpha / 255).toFixed(3)})`;
}

/** The runs as React children: coloured spans, `<br>`s, opaque key tokens. */
function runsToChildren(runs: readonly TextdrawRun[], letterAlpha: number): ReactNode[] {
  return runs.map((run, index): ReactNode => {
    if (run.kind === 'newline') {
      return <br key={index} />;
    }
    if (run.kind === 'key') {
      // Opaque ~k~ token (e.g. VEHICLE_ENTER_EXIT): rendered as-is until the
      // wiring round maps key names onto the local key bindings.
      return <span key={index} style={{ fontStyle: 'italic', opacity: 0.75 }}>{`[${run.name}]`}</span>;
    }

    return (
      <span key={index} style={run.color === null ? undefined : { color: runCssColor(run.color, letterAlpha) }}>
        {run.text}
      </span>
    );
  });
}

/** Shared frame styling for the style-4/5 placeholder rectangles. */
const PLACEHOLDER_FRAME_CSS: CSSProperties = {
  alignItems: 'center',
  backgroundColor: 'rgba(0, 0, 0, 0.35)',
  border: '1px dashed rgba(255, 255, 255, 0.4)',
  color: 'rgba(255, 255, 255, 0.6)',
  display: 'flex',
  fontFamily: 'Arial, Helvetica, sans-serif',
  fontSize: 11,
  justifyContent: 'center',
  lineHeight: 1.2,
  overflow: 'hidden',
  textAlign: 'center',
  wordBreak: 'break-all',
};

/**
 * The SA-MP textdraw layer (RPC 134/135/105 relayed through
 * `TextdrawStore`): every shown textdraw as absolutely-positioned DOM on SA's
 * virtual 640×448 canvas, stretched over the viewport (`transform-origin` top
 * left, per-axis scale — SA stretches its grid the same way, so a
 * design-space square is NOT square on a widescreen display; boxes share the
 * caveat).
 *
 * PURE VIEW — a function of its props, nothing else: no store, no events, no
 * key listeners, no fetches, no resize observers. The wiring round mounts it
 * inside the HUD overlay root (the `Overlay` shell in apps/web) with
 * `draws={store.snapshot()}` after every relayed RPC and a `viewport` matching
 * the canvas CSS size. Alignment pins the anchor edge (left / -50% / -100%);
 * `~n~` becomes `<br>`; colour runs become spans; `Shadow`/`Outline` sizes
 * scale with the grid and paint in `BackgroundColour`
 * (`-webkit-text-stroke` + hard `text-shadow`).
 *
 * v1 placeholders: style-4 sprites and style-5 model previews render sized
 * frames ({@link SpriteResolver} is the sprite seam, {@link ModelPreviewResolver}
 * the preview one; previews show only "Model N" until a resolver is wired). The layer is `pointer-events:
 * none` except while `selection` is given: then only the selectable textdraws'
 * hit rectangles (the same box / frame rules as the drawing) take the pointer.
 */

interface TextdrawItemProps {
  imagesVersion?: number;
  modelPreviewResolver: ModelPreviewResolver | null;
  nativeTextRenderer: NativeTextRenderFn | null;
  spriteResolver: null | SpriteResolver;
  textMeasurer: null | TextMeasurer;
  view: TextdrawView;
  viewport: TextdrawViewport;
}

export function TextdrawOverlay({
  draws,
  imagesVersion,
  modelPreviewResolver = null,
  nativeTextRenderer = null,
  selection = null,
  spriteResolver = null,
  textMeasurer = null,
  viewport,
}: {
  /** A store snapshot (`TextdrawStore.snapshot()`), any order — sorted or not. */
  draws: readonly TextdrawView[];
  /**
   * Opt-in render skipping: a counter the host bumps whenever an async resolver reports a new image. While it is
   * unchanged, a textdraw whose view, viewport and seams are the same objects is not rendered again (one ticking draw no longer
   * re-renders the other 53). Absent = every textdraw renders every time, the pure-view behaviour (a resolver may then
   * answer differently on any render).
   */
  imagesVersion?: number;
  /** Optional style-5 preview seam (see {@link ModelPreviewResolver}); null → "Model N" placeholders. */
  modelPreviewResolver?: ModelPreviewResolver | null;
  /**
   * Optional native-atlas text renderer (`native-text-render.ts`): a non-null
   * answer replaces the whole web-font span path with one cached bitmap image
   * anchored at the same point (alignment is baked into `originX`). Null
   * answers — atlas not loaded (yet), a style the atlas lacks, a string with a
   * glyph this install's fonts cannot draw — keep the web font, per-draw.
   */
  nativeTextRenderer?: NativeTextRenderFn | null;
  /** Selection mode (RPC 83); null = a passive layer. */
  selection?: null | TextdrawSelection;
  /** Optional style-4 sprite seam (see {@link SpriteResolver}); null → placeholders. */
  spriteResolver?: null | SpriteResolver;
  /** Optional browser text measurer: stretches each line to its native width (null = no stretch). */
  textMeasurer?: null | TextMeasurer;
  /** The physical surface (CSS px) the 640×448 design grid stretches onto. */
  viewport: TextdrawViewport;
}): ReactElement {
  // TextdrawItem calls the renderer while React renders, and the lazy
  // renderer's first call kicks its atlas load — whose synchronous fs-ensure
  // progress emit lands in app state (dev: "Cannot update a component (App)
  // while rendering a different component (TextdrawItem)"). Warm it here
  // instead, after the render pass: items stay on the web font (what the
  // renderer answers anyway until the atlas is ready), then this re-render
  // arms them once no render is in progress. The drawn pixels never change.
  const [nativeArmed, setNativeArmed] = useState(false);
  useEffect(() => {
    if (nativeTextRenderer === null) {
      return;
    }
    nativeTextRenderer(WARM_NATIVE_REQUEST);
    setNativeArmed(true);
  }, [nativeTextRenderer]);

  return (
    <div style={{ inset: 0, overflow: 'hidden', pointerEvents: 'none', position: 'absolute', userSelect: 'none' }}>
      {draws.map((view) => (
        <MemoTextdrawItem
          imagesVersion={imagesVersion}
          key={view.key}
          modelPreviewResolver={modelPreviewResolver}
          nativeTextRenderer={nativeArmed ? nativeTextRenderer : null}
          spriteResolver={spriteResolver}
          textMeasurer={textMeasurer}
          view={selection !== null && selection.hoverKey === view.key ? hoverView(view, selection.hoverColour) : view}
          viewport={viewport}
        />
      ))}
      {selection !== null &&
        selectableHits(draws, viewport).map(({ rect, view }) => (
          <div
            data-textdraw-hit={view.key}
            key={`hit:${view.key}`}
            onClick={() => selection.onClick(view)}
            onPointerEnter={() => selection.onHover(view.key)}
            onPointerLeave={() => selection.onHover(null)}
            style={{ ...rect, cursor: 'pointer', pointerEvents: 'auto', position: 'absolute' }}
          />
        ))}
    </div>
  );
}

/** Skip an item only when the host opted in (`imagesVersion`) and nothing it reads has changed. */
function sameItem(previous: TextdrawItemProps, next: TextdrawItemProps): boolean {
  return (
    next.imagesVersion !== undefined &&
    previous.imagesVersion === next.imagesVersion &&
    previous.view === next.view &&
    previous.viewport.width === next.viewport.width &&
    previous.viewport.height === next.viewport.height &&
    previous.textMeasurer === next.textMeasurer &&
    previous.spriteResolver === next.spriteResolver &&
    previous.modelPreviewResolver === next.modelPreviewResolver &&
    previous.nativeTextRenderer === next.nativeTextRenderer
  );
}

function TextdrawFrame({
  layout,
  modelPreviewResolver,
  spriteResolver,
  view,
}: {
  layout: TextdrawLayout;
  modelPreviewResolver: ModelPreviewResolver | null;
  spriteResolver: null | SpriteResolver;
  view: TextdrawView;
}): null | ReactElement {
  if (layout.frame === null) {
    return null;
  }
  const isSprite = view.draw.Style === TEXTDRAW_FONT.SPRITE;
  const image = (isSprite ? spriteResolver : modelPreviewResolver)?.(view) ?? null;

  return (
    <div
      style={{
        ...(image !== null ? { backgroundImage: image, backgroundSize: '100% 100%' } : PLACEHOLDER_FRAME_CSS),
        // Preview tiles sit on BackgroundColour (RECOLLECTION: SA-MP's TextDrawBackgroundColor also colours the
        // model preview backdrop; real servers set e.g. a translucent grey with alpha 150 on skin tiles).
        ...(image !== null && !isSprite ? { backgroundColor: cssRgba(view.draw.BackgroundColour) } : null),
        height: layout.frame.height,
        left: layout.left,
        position: 'absolute',
        top: layout.top,
        transform: layout.anchorTransform,
        transformOrigin: 'top left',
        width: layout.frame.width,
      }}
    >
      {image === null && (isSprite ? view.draw.Text : `Model ${view.draw.Model}`)}
    </div>
  );
}

const MemoTextdrawItem = memo(TextdrawItem, sameItem);

function TextdrawItem({
  modelPreviewResolver,
  nativeTextRenderer,
  spriteResolver,
  textMeasurer,
  view,
  viewport,
}: TextdrawItemProps): null | ReactElement {
  const layout = layoutOf(view.draw, view.runs, viewport);
  if (!layout.visible) {
    return null; // fully off the viewport (partially-off draws clip via overflow)
  }

  if (view.draw.Style === TEXTDRAW_FONT.SPRITE || view.draw.Style === TEXTDRAW_FONT.MODEL_PREVIEW) {
    return (
      <TextdrawFrame
        layout={layout}
        modelPreviewResolver={modelPreviewResolver}
        spriteResolver={spriteResolver}
        view={view}
      />
    );
  }

  const { draw } = view;
  const anchorCss: CSSProperties = {
    left: layout.left,
    position: 'absolute',
    top: layout.top,
    transform: layout.anchorTransform,
    transformOrigin: 'top left',
  };
  const textCss: CSSProperties = {
    color: cssRgba(draw.LetterColour),
    fontFamily: draw.Proportional === false ? MONOSPACE_STACK : (FONT_STACKS[draw.Style] ?? FONT_STACKS[1]),
    fontSize: layout.fontSize,
    fontWeight: draw.Style === TEXTDRAW_FONT.SUBTITLES ? 'bold' : undefined,
    lineHeight: `${layout.lineHeight}px`,
    paintOrder: 'stroke fill', // keep the fill on top of its own stroke (SA outlines sit outside)
    textAlign: layout.textAlign,
    textShadow:
      layout.shadow !== null
        ? `${layout.shadow.dx}px ${layout.shadow.dy}px 0 ${cssRgba(draw.BackgroundColour)}`
        : undefined,
    WebkitTextStrokeColor: layout.outline !== null ? cssRgba(draw.BackgroundColour) : undefined,
    WebkitTextStrokeWidth: layout.outline !== null ? `${layout.outline.width}px` : undefined,
    whiteSpace: 'pre', // lines are broken explicitly (~n~ and native-width wrapping, see linesToChildren)
    width: 'max-content',
  };

  const fit =
    textMeasurer === null
      ? null
      : {
          font: `${textCss.fontWeight ?? 'normal'} ${layout.fontSize}px ${textCss.fontFamily}`,
          measure: textMeasurer,
          scaleX: viewport.width / DESIGN_WIDTH,
        };

  // Native path: one cached atlas bitmap at the same anchor (the bitmap's
  // origin already includes the alignment offset, so no transform here). Every
  // null answer falls through to the web-font spans below, per-draw.
  const nativeGlyphs: NativeTextGlyphs | null =
    nativeTextRenderer === null || layout.textWidth <= 0
      ? null
      : nativeTextRenderer({
          align: layout.textAlign,
          alpha: draw.LetterColour.a / 255,
          colorRgb: rgbOf(draw.LetterColour),
          dropAlpha: draw.BackgroundColour.a / 255,
          dropRgb: rgbOf(draw.BackgroundColour),
          edge: draw.Outline,
          letterX: draw.LetterSize.x,
          letterY: draw.LetterSize.y,
          lines: layout.lines,
          proportional: draw.Proportional !== false,
          shadow: draw.Shadow,
          style: draw.Style,
          viewport,
        });

  return (
    <>
      {layout.box !== null && (
        <div
          style={{
            backgroundColor: cssRgba(draw.BoxColour),
            height: layout.box.height,
            left: layout.box.left,
            position: 'absolute',
            top: layout.box.top,
            width: layout.box.width,
          }}
        />
      )}
      {layout.textWidth > 0 && nativeGlyphs !== null ? (
        <img
          alt=""
          draggable={false}
          src={nativeGlyphs.url}
          style={{
            height: nativeGlyphs.height,
            left: layout.left - nativeGlyphs.originX,
            position: 'absolute',
            top: layout.top - nativeGlyphs.originY,
            width: nativeGlyphs.width,
          }}
        />
      ) : (
        layout.textWidth > 0 && (
          <div style={anchorCss}>
            <div style={textCss}>{linesToChildren(layout.lines, draw.LetterColour.a, fit)}</div>
          </div>
        )
      )}
    </>
  );
}
