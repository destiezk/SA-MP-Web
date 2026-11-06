/**
 * Folder selection for browsers without the File System Access API (stock Brave, for one). Chromium-based browsers
 * that have `showDirectoryPicker` use it (and can remember the folder); every other browser with
 * `<input type="file" webkitdirectory>` goes through {@link pickDirectoryViaInput}, which wraps the chosen `File`s in an
 * object with the same read-only surface the local loader uses from a `FileSystemDirectoryHandle` (`values()`,
 * `getFile()`), so the rest of the loader is unchanged. Files stay on disk: a `File` is a lazy reference, and the
 * 1 GB `gta3.img` is still sliced on demand. Such a folder cannot be remembered across visits (it is not
 * structured-cloneable), and the browser shows its own "upload N files" confirmation although nothing is uploaded.
 */

/** How the game folder can be chosen in this browser. */
export type DirectoryPickerMode = 'input' | 'native' | 'none';

/** The window pieces the picker needs; injected so the choice is unit-testable. */
export interface PickerEnvironment {
  document?: Document;
  showDirectoryPicker?: unknown;
}

interface DirNode {
  readonly dirs: Map<string, DirNode>;
  readonly files: Map<string, File>;
  name: string;
}

const SYNTHETIC = new WeakSet<object>();

/**
 * A read-only directory handle over files from a `webkitdirectory` input. The first segment of each
 * `webkitRelativePath` is the picked folder itself and is dropped, so paths are relative to the install root.
 */
export function directoryFromFiles(files: Iterable<File>): FileSystemDirectoryHandle {
  const root: DirNode = { dirs: new Map(), files: new Map(), name: '' };
  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/').filter((part) => part !== '');
    if (file.webkitRelativePath && parts.length > 1) {
      root.name ||= parts[0];
      parts.shift();
    }
    const fileName = parts.pop();
    if (!fileName) {
      continue;
    }
    let node = root;
    for (const part of parts) {
      let child = node.dirs.get(part);
      if (!child) {
        child = { dirs: new Map(), files: new Map(), name: part };
        node.dirs.set(part, child);
      }
      node = child;
    }
    node.files.set(fileName, file);
  }

  return directoryHandleOf(root);
}

/** Which way of choosing a folder this browser supports: the real picker, the `webkitdirectory` input, or neither. */
export function directoryPickerMode(env: PickerEnvironment = window): DirectoryPickerMode {
  if (typeof env.showDirectoryPicker === 'function') {
    return 'native';
  }
  const input = env.document?.createElement('input');

  return input && 'webkitdirectory' in input ? 'input' : 'none';
}

/** `true` for a handle made by {@link directoryFromFiles} — it must not be written to IndexedDB. */
export function isSyntheticDirectory(handle: object): boolean {
  return SYNTHETIC.has(handle);
}

/** Open the browser's folder chooser through a hidden `webkitdirectory` input. A dismissed dialog rejects with an `AbortError`. */
export function pickDirectoryViaInput(doc: Document): Promise<FileSystemDirectoryHandle> {
  return new Promise((resolve, reject) => {
    const input = doc.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    input.setAttribute('webkitdirectory', '');
    const abort = (): void => {
      input.remove();
      reject(new DOMException('folder selection cancelled', 'AbortError'));
    };
    input.addEventListener('change', () => {
      const files = [...(input.files ?? [])];
      input.remove();
      if (files.length === 0) {
        reject(new DOMException('no folder chosen', 'AbortError'));

        return;
      }
      resolve(directoryFromFiles(files));
    });
    input.addEventListener('cancel', abort);
    doc.body.append(input);
    input.click();
  });
}

/** Pick the game folder with the best mechanism this browser has. Call it first thing in the click handler (user gesture). */
export function pickGameDirectory(env: PickerEnvironment = window): Promise<FileSystemDirectoryHandle> {
  const mode = directoryPickerMode(env);
  if (mode === 'native') {
    return (env as Window).showDirectoryPicker({ id: 'opensa-game', mode: 'read' });
  }
  if (mode === 'input' && env.document) {
    return pickDirectoryViaInput(env.document);
  }

  return Promise.reject(
    new Error(
      'This browser cannot select a folder. Use a Chromium-based browser such as Chrome, Edge or Brave to play from your own GTA San Andreas folder.',
    ),
  );
}

/** An async iterator over an already-built list (the entries are in memory, so nothing is awaited). */
function asyncIterator<T>(items: readonly T[]): AsyncIterableIterator<T> {
  let index = 0;
  const iterator: AsyncIterableIterator<T> = {
    next: () =>
      Promise.resolve(
        index < items.length
          ? { done: false as const, value: items[index++] }
          : { done: true as const, value: undefined },
      ),
    [Symbol.asyncIterator]: () => iterator,
  };

  return iterator;
}

function directoryHandleOf(node: DirNode): FileSystemDirectoryHandle {
  const fileHandle = (name: string, file: File): FileSystemFileHandle =>
    ({
      getFile: () => Promise.resolve(file),
      kind: 'file',
      name,
      queryPermission: () => Promise.resolve('granted'),
      requestPermission: () => Promise.resolve('granted'),
    }) as unknown as FileSystemFileHandle;
  const values = (): AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle> =>
    asyncIterator([
      ...[...node.dirs.values()].map((child) => directoryHandleOf(child)),
      ...[...node.files].map(([name, file]) => fileHandle(name, file)),
    ]);
  const notFound = (name: string): DOMException => new DOMException(`${name} not found`, 'NotFoundError');
  const handle = {
    getDirectoryHandle: (name: string): Promise<FileSystemDirectoryHandle> => {
      const child = node.dirs.get(name);

      return child ? Promise.resolve(directoryHandleOf(child)) : Promise.reject(notFound(name));
    },
    getFileHandle: (name: string): Promise<FileSystemFileHandle> => {
      const file = node.files.get(name);

      return file ? Promise.resolve(fileHandle(name, file)) : Promise.reject(notFound(name));
    },
    kind: 'directory',
    name: node.name,
    queryPermission: () => Promise.resolve('granted'),
    requestPermission: () => Promise.resolve('granted'),
    values,
  } as unknown as FileSystemDirectoryHandle;
  SYNTHETIC.add(handle);

  return handle;
}
