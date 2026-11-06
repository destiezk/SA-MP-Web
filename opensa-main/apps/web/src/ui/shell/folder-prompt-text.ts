import type { DirectoryPickerMode } from '@opensa/loaders';

/** The extra line under the folder prompt for a browser that cannot use the File System Access picker, or `null`. */
export function folderPickerNote(mode: DirectoryPickerMode): null | string {
  if (mode === 'input') {
    return (
      'This browser has no direct folder access. It will ask to “upload” the folder’s files — nothing is uploaded, ' +
      'they are only read locally. The choice is not remembered, so you will pick the folder again on your next visit; ' +
      'Chrome or Edge remember it.'
    );
  }
  if (mode === 'none') {
    return 'This browser cannot select a folder. Use a Chromium-based browser such as Chrome, Edge or Brave.';
  }

  return null;
}
