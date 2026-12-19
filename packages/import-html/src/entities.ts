/**
 * Lenient HTML as XML (#299): the HTML void elements and the named entities the XML reader does not know, and
 * normaliseHtml, which turns both into the XML the shared reader accepts before the walk.
 */

/** The HTML void elements, which a lenient export leaves unclosed; the XML reader needs them self-closed. */
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/** HTML named entities the XML reader does not know, as the code point to read them as. The five XML ones stay. */
const HTML_ENTITIES: Record<string, number> = {
  nbsp: 160, iexcl: 161, cent: 162, pound: 163, curren: 164, yen: 165, brvbar: 166, sect: 167, uml: 168, copy: 169,
  ordf: 170, laquo: 171, not: 172, shy: 173, reg: 174, macr: 175, deg: 176, plusmn: 177, sup2: 178, sup3: 179,
  acute: 180, micro: 181, para: 182, middot: 183, cedil: 184, sup1: 185, ordm: 186, raquo: 187, frac14: 188,
  frac12: 189, frac34: 190, iquest: 191, times: 215, divide: 247, ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217,
  sbquo: 8218, ldquo: 8220, rdquo: 8221, bdquo: 8222, dagger: 8224, Dagger: 8225, bull: 8226, hellip: 8230, permil: 8240,
  prime: 8242, Prime: 8243, lsaquo: 8249, rsaquo: 8250, oline: 8254, frasl: 8260, euro: 8364, trade: 8482, minus: 8722,
};

/** Make lenient HTML readable as XML: decode HTML entities to numeric references and self-close the void elements. */
export function normaliseHtml(html: string): string {
  let out = html.replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (whole, name: string) => {
    const code = Object.hasOwn(HTML_ENTITIES, name) ? HTML_ENTITIES[name] : undefined;
    return code === undefined ? whole : `&#${code};`;
  });
  out = out.replace(/<([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g, (whole, tag: string, attrs: string) => {
    if (!VOID_ELEMENTS.has(tag.toLowerCase())) return whole;
    if (attrs.trimEnd().endsWith('/')) return whole;
    return `<${tag}${attrs}/>`;
  });
  return out;
}
