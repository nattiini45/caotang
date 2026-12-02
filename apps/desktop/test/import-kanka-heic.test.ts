import { describe, expect, it } from 'vitest';

import type { KankaImport } from '@caotang/import-kanka';
import { prepareKankaHeicPictures } from '../src/import-preview/kanka-source.js';
import { lossOf } from '../src/import-preview/splitter-source.js';

const HEIC = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

function fixture(): KankaImport {
  return {
    campaign: 'Campaign',
    info: { kankaVersion: '2.1', version: '2' },
    entities: [],
    pages: [{ title: 'Elena', body: '# Elena\n\n![Elena](import:kanka-image-1)\n\nText.', description: '' }],
    keywords: new Map(),
    keywordOverflow: [],
    history: null,
    gallery: { title: 'Campaign gallery', body: '![Dawn](import:kanka-image-1)\n\nDawn' },
    assets: [{ ref: 'import:kanka-image-1', name: 'elena.heic', bytes: HEIC.length }],
    assetData: new Map([['import:kanka-image-1', HEIC]]),
    remoteImages: [],
    dropped: { scripts: 0, styles: 0, iframes: 0, forms: 0, eventAttrs: 0, unsafeLinks: 0, media: 0 },
    losses: [],
    refusedSvg: 0,
    missingPictures: 0,
    unresolvedMentions: 0,
    privateEntities: 0,
  };
}

describe('Kanka HEIC pictures', () => {
  it('converts HEIC bytes where the host can decode them', async () => {
    const read = fixture();
    await prepareKankaHeicPictures(read, { heicToJpeg: async () => JPEG });
    expect(read.assetData.get('import:kanka-image-1')).toBe(JPEG);
    expect(read.assets[0]?.bytes).toBe(JPEG.length);
    expect(read.assets[0]?.name).toBe('elena.jpg');
    expect(read.pages[0]?.body).toContain('](import:kanka-image-1)');
    expect(read.losses).toHaveLength(0);
  });

  it('skips a conversion result that is not JPEG instead of letting it refuse the campaign', async () => {
    const read = fixture();
    await prepareKankaHeicPictures(read, { heicToJpeg: async () => HEIC });
    expect(read.assetData.has('import:kanka-image-1')).toBe(false);
    expect(read.losses[0]?.detail).toMatchObject({ reason: 'heic' });
  });

  it('skips HEIC when conversion throws instead of refusing the campaign', async () => {
    const read = fixture();
    await prepareKankaHeicPictures(read, { heicToJpeg: async () => { throw new Error('decode failed'); } });
    expect(read.assetData.has('import:kanka-image-1')).toBe(false);
    expect(lossOf(read.losses[0]!).message).toContain('elena.heic');
  });

  it('skips HEIC as a named loss where the host cannot decode it', async () => {
    const read = fixture();
    await prepareKankaHeicPictures(read, undefined);
    expect(read.assetData.has('import:kanka-image-1')).toBe(false);
    expect(read.assets).toHaveLength(0);
    expect(read.pages[0]?.body).not.toContain('import:kanka-image-1');
    expect(read.gallery?.body).not.toContain('import:kanka-image-1');
    expect(lossOf(read.losses[0]!).message).toContain('elena.heic');
    expect(lossOf(read.losses[0]!).message).toContain('HEIC');
  });
});
