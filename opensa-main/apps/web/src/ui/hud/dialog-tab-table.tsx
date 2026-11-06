import { type CSSProperties, type ReactElement } from 'react';

import { ColoredText } from '../colored-text';

/** The selected row's highlight (SA dialogs tint the whole row). */
export const ROW_SELECTED_BG = 'rgba(255, 255, 255, 0.22)';

const MIN_COLUMN_WIDTH = 48;
const MAX_COLUMN_WIDTH = 280;

const tableStyle: CSSProperties = { borderCollapse: 'collapse', width: '100%' };

const cellStyle: CSSProperties = {
  height: '1.45em',
  maxWidth: MAX_COLUMN_WIDTH,
  minWidth: MIN_COLUMN_WIDTH,
  overflow: 'hidden',
  padding: '2px 6px',
  textAlign: 'left',
  textOverflow: 'ellipsis',
  verticalAlign: 'top',
  whiteSpace: 'pre',
};

/** TABLIST_HEADERS header cells: bold, dimmed, not clickable (same look as the LIST-style header strip). */
const headerCellStyle: CSSProperties = {
  ...cellStyle,
  color: 'rgba(255, 255, 255, 0.55)',
  cursor: 'default',
  fontWeight: 'bold',
};

const rowStyle: CSSProperties = { cursor: 'pointer' };

/**
 * TABLIST / TABLIST_HEADERS body as a real table: one column per tab stop, widths from the widest cell
 * (clamped by min/max), header and rows in the SAME table so their columns line up. Layout only: row
 * semantics (selection, header never selectable, colour reset at each tab) stay in `DialogInteraction`
 * and `ColoredText`; the whole row is the click target.
 */
export function DialogTabTable({
  header,
  onSelect,
  rows,
  selection,
}: {
  /** TABLIST_HEADERS header line (raw, tab separated), else null. */
  header: null | string;
  onSelect: (index: number) => void;
  rows: readonly string[];
  selection: number;
}): ReactElement {
  const headerCells = header === null || header === '' ? null : cellsOf(header);
  const rowCells = rows.map(cellsOf);
  const columns = Math.max(headerCells?.length ?? 1, ...rowCells.map((cells) => cells.length));

  return (
    <table style={tableStyle}>
      {headerCells !== null && (
        <thead>
          <tr>
            <RowCells cells={headerCells} columns={columns} header />
          </tr>
        </thead>
      )}
      <tbody>
        {rowCells.map((cells, index) => (
          <tr
            aria-selected={index === selection}
            key={index}
            onClick={() => onSelect(index)}
            style={{ ...rowStyle, backgroundColor: index === selection ? ROW_SELECTED_BG : 'transparent' }}
          >
            <RowCells cells={cells} columns={columns} header={false} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Tab-separated cells of one body line; an empty line is one empty cell (a real, selectable row). */
function cellsOf(line: string): string[] {
  return line.split('\t');
}

/**
 * Cells of one row, the last one spanning the columns the row does not have, so a short row (a footer
 * line without tabs) never widens the first column of every other row.
 */
function RowCells({ cells, columns, header }: { cells: string[]; columns: number; header: boolean }): ReactElement {
  const Cell = header ? 'th' : 'td';

  return (
    <>
      {cells.map((cell, index) => (
        <Cell
          colSpan={index === cells.length - 1 ? columns - index : 1}
          key={index}
          scope={header ? 'col' : undefined}
          style={header ? headerCellStyle : cellStyle}
        >
          <ColoredText text={cell} />
        </Cell>
      ))}
    </>
  );
}
