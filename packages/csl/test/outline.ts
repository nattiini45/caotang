import type { Branch, Section, Style, StyleNode } from '../src/index.js';
import type { CslDate, ItemsReadResult } from '../src/index.js';
import type { Refusal } from '../src/index.js';
import type { DocumentRender } from '../src/index.js';
import { toRuns } from '../src/index.js';

/** A one-line, stable outline of a node tree: what a fixture's RESULT compares against. */
export function outlineNodes(nodes: readonly StyleNode[]): string {
  return nodes.map(outlineNode).join(' ');
}

function attrs(a: Readonly<Record<string, string>>): string {
  const keys = Object.keys(a).sort();
  return keys.length === 0 ? '' : `{${keys.map((k) => `${k}=${a[k]}`).join(',')}}`;
}

function outlineNode(node: StyleNode): string {
  switch (node.kind) {
    case 'text': {
      const s = node.source;
      const src = 'variable' in s ? `variable:${s.variable}${s.form === 'short' ? '/short' : ''}` : 'macro' in s ? `macro:${s.macro}` : 'term' in s ? `term:${s.term}${s.form === 'long' ? '' : `/${s.form}`}${s.plural ? '/plural' : ''}` : `value:"${s.value}"`;
      return `text(${src})${attrs(node.attrs)}`;
    }
    case 'number': return `number(${node.variable}${node.form === 'numeric' ? '' : `/${node.form}`})${attrs(node.attrs)}`;
    case 'label': return `label(${node.variable ?? ''}/${node.form})${attrs(node.attrs)}`;
    case 'date': return `date(${node.variable}${node.form !== undefined ? ` ${node.form}` : ''}${node.parts.length > 0 ? `: ${node.parts.map((p) => p.name + attrs(p.attrs)).join(',')}` : ''})${attrs(node.attrs)}`;
    case 'names': {
      const extra = [node.name !== undefined ? `name${attrs(node.name)}` : '', node.etAl !== undefined ? `et-al${attrs(node.etAl)}` : '', node.label !== undefined ? outlineNode(node.label) : '', node.substitute !== undefined ? `substitute[${outlineNodes(node.substitute)}]` : ''].filter(Boolean);
      return `names(${[node.variables.join(' '), ...extra].join(' ')})${attrs(node.attrs)}`;
    }
    case 'group': return `group${attrs(node.attrs)}[${outlineNodes(node.children)}]`;
    case 'choose': return `choose[${node.branches.map(outlineBranch).join(' ')}]`;
  }
}

function outlineBranch(b: Branch): string {
  if (b.match === 'else') return `else[${outlineNodes(b.children)}]`;
  const conds = b.conditions.map((c) => `${c.name}=${c.values.join(' ')}`).join(',');
  return `if(${b.match === 'all' ? '' : `${b.match}:`}${conds})[${outlineNodes(b.children)}]`;
}

function outlineSection(name: string, s: Section): string[] {
  const out = [`${name}${attrs(s.options)}: ${outlineNodes(s.layout.children)}${attrs(s.layout.attrs) ? ` layout${attrs(s.layout.attrs)}` : ''}`];
  if (s.sort.length > 0) out.push(`${name} sort: ${s.sort.map((k) => `${k.variable !== undefined ? k.variable : `macro:${k.macro}`}${k.descending ? ' desc' : ''}`).join(', ')}`);
  return out;
}

export function outlineStyle(style: Style): string {
  const lines = [`class ${style.class}${style.defaultLocale !== undefined ? ` locale ${style.defaultLocale}` : ''}${attrs(style.options)}`];
  if (style.info.title !== undefined) lines.push(`info ${style.info.title} | ${style.info.id ?? ''} | ${style.info.rights ?? ''} | ${style.info.links.map((l) => `${l.rel}:${l.href}`).join(' ')} | ${style.info.credits.map((c) => `${c.role}:${c.name}`).join(', ')}`);
  for (const [name, nodes] of style.macros) lines.push(`macro ${name}: ${outlineNodes(nodes)}`);
  for (const l of style.locales) lines.push(`locale ${l.lang ?? '*'}: ${Object.keys(l.terms).sort().map((k) => `${k}=${l.terms[k]?.single}`).join(', ')}`);
  lines.push(...outlineSection('citation', style.citation));
  if (style.bibliography !== undefined) lines.push(...outlineSection('bibliography', style.bibliography));
  return lines.join('\n');
}

export function outlineRefusals(refusals: readonly Refusal[]): string {
  return refusals.map((r) => `refused ${r.code} ${r.name} at ${r.at}`).join('\n');
}

function outlineDate(d: CslDate): string {
  const parts = d['date-parts']?.map((p) => p.join('-')).join('/') ?? '';
  return [parts, d.literal !== undefined ? `"${d.literal}"` : '', d.circa === true ? 'circa' : ''].filter(Boolean).join(' ');
}

export function outlineItems(result: ItemsReadResult): string {
  const lines = result.items.map((item) => {
    const parts = [`${item.id} ${item.type}`];
    for (const [k, v] of Object.entries(item.names)) parts.push(`${k}(${v.map((n) => n.literal ?? [n.given, n['non-dropping-particle'], n.family].filter(Boolean).join(' ')).join('; ')})`);
    for (const [k, v] of Object.entries(item.dates)) parts.push(`${k}(${outlineDate(v)})`);
    for (const [k, v] of Object.entries(item.numbers)) parts.push(`${k}=${v}`);
    for (const k of Object.keys(item.fields)) parts.push(k);
    return parts.join(' ');
  });
  if (result.refusals.length > 0) lines.push(outlineRefusals(result.refusals));
  return lines.join('\n');
}

/** Runs as one line, with the marks a `Run` carries written as `[em]…[/em]` and `[strong]…[/strong]`. */
export function outlineRuns(runs: readonly { readonly text: string; readonly em?: boolean; readonly strong?: boolean }[]): string {
  return runs.map((run) => {
    let text = run.text;
    if (run.strong === true) text = `[strong]${text}[/strong]`;
    if (run.em === true) text = `[em]${text}[/em]`;
    return text;
  }).join('');
}

/** A document render: each cluster's citations, then the bibliography, as the fixture RESULT reads them. */
export function outlineDocument(doc: DocumentRender): string {
  const lines: string[] = [];
  // A cluster's second and later citations render nothing of their own (their pieces are in the first), so the lines count
  // clusters rather than requests, which is what a reader of the fixture wants to see.
  let cluster = 0;
  for (const citation of doc.citations) {
    if (citation.pieces.length === 0) continue;
    cluster += 1;
    lines.push(`cite ${cluster}${citation.position === 'first' ? '' : ` ${citation.position}`}: ${outlineRuns(toRuns(citation.pieces))}`);
  }
  if (doc.bibliography.length > 0) {
    lines.push('bibliography:');
    for (const entry of doc.bibliography) lines.push(`  ${outlineRuns(toRuns(entry.pieces))}`);
  }
  lines.push(`locale ${doc.locale}${doc.fellBack ? ' (fell back)' : ''}`);
  if (doc.unsupported.length > 0) lines.push(`unsupported: ${doc.unsupported.join(', ')}`);
  return lines.join('\n');
}
