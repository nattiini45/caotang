/**
 * Writing the flattened blocks as an FDX document, to D11's emit set: typed paragraphs, the title page,
 * `SceneProperties` Length and Page from the paginator, scene numbers verbatim from the heading, the page-number
 * header layer, the page layout for Letter or A4, and `<SceneNumberOptions>` when any scene carries a number. Revision
 * marks and locked pages are never emitted, since the model stores none (screenplay.md §5.2). `fdx.ts` re-exports
 * `renderFdx` and `createFdxRenderer` from here.
 */

import { printedText, sceneNumberOf, stripSceneNumber } from '../classify.js';
import type { FlatBlock } from '../flat-block.js';
import { paginate, sceneLengths } from '../paginate.js';
import { parseFountain } from '../parse.js';
import { renderFountain } from '../render-fountain.js';
import { FDX_MIME, type FdxRenderOptions, type FdxRenderResult, type FdxRenderer } from './types.js';
import { FDX_WRITTEN_PARAGRAPHS } from './vocabulary.js';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** One `<Paragraph>` line. `attrs` is a string of attributes, each with its leading space. */
function paragraphXml(type: string, text: string, properties: string, attrs: string): string {
  return `<Paragraph Type="${type}"${attrs}>${properties}<Text>${escapeXml(text)}</Text></Paragraph>`;
}

/** `SceneProperties Length` as Final Draft writes it: eighths as a fraction, with whole pages before it. */
function lengthText(lengthEighths: number): string {
  const whole = Math.floor(lengthEighths / 8);
  const eighths = lengthEighths % 8;
  if (eighths === 0) return `${whole}`;
  const fraction = `${eighths}/8`;
  return whole === 0 ? fraction : `${whole} ${fraction}`;
}

/**
 * Renders the flattened blocks as an FDX document, to D11's emit set.
 * Annotations do not print, so each paragraph carries its printed text (`printedText`).
 */
export function renderFdx(blocks: readonly FlatBlock[], opts: FdxRenderOptions): FdxRenderResult {
  const fountain = renderFountain(blocks, opts);
  const parsed = parseFountain(fountain.text);
  // Pagination supplies the SceneProperties Length and Page, and the header's page numbers: D11 emits
  // only what has been computed.
  const pages = paginate(parsed.elements, { titlePage: false });
  const lengths = new Map(sceneLengths(pages).map((s) => [s.scene, s] as const));
  const notes = [...fountain.notes];

  const titleEntries = parsed.elements.find((el) => el.type === 'title_page');
  const titleXml: string[] = [];
  if (titleEntries !== undefined && titleEntries.type === 'title_page') {
    const paragraphs = Object.entries(titleEntries.entries).map(
      ([key, value]) => `      ${paragraphXml('Title Paragraph', `${key}: ${value}`, '', ' Alignment="Center"')}`,
    );
    titleXml.push('  <TitlePage>', '    <Content>', ...paragraphs, '    </Content>', '  </TitlePage>');
  }

  const body: string[] = [];
  let scene = 0;
  let hasSceneNumbers = false;
  let sequentialDual = false;
  for (const el of parsed.elements) {
    if (el.type === 'scene_heading') {
          const length = lengths.get(scene);
          const printed = printedText(el.text);
          const number = sceneNumberOf(printed);
          const properties = length !== undefined ? `<SceneProperties Length="${lengthText(length.lengthEighths)}" Page="${length.page}"/>` : '';
          const attrs = number !== null ? ` Number="${escapeXml(number)}"` : '';
          if (number !== null) hasSceneNumbers = true;
          body.push(paragraphXml('Scene Heading', stripSceneNumber(printed), properties, attrs));
          scene += 1;
          continue;
    }
    if (el.type === 'character' && el.dual === true) sequentialDual = true;
    // Sections, synopses, notes, boneyards and page breaks are never emitted (screenplay.md §2.2, §5.2).
    const rule = FDX_WRITTEN_PARAGRAPHS[el.type];
    if (rule === undefined) continue;
    const printed = 'text' in el ? printedText(el.text) : '';
    if (printed === '') continue;
    body.push(paragraphXml(rule.type, rule.oneLine === true ? printed.replace(/\n/g, ' ') : printed, '', rule.attrs ?? ''));
  }
  if (sequentialDual) {
    notes.push('Dual dialogue written as sequential paragraphs: the DualDialogue container is not emitted.');
  }

  const xml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>',
    '<FinalDraft DocumentType="Script" Template="No" Version="6">',
    '  <Content>',
    ...body.map((line) => `    ${line}`),
    '  </Content>',
    '  <HeaderAndFooter FooterFirstPage="Yes" FooterVisible="No" HeaderFirstPage="No" HeaderVisible="Yes" StartingPage="1">',
    '    <Header>',
    '      <Paragraph Alignment="Right"><DynamicLabel Type="Page #"/><Text>.</Text></Paragraph>',
    '    </Header>',
    '    <Footer>',
    '      <Paragraph Alignment="Right"/>',
    '    </Footer>',
    '  </HeaderAndFooter>',
    '  <PageLayout BottomMargin="72" BreakDialogueAndActionAtSentences="Yes" DocumentLeading="Normal" FooterMargin="36" HeaderMargin="36" InvisiblesColor="#808080808080" TopMargin="72" UsesSmartQuotes="Yes">',
    opts.pageSize === 'A4' ? '    <PageSize Height="11.69" Width="8.27"/>' : '    <PageSize Height="11.00" Width="8.50"/>',
    '  </PageLayout>',
    ...titleXml,
    ...(hasSceneNumbers ? [
      '  <SceneNumberOptions LeftLocation="0.75" RightLocation="7.38" ShowNumbersOnLeft="Yes" ShowNumbersOnRight="Yes" NumberScheme="1A" AutoHideNumbersOnRight="No">',
      '    <FontSpec AdornmentStyle="0" Font="Courier Final Draft" RevisionID="0" Size="12" Style=""/>',
      '  </SceneNumberOptions>',
    ] : []),
    '</FinalDraft>',
  ].join('\n');
  return { xml: `${xml}\n`, notes };
}

export function createFdxRenderer(): FdxRenderer {
  return {
    async emit(blocks, opts) {
      const { xml } = renderFdx(blocks, opts);
      return new Blob([xml], { type: FDX_MIME });
    },
  };
}
