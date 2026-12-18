/**
 * The tag sets the HTML walker routes on (#299): block containers, tags dropped and never shown, the form controls counted
 * apart from other drops, and the heading tags with the level each becomes.
 */

export const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'blockquote', 'ul', 'ol', 'li', 'pre', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'figure', 'figcaption']);
export const DROP_TAGS = new Set(['script', 'style', 'iframe', 'noscript', 'template', 'head', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'link', 'meta', 'audio', 'video']);
/** The dropped tags that are form content, counted for the report so a page's fields never leave silently. */
export const FORM_TAGS = new Set(['form', 'input', 'button', 'select', 'textarea']);

/** The heading tags and the level each becomes. */
export const HEADING_TAGS: Readonly<Record<string, number>> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
