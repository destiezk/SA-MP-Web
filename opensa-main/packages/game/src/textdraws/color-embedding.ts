/** One text span; null inherits the containing message or dialog field colour. */
export interface EmbeddedColorRun {
  readonly color: null | number;
  readonly text: string;
}

const HEX_SPAN = /^\{([0-9a-f]{6})\}/i;

/** Only SA-MP's six-digit RGB embedding is recognised; alpha and malformed tags stay literal. */
export function embeddedColorAt(text: string): null | number {
  const match = HEX_SPAN.exec(text);

  return match === null ? null : Number.parseInt(match[1], 16);
}

/** Brace colours only: GTA ~codes remain literal, and ordinary tabs/newlines retain the colour. */
export function parseEmbeddedColors(text: string): EmbeddedColorRun[] {
  const runs: EmbeddedColorRun[] = [];
  let color: null | number = null;
  let start = 0;
  let search = 0;
  while (search < text.length) {
    const brace = text.indexOf('{', search);
    if (brace < 0) break;
    const next = embeddedColorAt(text.slice(brace));
    if (next === null) {
      search = brace + 1;

      continue;
    }
    append(text.slice(start, brace));
    color = next;
    start = brace + 8;
    search = start;
  }
  append(text.slice(start));

  return runs;

  function append(chunk: string): void {
    if (chunk === '') return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.color === color) {
      runs[runs.length - 1] = { color, text: last.text + chunk };
    } else {
      runs.push({ color, text: chunk });
    }
  }
}

/** Native LIST/TABLIST responses omit valid colour tags; input/password text must bypass this. */
export function stripEmbeddedColors(text: string): string {
  return parseEmbeddedColors(text)
    .map((run) => run.text)
    .join('');
}
