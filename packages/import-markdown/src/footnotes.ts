/**
 * The Markdown archive reader's footnote rewrite (#280): renames each file's `[^n]` references to a namespaced
 * label so several files merged into one document keep their notes apart, skipping inline and fenced code where a
 * bracketed caret is literal text. Used by index.ts when reading an archive.
 */

/** Rewrite footnote references outside inline and fenced code; literal `[^n]` in code is not a reference. */
export function rewriteFootnoteReferences(md: string, labelOf: ReadonlyMap<string, string>): string {
  const rewriteText = (text: string): string => {
    let out = '';
    let index = 0;
    while (index < text.length) {
      if (text[index] === '\\') {
        out += text.slice(index, Math.min(index + 2, text.length));
        index += 2;
        continue;
      }
      if (text[index] === '`') {
        let end = index;
        while (end < text.length && text[end] === '`') end += 1;
        const tickCount = end - index;
        let closeEnd = -1;
        let scan = end;
        while (scan < text.length) {
          if (text[scan] !== '`') {
            scan += 1;
            continue;
          }
          let runEnd = scan;
          while (runEnd < text.length && text[runEnd] === '`') runEnd += 1;
          if (runEnd - scan === tickCount) {
            closeEnd = runEnd;
            break;
          }
          scan = runEnd;
        }
        if (closeEnd === -1) {
          out += text.slice(index, end);
          index = end;
        } else {
          out += text.slice(index, closeEnd);
          index = closeEnd;
        }
        continue;
      }
      if (text.startsWith('[^', index)) {
        const close = text.indexOf(']', index + 2);
        if (close !== -1) {
          const label = text.slice(index + 2, close);
          const namespaced = labelOf.get(label);
          if (namespaced !== undefined) {
            out += `[^${namespaced}]`;
            index = close + 1;
            continue;
          }
        }
      }
      out += text[index] as string;
      index += 1;
    }
    return out;
  };

  const lines = md.split('\n');
  const rewritten: string[] = [];
  let fenceMarker = '';
  let fenceLength = 0;
  let indentedCode = false;
  let paragraph: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    rewritten.push(rewriteText(paragraph.join('\n')));
    paragraph = [];
  };
  for (const line of lines) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== null) {
      flushParagraph();
      const marker = ((fence[1] as string)[0] as string);
      const length = (fence[1] as string).length;
      if (fenceMarker === '') {
        fenceMarker = marker;
        fenceLength = length;
      } else if (marker === fenceMarker && length >= fenceLength && (fence[2] as string).trim() === '') {
        fenceMarker = '';
        fenceLength = 0;
      }
      rewritten.push(line);
      continue;
    }
    if (fenceMarker !== '') {
      rewritten.push(line);
      continue;
    }
    const indented = line.startsWith('    ') || line.startsWith('\t');
    if (indentedCode) {
      if (indented || line.trim() === '') {
        rewritten.push(line);
        continue;
      }
      indentedCode = false;
    }
    if (line.trim() === '') {
      flushParagraph();
      rewritten.push(line);
      continue;
    }
    if (indented && paragraph.length === 0) {
      indentedCode = true;
      rewritten.push(line);
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  return rewritten.join('\n');
}
