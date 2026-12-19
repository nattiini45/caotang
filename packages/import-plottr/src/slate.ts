/**
 * The Plottr Slate rich-text reader (#290): a Slate value as plain Markdown — paragraphs, headings, lists and inline
 * marks, with unknown nodes reduced to their text. It keeps its own inline escaper because this package has no runtime
 * dependency (it runs in the import Worker and Node), and `@caotang/import-core`'s escaper has different rules.
 */

import { isRecord, list, text } from './json.js';

function escapeInline(value: string): string {
  return value.replaceAll(/[\\*_`[\]]/g, '\\$&');
}

function inline(node: unknown): string {
  if (!isRecord(node)) return '';
  const children = list(node['children']).map(inline).join('');
  const own = typeof node['text'] === 'string' ? escapeInline(node['text']) : children;
  let out = own;
  if (node['code'] === true) out = `\`${out}\``;
  if (node['bold'] === true) out = `**${out}**`;
  if (node['italic'] === true) out = `*${out}*`;
  if (node['strikethrough'] === true) out = `~~${out}~~`;
  const url = isRecord(node['link']) ? text(node['link']['url']) : text(node['url']);
  if (url !== undefined && /^(https?:|mailto:)/i.test(url)) out = `[${out}](${url})`;
  return out;
}

/** Plottr's Slate value as plain Markdown: paragraphs, headings, lists and inline marks. Unknown nodes become their text. */
export function slateMarkdown(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return '';
  const blocks: string[] = [];
  for (const node of value) {
    if (!isRecord(node)) continue;
    const body = list(node['children']).map(inline).join('').trim();
    if (body === '') continue;
    const type = typeof node['type'] === 'string' ? node['type'] : 'paragraph';
    if (type.startsWith('heading')) {
      const level = /^heading-([1-6])$/.exec(type)?.[1] ?? '2';
      blocks.push(`${'#'.repeat(Number(level))} ${body}`);
    } else if (type === 'bulleted-list' || type === 'numbered-list') {
      for (const item of list(node['children'])) {
        const line = isRecord(item) ? list(item['children']).map(inline).join('').trim() : '';
        if (line !== '') blocks.push(`- ${line}`);
      }
    } else blocks.push(body);
  }
  return blocks.join('\n\n').trim();
}
