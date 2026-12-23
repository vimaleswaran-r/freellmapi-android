import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MANIFEST_KEY_PREFIXES, MANIFEST_PROVIDERS } from '../../providers/manifest-providers.js';
import { getProvider } from '../../providers/index.js';

describe('providers.manifest synchronization', () => {
  it('stays in sync between shared/providers.manifest.json and registered providers', () => {
    const manifestPath = path.resolve(import.meta.dirname, '../../../../shared/providers.manifest.json');
    const json = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
      id: string;
      keyPrefix?: string;
    }>;

    expect(MANIFEST_PROVIDERS).toEqual(json);
    for (const entry of json) {
      expect(getProvider(entry.id as never)).toBeDefined();
      if (entry.keyPrefix) {
        expect(MANIFEST_KEY_PREFIXES[entry.keyPrefix]).toBe(entry.id);
      }
    }
  });
});
