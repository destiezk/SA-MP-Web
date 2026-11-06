import { describe, expect, it } from 'vitest';

import type { PickerEnvironment } from './directory-fallback';

import {
  directoryFromFiles,
  directoryPickerMode,
  isSyntheticDirectory,
  pickDirectoryViaInput,
  pickGameDirectory,
} from './directory-fallback';
import { browserInstallSource } from './install-source';

const VER2_EMPTY = new Uint8Array([0x56, 0x45, 0x52, 0x32, 0, 0, 0, 0]);

/** A hidden-input double: an EventTarget with the bits `pickDirectoryViaInput` touches. */
class FakeInput extends EventTarget {
  readonly attributes = new Map<string, string>();
  clicked = false;
  files: File[] = [];
  hidden = false;
  multiple = false;
  removed = false;
  type = '';
  webkitdirectory = false;
  click(): void {
    this.clicked = true;
  }
  remove(): void {
    this.removed = true;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
}

function fakeDocument(input: FakeInput): Document {
  return {
    body: { append: () => undefined },
    createElement: () => input,
  } as unknown as Document;
}

function fileAt(path: string, content: string | Uint8Array = 'x'): File {
  const file = new File([content as BlobPart], path.split('/').pop() ?? path);
  Object.defineProperty(file, 'webkitRelativePath', { value: path });

  return file;
}

async function namesOf(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = [];
  for await (const entry of dir.values()) {
    names.push(`${entry.kind}:${entry.name}`);
  }

  return names.sort();
}

describe('directoryPickerMode', () => {
  describe('negative cases', () => {
    it('is none without the picker and without a webkitdirectory input', () => {
      const input = { type: '' };

      expect(directoryPickerMode({ document: { createElement: () => input } as unknown as Document })).toBe('none');
    });

    it('is none when there is no document at all', () => {
      expect(directoryPickerMode({})).toBe('none');
    });
  });

  describe('positive cases', () => {
    it('is native when showDirectoryPicker exists', () => {
      expect(directoryPickerMode({ showDirectoryPicker: () => Promise.resolve() })).toBe('native');
    });

    it('is input in a browser that only has webkitdirectory (stock Brave)', () => {
      expect(directoryPickerMode({ document: fakeDocument(new FakeInput()) })).toBe('input');
    });
  });
});

describe('directoryFromFiles', () => {
  describe('negative cases', () => {
    it('rejects a missing file or folder with NotFoundError', async () => {
      const dir = directoryFromFiles([fileAt('GTA/models/gta3.img')]);

      await expect(dir.getFileHandle('nope')).rejects.toMatchObject({ name: 'NotFoundError' });
      await expect(dir.getDirectoryHandle('nope')).rejects.toMatchObject({ name: 'NotFoundError' });
    });

    it('is empty for no files', async () => {
      await expect(namesOf(directoryFromFiles([]))).resolves.toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('drops the picked folder name and nests the rest', async () => {
      const dir = directoryFromFiles([fileAt('GTA San Andreas/models/gta3.img'), fileAt('GTA San Andreas/gta_sa.exe')]);

      expect(dir.name).toBe('GTA San Andreas');
      await expect(namesOf(dir)).resolves.toEqual(['directory:models', 'file:gta_sa.exe']);
      const models = await dir.getDirectoryHandle('models');
      await expect(namesOf(models)).resolves.toEqual(['file:gta3.img']);
    });

    it('serves the original File lazily through getFile', async () => {
      const file = fileAt('GTA/data/gta.dat', 'abc');
      const dir = directoryFromFiles([file]);
      const handle = await (await dir.getDirectoryHandle('data')).getFileHandle('gta.dat');

      await expect(handle.getFile()).resolves.toBe(file);
    });

    it('is marked synthetic so it is never written to IndexedDB', () => {
      expect(isSyntheticDirectory(directoryFromFiles([]))).toBe(true);
      expect(isSyntheticDirectory({})).toBe(false);
    });

    it('feeds browserInstallSource exactly like a real handle', async () => {
      const dir = directoryFromFiles([fileAt('GTA/models/gta3.img', VER2_EMPTY), fileAt('GTA/data/gta.dat')]);
      const source = await browserInstallSource(dir);

      expect(source.gta3.names).toEqual([]);
      await expect(source.looseFiles()).resolves.toEqual(['data/gta.dat']);
    });
  });
});

describe('browserInstallSource over a chosen folder', () => {
  describe('negative cases', () => {
    it('reports a folder without models/gta3.img', async () => {
      await expect(browserInstallSource(directoryFromFiles([fileAt('Docs/readme.txt')]))).rejects.toThrow(
        'models/gta3.img not found',
      );
    });
  });
});

describe('pickDirectoryViaInput', () => {
  describe('negative cases', () => {
    it('rejects with AbortError when the dialog is dismissed', async () => {
      const input = new FakeInput();
      const result = pickDirectoryViaInput(fakeDocument(input));
      input.dispatchEvent(new Event('cancel'));

      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      expect(input.removed).toBe(true);
    });

    it('rejects with AbortError when the chosen folder is empty', async () => {
      const input = new FakeInput();
      const result = pickDirectoryViaInput(fakeDocument(input));
      input.dispatchEvent(new Event('change'));

      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  describe('positive cases', () => {
    it('opens a hidden webkitdirectory input synchronously (keeps the user gesture) and resolves a directory', async () => {
      const input = new FakeInput();
      const result = pickDirectoryViaInput(fakeDocument(input));

      expect(input.clicked).toBe(true);
      expect(input.attributes.get('webkitdirectory')).toBe('');
      input.files = [fileAt('GTA/data/gta.dat')];
      input.dispatchEvent(new Event('change'));

      const dir = await result;
      await expect(namesOf(dir)).resolves.toEqual(['directory:data']);
      expect(input.removed).toBe(true);
    });
  });
});

describe('pickGameDirectory', () => {
  describe('negative cases', () => {
    it('rejects with a readable message when no mechanism exists', async () => {
      await expect(pickGameDirectory({})).rejects.toThrow('This browser cannot select a folder');
    });
  });

  describe('positive cases', () => {
    it('prefers the native picker, with the remembered id and read mode', async () => {
      const calls: unknown[] = [];
      const handle = { name: 'native' } as unknown as FileSystemDirectoryHandle;
      const env: PickerEnvironment = {
        showDirectoryPicker: (options: unknown) => {
          calls.push(options);

          return Promise.resolve(handle);
        },
      };

      await expect(pickGameDirectory(env)).resolves.toBe(handle);
      expect(calls).toEqual([{ id: 'opensa-game', mode: 'read' }]);
    });

    it('falls back to the input when only webkitdirectory exists', async () => {
      const input = new FakeInput();
      const result = pickGameDirectory({ document: fakeDocument(input) });
      input.files = [fileAt('GTA/data/gta.dat')];
      input.dispatchEvent(new Event('change'));

      await expect(namesOf(await result)).resolves.toEqual(['directory:data']);
    });
  });
});
