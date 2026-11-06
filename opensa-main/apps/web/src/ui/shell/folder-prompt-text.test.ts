import { describe, expect, it } from 'vitest';

import { folderPickerNote } from './folder-prompt-text';

describe('folderPickerNote', () => {
  describe('negative cases', () => {
    it('adds no note when the browser has the native picker', () => {
      expect(folderPickerNote('native')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('explains the upload wording and the missing memory for the input fallback', () => {
      const note = folderPickerNote('input');

      expect(note).toContain('nothing is uploaded');
      expect(note).toContain('not remembered');
    });

    it('names the supported browsers when no mechanism exists', () => {
      expect(folderPickerNote('none')).toContain('Chrome, Edge or Brave');
    });
  });
});
