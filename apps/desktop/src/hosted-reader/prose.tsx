import { createElement, type ReactNode } from 'react';
import type { parse } from '@caotang/editor';

type Node = Awaited<ReturnType<typeof parse>>;

/** The marks and nodes that read as one plain element around their content. */
const MARK_TAGS = new Map([['em', 'em'], ['strong', 'strong'], ['strike', 's'], ['code', 'code']]);
const WRAPPER_TAGS = new Map([['paragraph', 'p'], ['blockquote', 'blockquote'], ['bullet_list', 'ul'], ['list_item', 'li']]);

export function Prose({ node }: { node: Node }): ReactNode {
  if (node.isText) {
    return node.marks.reduce<ReactNode>((text, mark) => {
      const tag = MARK_TAGS.get(mark.type.name);
      return tag === undefined ? text : createElement(tag, null, text);
    }, node.text);
  }
  const children: ReactNode[] = [];
  node.forEach((child, offset) => children.push(<Prose key={offset} node={child} />));
  const wrapper = WRAPPER_TAGS.get(node.type.name);
  if (wrapper !== undefined) return createElement(wrapper, null, children);
  switch (node.type.name) {
    case 'heading': {
      const level: unknown = node.attrs['level'];
      const Heading = level === 1 ? 'h3' : level === 2 ? 'h4' : level === 3 ? 'h5' : 'h6';
      return <Heading>{children}</Heading>;
    }
    case 'ordered_list': return <ol start={Number(node.attrs['start'])}>{children}</ol>;
    case 'horizontal_rule': return <hr />;
    case 'code_block': return <pre><code>{children}</code></pre>;
    case 'hard_break': return <br />;
    case 'image': return typeof node.attrs['alt'] === 'string' ? <i>{node.attrs['alt']}</i> : null;
    case 'footnote_reference': return <sup>[{String(node.attrs['label'])}]</sup>;
    case 'footnote_definition': return <div><sup>[{String(node.attrs['label'])}]</sup>{children}</div>;
    default: return children;
  }
}
