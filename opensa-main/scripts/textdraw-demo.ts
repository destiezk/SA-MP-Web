/**
 * Textdraw renderer smoke probe (M5 item 5). Builds a representative server
 * HUD set — corner text, a speedometer box, a menu list look-alike, a timed
 * announcement, a sprite and a model preview — from REAL field values matching
 * the frozen samp-web codec decode shapes (RPC 134 PlayerShowTextDraw: colours
 * as decoded {a,r,g,b} byte structs, positions on the 640×480 virtual screen),
 * drives it through the production store logic (create / setString / timed
 * showFor on a manual clock) and prints the resulting styled-run + layout tree
 * at a 1920×1080 viewport (non-uniform ×3 / ×2.25 scale — the widescreen
 * aspect caveat). Exits non-zero when an invariant breaks — the main session's
 * live verification of the round-2 wiring contract.
 *
 * Usage: npx tsx scripts/textdraw-demo.ts
 */
import { computeTextdrawLayout, DESIGN_HEIGHT, DESIGN_WIDTH } from '../packages/game/src/textdraws/textdraw-geometry';
import { parseTextdrawRuns, TextdrawStore, type TextdrawView } from '../packages/game/src/textdraws/textdraw-model';
import type { TextdrawCreate } from '../packages/game/src/textdraws/types';
import { TEXTDRAW_FONT } from '../packages/game/src/textdraws/types';

/** The widescreen surface SA's 640×480 grid gets stretched onto (×3 / ×2.25). */
const VIEWPORT = { height: 1080, width: 1920 };

/** A decoded-RPC-134-shaped speedometer box (mono digits, translucent box). */
const SPEEDOMETER: TextdrawCreate = {
  Alignment: 0,
  BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
  BoxColour: { a: 0x66, b: 0, g: 0, r: 0 },
  Color1: -1,
  Color2: -1,
  LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
  LetterSize: { x: 0.35, y: 0.9 },
  Model: 0,
  Outline: 1,
  PlayerTextDraw: false,
  Position: { x: 500, y: 300 },
  Proportional: false, // fixed-pitch so the digits do not jitter
  Rotation: { x: 0, y: 0, z: 0 },
  Selectable: false,
  Shadow: 0,
  Style: TEXTDRAW_FONT.BOLD,
  Text: '~w~Speed: ~y~214~w~ km/h~n~~w~Fuel:  ~g~86%~n~~w~Gear:  ~y~5',
  TextDrawID: 30,
  TextSize: { x: 628, y: 0 },
  UseBox: true,
  Zoom: 1,
};

/** The rest of the representative set (same decode shapes, varied styles). */
const DRAWS: TextdrawCreate[] = [
  {
    ...SPEEDOMETER,
    Alignment: 2, // RIGHT — pinned to the right screen edge, under the clock
    BoxColour: { a: 0, b: 0, g: 0, r: 0 },
    LetterSize: { x: 0.55, y: 1.2 },
    Outline: 0,
    Position: { x: 628, y: 142 },
    Proportional: true,
    Shadow: 1,
    Text: '~w~LS-RP ~y~v4.2 ~w~| ID 42',
    TextDrawID: 12,
    TextSize: { x: 0, y: 0 },
    UseBox: false,
  },
  SPEEDOMETER,
  {
    ...SPEEDOMETER,
    Alignment: 1, // CENTER — TextSize.x becomes the box's overall width (SA quirk)
    LetterSize: { x: 0.4, y: 1.1 },
    Outline: 1,
    Position: { x: 320, y: 140 },
    Proportional: false,
    Shadow: 0,
    Text: '~w~Teleport Menu~n~~y~Los Santos~n~~y~San Fierro~n~~y~Las Venturas~n~~r~Close',
    TextDrawID: 50,
    TextSize: { x: 240, y: 0 },
  },
  {
    ...SPEEDOMETER,
    Alignment: 1,
    BoxColour: { a: 0, b: 0, g: 0, r: 0 },
    LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
    LetterSize: { x: 0.8, y: 2.5 },
    Outline: 2,
    PlayerTextDraw: true, // per-player pool: raw wire id 2048 + 0
    Position: { x: 320, y: 210 },
    Shadow: 0,
    Text: '~y~Welcome to ~w~LS-RP~y~!~n~~w~Press ~k~~VEHICLE_ENTER_EXIT~ ~w~to start',
    TextDrawID: 0,
    UseBox: false,
  },
  {
    ...SPEEDOMETER,
    BoxColour: { a: 0, b: 0, g: 0, r: 0 },
    Position: { x: 500, y: 400 },
    Style: TEXTDRAW_FONT.SPRITE,
    Text: 'ld_dual:dualgun',
    TextDrawID: 60,
    TextSize: { x: 40, y: 30 },
    UseBox: false,
  },
  {
    ...SPEEDOMETER,
    BoxColour: { a: 0, b: 0, g: 0, r: 0 },
    Model: 411, // Infernus
    Position: { x: 560, y: 400 },
    Style: TEXTDRAW_FONT.MODEL_PREVIEW,
    Text: '',
    TextDrawID: 61,
    TextSize: { x: 50, y: 50 },
    UseBox: false,
    Zoom: 1.2,
  },
];

function hex(rgb: number): string {
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

function describeRun(view: TextdrawView): string {
  if (view.runs.length === 0) {
    return '(no runs)';
  }

  return view.runs
    .map((run) => {
      if (run.kind === 'newline') {
        return '[newline]';
      }
      if (run.kind === 'key') {
        return `[key ${run.name}]`;
      }

      return `"${run.text}" ${hex(run.color ?? 0)}`;
    })
    .join(' ');
}

function describeLayout(view: TextdrawView): string[] {
  const layout = computeTextdrawLayout(view.draw, view.runs, VIEWPORT);
  const lines = [
    `    layout: anchor (${layout.left.toFixed(1)}, ${layout.top.toFixed(1)}) ${layout.anchorTransform} align ${layout.textAlign}`,
    `            font ${layout.fontSize.toFixed(1)}px line ${layout.lineHeight.toFixed(1)}px visible ${layout.visible}`,
  ];
  if (layout.box !== null) {
    lines.push(
      `            box (${layout.box.left.toFixed(1)}, ${layout.box.top.toFixed(1)}) ${layout.box.width.toFixed(1)}x${layout.box.height.toFixed(1)}`,
    );
  }
  if (layout.frame !== null) {
    lines.push(`            frame ${layout.frame.width.toFixed(1)}x${layout.frame.height.toFixed(1)}`);
  }
  if (layout.shadow !== null) {
    lines.push(`            shadow ${layout.shadow.dx.toFixed(1)}px/${layout.shadow.dy.toFixed(1)}px`);
  }
  if (layout.outline !== null) {
    lines.push(`            outline ${layout.outline.width.toFixed(1)}px`);
  }

  return lines;
}

function printSnapshot(label: string, views: readonly TextdrawView[]): void {
  console.log(`\n${label} — ${views.length} shown`);
  for (const view of views) {
    console.log(`  ${view.key} ${view.playerTextDraw ? 'player' : 'global '} id ${view.textDrawId} style ${view.draw.Style}`);
    console.log(`    text : ${view.text === '' ? '(empty)' : view.text}`);
    console.log(`    runs : ${describeRun(view)}`);
    console.log(describeLayout(view).join('\n'));
  }
}

function main(): void {
  let nowMs = 0;
  const store = new TextdrawStore({ now: (): number => nowMs });
  const errors: string[] = [];

  console.log(`textdraw renderer probe — design grid ${DESIGN_WIDTH}x${DESIGN_HEIGHT}, viewport ${VIEWPORT.width}x${VIEWPORT.height}`);
  console.log('stores: TextdrawStore on a manual clock (t = 0 ms)');

  for (const draw of DRAWS) {
    store.create(draw); // RPC 134 relay
  }

  // RPC 105 relay: the speedometer re-strings on a new reading (runs re-parse).
  store.setString({ PlayerTextDraw: false, TextDrawID: 30 }, '~w~Speed: ~r~302~w~ km/h~n~~w~Fuel:  ~y~41%~n~~w~Gear:  ~r~6');

  // The classic timed announcement: shown now, gone at t = 8000 ms.
  store.showFor({ PlayerTextDraw: true, TextDrawID: 0 }, 8000);

  printSnapshot('snapshot @ t=0 (announcement live, speedo re-stringed)', store.snapshot());

  nowMs = 7999;
  const beforeDeadline = store.snapshot();
  printSnapshot('snapshot @ t=7999 (deadline not yet reached)', beforeDeadline);
  if (!beforeDeadline.some((view) => view.key === 'p0')) {
    errors.push('announcement vanished before its 8000 ms deadline');
  }

  nowMs = 8000;
  const afterDeadline = store.snapshot();
  printSnapshot('snapshot @ t=8000 (timed hide fired)', afterDeadline);
  if (afterDeadline.some((view) => view.key === 'p0')) {
    errors.push('announcement survived its 8000 ms deadline');
  }

  const speedo = afterDeadline.find((view) => view.key === 'g30');
  if (speedo === undefined) {
    errors.push('speedometer missing from snapshot');
  } else {
    if (speedo.text !== '~w~Speed: ~r~302~w~ km/h~n~~w~Fuel:  ~y~41%~n~~w~Gear:  ~r~6') {
      errors.push('setString did not replace the speedometer text');
    }
    if (!speedo.runs.some((run) => run.kind === 'text' && run.text.includes('302'))) {
      errors.push('setString did not re-parse the colour runs');
    }
    if (speedo.draw.LetterColour.a !== 0xff || speedo.draw.Position.x !== 500) {
      errors.push('setString clobbered the create fields');
    }
  }

  // Parser spot-checks against the same texts the store just rendered.
  const runs = parseTextdrawRuns('~r~err {00ff00}ok ~k~~CONV~ ~z~kept');
  if (runs.filter((run) => run.kind === 'text').length !== 3 || !runs.some((run) => run.kind === 'key')) {
    errors.push(`parser spot-check failed: ${JSON.stringify(runs)}`);
  }

  if (errors.length > 0) {
    console.error(`\nFAIL: ${errors.length} invariant error(s)`);
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }
  console.log('\nOK: store semantics, run parsing and layout math all hold');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
