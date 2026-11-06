import { parseEmbeddedColors } from '@opensa/game/textdraws/color-embedding';
import { Fragment, type ReactElement } from 'react';

/** Server strings remain React text nodes; no HTML or GTA gametext interpretation. */
export function ColoredText({ resetAtTabs = false, text }: { resetAtTabs?: boolean; text: string }): ReactElement {
  const cells = resetAtTabs ? text.split('\t') : [text];

  return (
    <>
      {cells.map((cell, index) => (
        <Fragment key={index}>
          {index > 0 && '\t'}
          {parseEmbeddedColors(cell).map((run, runIndex) => (
            <span
              key={runIndex}
              style={run.color === null ? undefined : { color: `#${run.color.toString(16).padStart(6, '0')}` }}
            >
              {run.text}
            </span>
          ))}
        </Fragment>
      ))}
    </>
  );
}
