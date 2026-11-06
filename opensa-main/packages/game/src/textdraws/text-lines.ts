import type { TextdrawRun } from './textdraw-model';

import { charAdvanceUnits } from './font-metrics';

export interface LineBreakOptions {
  /** Native font style 0-3 (see font-metrics.ts). */
  letterX: number;
  outline: number;
  proportional: boolean;
  style: number;
  /**
   * Design px a line may fill before the next word is pushed down (`TextSize`
   * per alignment, see {@link wrapWidthOf}); null = never wrap.
   */
  wrapWidth: null | number;
}

/** One visual line: its runs (no newline runs) and its native width in design px. */
export interface TextLine {
  runs: TextdrawRun[];
  width: number;
}

type Unit =
  | { char: string; color: null | number; kind: 'char'; width: number }
  | { kind: 'key'; name: string; width: number }
  | { kind: 'newline'; width: 0 };

/**
 * Split parsed runs into visual lines: explicit `~n~` breaks plus wrapping at
 * spaces. The wrap rule is a RECOLLECTION-level model, pinned by exactly one
 * real payload and not by source (`CFont::ProcessCurrentString` is not reversed
 * in the tree): at every space, if the pen position BEFORE that space plus the
 * width of the following word (up to the next space/newline) exceeds
 * `wrapWidth`, the line ends after the space. A single over-long word never
 * breaks; a line may overshoot `wrapWidth` by up to one space. The payload is
 * RevolutionX's /skins panel (44 spaces, LetterSize.x 5, GOTHIC space = 12
 * units = 60 design px, wrap 475): this rule gives lines of 9 spaces, i.e.
 * 5 lines + the trailing `~n~` line = 6, the only count that makes the panel
 * enclose its tile grid and stop above the bottom labels
 * (textdraw-fidelity-2026-10-23 (historical report, removed), "raw /skins panel").
 */
export function breakIntoLines(runs: readonly TextdrawRun[], options: LineBreakOptions): TextLine[] {
  const units = toUnits(runs, options);
  const lines: Unit[][] = [[]];
  let pen = 0;
  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    if (unit.kind === 'newline') {
      lines.push([]);
      pen = 0;

      continue;
    }
    lines[lines.length - 1].push(unit);
    const penBefore = pen;
    pen += unit.width;
    const wrapsHere =
      options.wrapWidth !== null &&
      unit.kind === 'char' &&
      unit.char === ' ' &&
      penBefore + nextWordWidth(units, index + 1) > options.wrapWidth;
    if (wrapsHere) {
      lines.push([]);
      pen = 0;
    }
  }

  return lines.map((line) => ({ runs: toRuns(line), width: line.reduce((sum, unit) => sum + unit.width, 0) }));
}

/**
 * The line-fill width in design px for an alignment (native `SetWrapx` /
 * `SetCentreSize` / `SetRightJustifyWrap` as `GetTextRect` reads them): LEFT
 * `TextSize.x - Position.x`, CENTER `TextSize.x`, RIGHT `Position.x - TextSize.x`.
 * Null (no wrapping) when the span is not positive: a negative `TextSize`
 * (a real payload sends -82) has no known meaning.
 */
export function wrapWidthOf(
  alignment: 'center' | 'left' | 'right',
  positionX: number,
  textSizeX: number,
): null | number {
  const span =
    alignment === 'center' ? textSizeX : alignment === 'right' ? positionX - textSizeX : textSizeX - positionX;

  return span > 0 ? span : null;
}

function nextWordWidth(units: readonly Unit[], from: number): number {
  let width = 0;
  for (let index = from; index < units.length; index++) {
    const unit = units[index];
    if (unit.kind === 'newline' || (unit.kind === 'char' && unit.char === ' ')) {
      break;
    }
    width += unit.width;
  }

  return width;
}

function toRuns(line: readonly Unit[]): TextdrawRun[] {
  const runs: TextdrawRun[] = [];
  for (const unit of line) {
    if (unit.kind === 'key') {
      runs.push({ kind: 'key', name: unit.name });
    } else if (unit.kind === 'char') {
      const last = runs[runs.length - 1];
      if (last !== undefined && last.kind === 'text' && last.color === unit.color) {
        last.text += unit.char;
      } else {
        runs.push({ color: unit.color, kind: 'text', text: unit.char });
      }
    }
  }

  return runs;
}

function toUnits(runs: readonly TextdrawRun[], options: LineBreakOptions): Unit[] {
  const advance = (char: string): number =>
    charAdvanceUnits(char, options.style, options.proportional, options.outline) * Math.max(options.letterX, 0);
  const units: Unit[] = [];
  for (const run of runs) {
    if (run.kind === 'newline') {
      units.push({ kind: 'newline', width: 0 });
    } else if (run.kind === 'key') {
      const width = [...`[${run.name}]`].reduce((sum, char) => sum + advance(char), 0);
      units.push({ kind: 'key', name: run.name, width });
    } else {
      for (const char of run.text) {
        units.push({ char, color: run.color, kind: 'char', width: advance(char) });
      }
    }
  }

  return units;
}
