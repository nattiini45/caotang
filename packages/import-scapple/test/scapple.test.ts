/** The Scapple reader (#295): notes, arrows, ID ranges, inferred styles, spatial groups, images and refusals. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { parseScappleIdRange, readScapple } from '../src/index.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const fixture = (version = '1.2'): string => `<?xml version="1.0" encoding="UTF-8"?>
<ScappleDocument Version="${version}" ID="board">
  <Notes>
    <Note ID="1" FontSize="12" Position="20,20" Width="100"><Appearance><TextColor>0.985948 0.0 0.026947</TextColor></Appearance><String>Mara Vale
A smuggler.</String><ConnectedNoteIDs>2,99</ConnectedNoteIDs><PointsToNoteIDs>2,99</PointsToNoteIDs></Note>
    <Note ID="2" FontSize="12" Position="20,120" Width="100"><Appearance><Fill>0.743297 0.900298 0.994537</Fill><Border>0.668971 0.810269 0.895079</Border></Appearance><String>Harbour</String></Note>
    <Note ID="3" Position="300,20" Width="100"><Appearance><Alignment>Left</Alignment></Appearance><ImageData Type="PNG" Name="portrait.png">${PNG}</ImageData></Note>
  </Notes>
  <BackgroundShapes><Shape ID="7" Position="0,0" Width="180" Height="180"><Appearance><Fill>1 1 1</Fill></Appearance></Shape></BackgroundShapes>
  <NoteStyles>
    <Style Name="Red Text" ID="red" AffectTextColor="Yes" AffectNoteBody="No" AffectFontStyle="No"><TextColor>0.985948 0.0 0.026947</TextColor></Style>
    <Style Name="Bubble (Blue)" ID="blue" AffectTextColor="No" AffectNoteBody="Yes" AffectFontStyle="No"><FillColor>0.743297 0.900298 0.994537</FillColor><BorderColor>0.668971 0.810269 0.895079</BorderColor></Style>
  </NoteStyles>
  <UISettings><BackgroundColor>1 1 1</BackgroundColor></UISettings>
</ScappleDocument>`;

describe('parseScappleIdRange', () => {
  it('reads comma-separated inclusive ranges', () => {
    expect(parseScappleIdRange('1,3-5,7')).toEqual([1, 3, 4, 5, 7]);
    expect(parseScappleIdRange('')).toEqual([]);
    expect(parseScappleIdRange('1-10000')).toHaveLength(64);
  });
});

describe('readScapple', () => {
  it.each(['1.1', '1.2'])('reads a Scapple %s board with notes, arrows, styles and an image', (version) => {
    const result = readScapple(new Uint8Array(readFileSync(`packages/import-scapple/test/fixtures/board-${version}.scap`)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.version).toBe(version);
    expect(result.value.notes).toHaveLength(3);
    expect(result.value.notes[0]).toMatchObject({ id: 1, connected: [2, 99], pointsTo: [2, 99], styles: ['Red Text'] });
    expect(result.value.notes[1]?.styles).toEqual(['Bubble (Blue)']);
    expect(result.value.notes[2]?.image).toMatchObject({ name: 'portrait.png', supported: true });
    expect(result.value.notes[2]?.image?.bytes[0]).toBe(0x89);
    expect(result.value.losses.some((loss) => loss.subject === 'dangling-connection' && loss.value === '99')).toBe(true);
  });

  it('caps a connection list and reports what it leaves out', () => {
    const result = readScapple(bytes(fixture().replace('2,99</ConnectedNoteIDs>', '1-200</ConnectedNoteIDs>')));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.notes[0]?.connected).toHaveLength(64);
    expect(result.value.losses.some((loss) => loss.subject === 'truncated-connections' && loss.value === '64')).toBe(true);
  });

  it('refuses malformed XML, another XML file and an unknown version as named errors', () => {
    expect(readScapple(bytes('<ScappleDocument'))).toMatchObject({ ok: false, error: { kind: 'bad-xml' } });
    expect(readScapple(bytes('<xml/>'))).toMatchObject({ ok: false, error: { kind: 'not-scapple' } });
    expect(readScapple(bytes(fixture('9.9')))).toMatchObject({ ok: false, error: { kind: 'unsupported-version', version: '9.9' } });
  });

  it('does not import an incomplete PNG signature because the picture pipeline would refuse it', () => {
    const incomplete = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const result = readScapple(bytes(fixture().replace(PNG, incomplete)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.notes[2]?.image?.supported).toBe(false);
    expect(result.value.losses.some((loss) => loss.subject === 'unsupported-image')).toBe(true);
  });

  it('does not import an embedded TIFF because the picture registry takes PNG, JPEG or WebP', () => {
    const tiff = Buffer.from('TU0AKgAAAAA=', 'base64').toString('base64');
    const input = fixture().replace(PNG, tiff).replace('Type="PNG"', 'Type="TIF"');
    const result = readScapple(bytes(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.notes[2]?.image?.supported).toBe(false);
    expect(result.value.losses.some((loss) => loss.subject === 'unsupported-image')).toBe(true);
  });
});
