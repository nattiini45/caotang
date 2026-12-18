/**
 * The text helpers the picture tools share: `lead` flattens a passage to one line and cuts it to a preview
 * length, and `altOf` removes what Markdown reads as structure from an alt text. Pure.
 */

/** One line of `value`, cut to at most `chars` characters with an ellipsis when longer. */
export const lead = (value: string, chars: number): string => {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length <= chars ? flat : `${flat.slice(0, chars).trimEnd()}…`;
};

/** Markdown reads the alt slot as one line of plain text, so brackets and line breaks are removed from it. */
export const altOf = (value: string): string => value.replace(/[[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
