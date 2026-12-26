/**
 * Canonical matching fold, shared by the confidentiality hook validation (`@caotang/bus`) and the gateway's party-map
 * matcher (`@caotang/gateway`): NFC, then full Unicode case folding, the codex apostrophe fold and the final-sigma and
 * long-s folds. Full folding expands characters that lower case does not: ß and ẞ become "ss" (so `WEISS` matches
 * `Weiß`), the Latin and Armenian ligatures expand, and Greek iota-subscript forms unfold to their base plus ι. It is
 * locale-independent and deterministic, so the same name folds the same way everywhere.
 */

const APOSTROPHES = /[‘’ʼ]/g;

/** Expansions of Unicode full case folding that differ from simple lower case (only the characters lower case leaves whole). */
const FULL_FOLD: Readonly<Record<string, string>> = {
  'ß': 'ss',
  'ŉ': '\u02BCn',
  'ǰ': 'j\u030C',
  'ΐ': '\u03B9\u0308\u0301',
  'ΰ': '\u03C5\u0308\u0301',
  'և': '\u0565\u0582',
  'ẖ': 'h\u0331',
  'ẗ': 't\u0308',
  'ẘ': 'w\u030A',
  'ẙ': 'y\u030A',
  'ẚ': 'a\u02BE',
  'ὐ': '\u03C5\u0313',
  'ὒ': '\u03C5\u0313\u0300',
  'ὔ': '\u03C5\u0313\u0301',
  'ὖ': '\u03C5\u0313\u0342',
  'ᾶ': '\u03B1\u0342',
  'ῆ': '\u03B7\u0342',
  'ῒ': '\u03B9\u0308\u0300',
  'ΐ': '\u03B9\u0308\u0301',
  'ῖ': '\u03B9\u0342',
  'ῗ': '\u03B9\u0308\u0342',
  'ῢ': '\u03C5\u0308\u0300',
  'ΰ': '\u03C5\u0308\u0301',
  'ῤ': '\u03C1\u0313',
  'ῦ': '\u03C5\u0342',
  'ῧ': '\u03C5\u0308\u0342',
  'ῶ': '\u03C9\u0342',
  'ﬀ': 'ff',
  'ﬁ': 'fi',
  'ﬂ': 'fl',
  'ﬃ': 'ffi',
  'ﬄ': 'ffl',
  'ﬅ': 'st',
  'ﬆ': 'st',
  'ﬓ': '\u0574\u0576',
  'ﬔ': '\u0574\u0565',
  'ﬕ': '\u0574\u056B',
  'ﬖ': '\u057E\u0576',
  'ﬗ': '\u0574\u056D',
};

/** Greek letters with ypogegrammeni (iota subscript), which full folding unfolds to the letter followed by ι. */
function ypogegrammeni(code: number): string | undefined {
  if (code >= 0x1f80 && code <= 0x1f87) return String.fromCodePoint(0x1f00 + (code - 0x1f80)) + '\u03B9';
  if (code >= 0x1f90 && code <= 0x1f97) return String.fromCodePoint(0x1f20 + (code - 0x1f90)) + '\u03B9';
  if (code >= 0x1fa0 && code <= 0x1fa7) return String.fromCodePoint(0x1f60 + (code - 0x1fa0)) + '\u03B9';
  switch (code) {
    case 0x1fb3: return '\u03B1\u03B9';
    case 0x1fb4: return '\u03AC\u03B9';
    case 0x1fb7: return '\u03B1\u0342\u03B9';
    case 0x1fc3: return '\u03B7\u03B9';
    case 0x1fc4: return '\u03AE\u03B9';
    case 0x1fc7: return '\u03B7\u0342\u03B9';
    case 0x1ff3: return '\u03C9\u03B9';
    case 0x1ff4: return '\u03CE\u03B9';
    case 0x1ff7: return '\u03C9\u0342\u03B9';
    default: return undefined;
  }
}

/** Canonical matching fold: NFC, full lower case with the expanding folds above, apostrophe and sigma/long-s folds. */
export function foldForMatch(text: string): string {
  const lowered = text.normalize('NFC').toLowerCase().replace(APOSTROPHES, "'").replace(/ς/g, 'σ').replace(/ſ/g, 's');
  let out = '';
  for (const ch of lowered) {
    const expanded = FULL_FOLD[ch] ?? ypogegrammeni(ch.codePointAt(0) as number);
    out += expanded ?? ch;
  }
  return out;
}
