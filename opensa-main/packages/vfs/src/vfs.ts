import type { AssetSink, GroupName, Manifest } from '@opensa/loaders';
import type { AssetFileSystem } from '@opensa/renderware/archive';

/**
 * In-memory Virtual File System (plan 050): receives the loader's chunk zips (`AssetSink`), unzips them
 * with fflate, and serves every entry by name behind `AssetFileSystem`. Keys are the names as packed —
 * bare for model-archive files (`cj.dff`, `la.col`, `lae.ipl`) and relative paths for loose files
 * (`data/gta.dat`, `text/american.gxt`). `verify` cross-checks the result against the manifest.
 */
import { unzipSync } from 'fflate';

import { manifestTotals, verifyTotals } from './verify';

export class Vfs implements AssetFileSystem, AssetSink {
  get names(): string[] {
    return [...new Set([...this.catalogNames, ...this.files.keys()])];
  }
  get residency(): { catalogFiles: number; residentBytes: number; residentFiles: number } {
    return {
      catalogFiles: this.names.length,
      residentBytes: [...this.files.values()].reduce((total, bytes) => total + bytes.length, 0),
      residentFiles: this.files.size,
    };
  }
  private readonly addedChunks = new Set<string>();

  private catalogNames: readonly string[] = [];

  private chunkCount = 0;

  private entryCount = 0;
  private readonly files = new Map<string, Uint8Array>();
  private resolveEntries: ((names: readonly string[]) => Promise<void>) | null = null;
  /** Unzip a delivered chunk and index its entries. Idempotent — a re-delivered chunk (retry/StrictMode)
   *  is ignored, so the verify counts stay correct. */
  addChunk(_group: GroupName, file: string, zipBytes: Uint8Array): void {
    if (this.addedChunks.has(file)) {
      return;
    }
    this.addedChunks.add(file);
    const entries = unzipSync(zipBytes);
    for (const name of Object.keys(entries)) {
      this.files.set(name, entries[name]);
      this.entryCount += 1;
    }
    this.chunkCount += 1;
  }

  /** Raw ingest (local loader): index already-unzipped files under a synthetic chunk id. Idempotent on
   *  `chunkId`, accounting like {@link addChunk} so `verify` works against a synthesised manifest. */
  addFiles(chunkId: string, entries: Iterable<readonly [string, Uint8Array]>): void {
    if (this.addedChunks.has(chunkId)) {
      return;
    }
    this.addedChunks.add(chunkId);
    for (const [name, bytes] of entries) {
      this.files.set(name, bytes);
      this.entryCount += 1;
    }
    this.chunkCount += 1;
  }

  async ensure(names: readonly string[]): Promise<void> {
    const missing = [...new Set(names)].filter((name) => !this.files.has(name));
    if (missing.length === 0) return;
    if (!this.resolveEntries) throw new Error(`Asset files are not resident: ${missing.join(', ')}`);
    await this.resolveEntries(missing);
    const absent = missing.filter((name) => !this.files.has(name));
    if (absent.length > 0) throw new Error(`Asset resolver did not deliver: ${absent.join(', ')}`);
  }

  get(name: string): ArrayBuffer | null {
    const bytes = this.files.get(name);

    return bytes ? new Uint8Array(bytes).buffer : null;
  }

  getText(name: string): null | string {
    const bytes = this.files.get(name);

    return bytes ? new TextDecoder().decode(bytes) : null;
  }

  has(name: string): boolean {
    return this.files.has(name);
  }

  setCatalog(names: readonly string[], ensure: (names: readonly string[]) => Promise<void>): void {
    this.catalogNames = [...names];
    this.resolveEntries = ensure;
  }

  /** Problems vs the manifest (empty = every chunk delivered and every entry present). */
  verify(manifest: Manifest): string[] {
    return verifyTotals(manifestTotals(manifest), { chunks: this.chunkCount, entries: this.entryCount });
  }
}
