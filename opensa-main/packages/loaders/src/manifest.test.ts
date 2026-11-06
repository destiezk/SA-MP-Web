import { describe, expect, it } from 'vitest';

import { allChunks, chunkUrl, chunkUrls, manifestDir, parseManifest } from './manifest';

const valid = {
  chunks: {
    audio: [{ bytes: 320, cached: true, entries: 9, file: 'audio-ffff.zip', hash: 'ffff' }],
    data: [{ bytes: 100, cached: false, entries: 3, file: 'data-aaaa.zip', hash: 'aaaa' }],
    models: [{ bytes: 200, cached: true, entries: 5, file: 'models-bbbb.zip', hash: 'bbbb' }],
    others: [{ bytes: 150, cached: true, entries: 4, file: 'others-eeee.zip', hash: 'eeee' }],
    textures: [
      { bytes: 300, cached: true, entries: 7, file: 'textures-cccc.zip', hash: 'cccc' },
      { bytes: 400, cached: true, entries: 9, file: 'textures-dddd.zip', hash: 'dddd' },
    ],
  },
  game: 'original',
  version: 'original-0.1.0',
};

describe('parseManifest', () => {
  describe('negative cases', () => {
    it('rejects malformed ranges, unknown chunks and unsafe paths', () => {
      const entry = { bytes: 3, chunk: 'models-bbbb.zip', crc: 123, method: 8, offset: 20, size: 12 };
      for (const broken of [
        { ...entry, offset: -1 },
        { ...entry, chunk: 'missing.zip' },
        { ...entry, bytes: 500 },
        { ...entry, method: 99 },
        { ...entry, crc: -1 },
      ]) {
        expect(() => parseManifest({ ...valid, entries: { 'car.dff': broken } })).toThrow('invalid range fields');
      }
      expect(() => parseManifest({ ...valid, entries: { '../car.dff': entry } })).toThrow('invalid');
    });

    it('throws when the manifest is not an object', () => {
      expect(() => parseManifest(null)).toThrow('not an object');
      expect(() => parseManifest('nope')).toThrow('not an object');
    });

    it('throws when game/version are missing', () => {
      expect(() => parseManifest({ chunks: {} })).toThrow('game/version');
    });

    it('throws when a group is not an array', () => {
      const broken = { ...valid, chunks: { ...valid.chunks, models: 'x' } };
      expect(() => parseManifest(broken)).toThrow('chunks.models is not an array');
    });

    it('throws when the audio group is missing from the chunks', () => {
      const withoutAudio: Record<string, unknown> = { ...valid.chunks, audio: undefined };
      delete withoutAudio.audio;
      expect(() => parseManifest({ ...valid, chunks: withoutAudio })).toThrow('chunks.audio is not an array');
    });

    it('throws when a chunk has invalid fields', () => {
      const broken = {
        ...valid,
        chunks: { ...valid.chunks, data: [{ bytes: '100', cached: false, entries: 3, file: 'd.zip', hash: 'a' }] },
      };
      expect(() => parseManifest(broken)).toThrow('chunks.data[0] has invalid fields');
    });

    it('throws when a chunk cached flag is not a boolean', () => {
      const broken = {
        ...valid,
        chunks: { ...valid.chunks, models: [{ bytes: 1, cached: 'yes', entries: 1, file: 'm.zip', hash: 'm' }] },
      };
      expect(() => parseManifest(broken)).toThrow('chunks.models[0] has invalid fields');
    });
  });

  describe('positive cases', () => {
    it('preserves an optional entry range index while accepting legacy manifests', () => {
      const entries = { 'car.dff': { bytes: 3, chunk: 'models-bbbb.zip', crc: 123, method: 8, offset: 20, size: 12 } };
      expect(parseManifest({ ...valid, entries }).entries).toEqual(entries);
      expect(parseManifest(valid).entries).toBeUndefined();
    });

    it('parses a well-formed manifest', () => {
      const manifest = parseManifest(valid);
      expect(manifest.game).toBe('original');
      expect(manifest.version).toBe('original-0.1.0');
      expect(manifest.chunks.textures).toHaveLength(2);
    });
  });
});

describe('manifestDir', () => {
  describe('positive cases', () => {
    it('strips the file name to leave the directory', () => {
      expect(manifestDir('http://host/original-0.1.0/manifest.json')).toBe('http://host/original-0.1.0');
    });
  });
});

describe('chunkUrl', () => {
  describe('positive cases', () => {
    it('joins the directory and chunk file, tolerating a trailing slash', () => {
      const info = { bytes: 1, cached: true, entries: 1, file: 'textures-cccc.zip', hash: 'cccc' };
      expect(chunkUrl('http://host/v', info)).toBe('http://host/v/textures-cccc.zip');
      expect(chunkUrl('http://host/v/', info)).toBe('http://host/v/textures-cccc.zip');
    });
  });
});

describe('allChunks', () => {
  describe('positive cases', () => {
    it('flattens every chunk in data → others → models → textures → audio order, tagged by group', () => {
      const chunks = allChunks(parseManifest(valid));
      expect(chunks.map((c) => c.group)).toEqual(['data', 'others', 'models', 'textures', 'textures', 'audio']);
      expect(chunks.map((c) => c.file)).toEqual([
        'data-aaaa.zip',
        'others-eeee.zip',
        'models-bbbb.zip',
        'textures-cccc.zip',
        'textures-dddd.zip',
        'audio-ffff.zip',
      ]);
    });
  });
});

describe('chunkUrls', () => {
  describe('positive cases', () => {
    it('builds every chunk URL under the given directory', () => {
      expect(chunkUrls(parseManifest(valid), 'http://host/v')).toEqual([
        'http://host/v/data-aaaa.zip',
        'http://host/v/others-eeee.zip',
        'http://host/v/models-bbbb.zip',
        'http://host/v/textures-cccc.zip',
        'http://host/v/textures-dddd.zip',
        'http://host/v/audio-ffff.zip',
      ]);
    });
  });
});
