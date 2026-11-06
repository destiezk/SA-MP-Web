import type { DirectoryPickerMode } from '@opensa/loaders';
import type { ReactElement, ReactNode } from 'react';

import { directoryPickerMode } from '@opensa/loaders';
import { useState } from 'react';

import { folderPickerNote } from './folder-prompt-text';

interface FolderPromptProps {
  /** Last error (e.g. permission denied) to show under the button. */
  detail?: string;
  /** The game's disclaimer, shown above the prompt until it has been accepted. */
  disclaimer?: ReactNode;
  onChoose: () => void;
  /** How this browser can pick a folder; detected on first render when omitted. */
  pickerMode?: DirectoryPickerMode;
}

/**
 * Local loader (plan 053): asks the user to pick their GTA San Andreas install folder, with the selected
 * game's disclaimer above it (plan 056). The pick must run in this button's click — `showDirectoryPicker`
 * (or the `webkitdirectory` input fallback) needs a user gesture — so loading only starts once it's granted.
 */
export function FolderPrompt({ detail, disclaimer, onChoose, pickerMode }: FolderPromptProps): ReactElement {
  const [detected] = useState(directoryPickerMode);
  const mode = pickerMode ?? detected;
  const note = folderPickerNote(mode);

  return (
    <nav className="sa-menu">
      {disclaimer ? <div className="sa-menu__note">{disclaimer}</div> : null}
      <p className="sa-menu__note">
        We can&rsquo;t ship the original game assets, so you need to play from your own legitimate copy of GTA San
        Andreas. Select your installed game folder to continue — nothing is uploaded; the files are read locally in your
        browser.
      </p>
      {note ? <p className="sa-menu__note">{note}</p> : null}
      <button className="sa-menu__item" disabled={mode === 'none'} onClick={onChoose} type="button">
        Choose game folder
      </button>
      {detail ? <p className="sa-menu__note">{detail}</p> : null}
    </nav>
  );
}
