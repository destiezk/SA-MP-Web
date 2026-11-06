import type { TrackedMenu } from '@samp-web/client/samp-session.js';

import { type CSSProperties, type ReactElement } from 'react';

import '../hud/native-units.css';
import './menu-panel.css';

/** CSS custom properties the stylesheet reads (position and widths are dynamic, everything else is static CSS). */
type MenuVars = CSSProperties & {
  '--menu-col-1': number;
  '--menu-col-2'?: number;
  '--menu-x': number;
  '--menu-y': number;
};

/**
 * The server menu (RPC 76/77): title, optional column headers and the rows, drawn at the CreateMenu
 * position on the 640 x 448 HUD grid. PURE VIEW: the highlight (`selection`) and the replies live in the
 * host; hover / click are reported upward. Disabled rows (and every row of a disabled menu) are greyed and
 * report nothing. Header cells render only when a column has a header (an empty header is not drawn).
 *
 * A11y (judgement, cheap): each ROW is one `menuitem` (a two-column row is not two items), the highlighted
 * row is `aria-current` and named by the menu's `aria-activedescendant`; keys still arrive through the host's
 * window handler, so the panel itself takes no focus. `onClose` (touch devices have no Esc) adds a Close button.
 */
export function MenuPanel({
  menu,
  onClose,
  onHover,
  onSelect,
  selection,
}: {
  menu: TrackedMenu;
  /** Shows a Close button that leaves the menu (the host passes it on touch devices only). */
  onClose?: () => void;
  /** Pointer entered a selectable row. */
  onHover: (row: number) => void;
  /** Pointer clicked a selectable row. */
  onSelect: (row: number) => void;
  /** Highlighted row index, or -1 for none. */
  selection: number;
}): ReactElement {
  const columns = menu.headers.length;
  const hasHeaders = menu.headers.some((header) => header !== '');
  const vars: MenuVars = {
    '--menu-col-1': menu.widths[0] ?? 0,
    '--menu-x': menu.position.x,
    '--menu-y': menu.position.y,
  };
  if (columns > 1) {
    vars['--menu-col-2'] = menu.widths[1] ?? 0;
  }

  const rowId = (row: number): string => `sa-menu-${menu.id}-row-${row}`;
  const active = selection >= 0 && selection < menu.rows.length ? rowId(selection) : undefined;

  return (
    <div aria-activedescendant={active} aria-label={menu.title} className="sa-menu" role="menu" style={vars}>
      <div className="sa-menu-titlebar">
        <div className="sa-menu-title">{menu.title}</div>
        {onClose !== undefined && (
          <button className="sa-menu-close" onClick={onClose} type="button">
            Close
          </button>
        )}
      </div>
      <div className="sa-menu-grid" data-columns={columns}>
        {hasHeaders &&
          menu.headers.map((header, column) => (
            <div className="sa-menu-header" key={`h${column}`}>
              {header}
            </div>
          ))}
        {menu.rows.map((row, index) => {
          const selectable = menu.enabled && row.enabled;

          return (
            <div
              aria-current={selectable && index === selection ? 'true' : undefined}
              aria-disabled={!selectable}
              className="sa-menu-row"
              id={rowId(index)}
              key={index}
              role="menuitem"
            >
              {row.cells.map((cell, column) => (
                <div
                  className="sa-menu-cell"
                  data-disabled={!selectable}
                  data-selected={selectable && index === selection}
                  key={column}
                  onClick={selectable ? () => onSelect(index) : undefined}
                  onMouseEnter={selectable ? () => onHover(index) : undefined}
                >
                  {cell}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
