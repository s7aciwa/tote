/**
 * Characters dropped from merchant text:
 * - control characters (Cc) except "\n" and "\t";
 * - every format character (Cf): zero-width characters, bidi controls, the soft hyphen, the
 *   byte order mark and the Unicode tag characters U+E0001 and U+E0020 to U+E007F, which
 *   can spell a hidden ASCII instruction ("ASCII smuggling");
 * - the rest of the tag block, U+E0000 to U+E007F, assigned or not;
 * - variation selectors U+FE00 to U+FE0F and U+E0100 to U+E01EF;
 * - private-use characters (Co), which have no standard glyph;
 * - the Hangul fillers U+115F, U+1160, U+3164 and U+FFA0, which render blank and can hide
 *   text (ordinary jamo and syllables are kept);
 * - lone surrogates;
 * - every default-ignorable code point (Unicode property Default_Ignorable_Code_Point), for
 *   example U+034F COMBINING GRAPHEME JOINER, which renders as nothing and could split a
 *   secret or an option name (T-06 critic re-check, item 3);
 * - U+2800 BRAILLE PATTERN BLANK, which renders blank.
 */
const DROPPED_CLASSES = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}]/u;
/** Renders as a blank cell but is not default-ignorable. */
const BRAILLE_BLANK = 0x2800;
/** Hangul fillers that render as blank space: choseong, jungseong, compatibility, halfwidth. */
const HANGUL_FILLERS = new Set([0x115f, 0x1160, 0x3164, 0xffa0]);
/** Line and paragraph separators, normalized to a newline. */
const LINE_SEPARATORS = /[\u2028\u2029]/gu;

function isDropped(char: string): boolean {
  if (char === "\n" || char === "\t") return false;
  const codePoint = char.codePointAt(0) ?? 0;
  const isTag = codePoint >= 0xe0000 && codePoint <= 0xe007f;
  const isVariationSelector =
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) || (codePoint >= 0xe0100 && codePoint <= 0xe01ef);
  return (
    isTag ||
    isVariationSelector ||
    codePoint === BRAILLE_BLANK ||
    HANGUL_FILLERS.has(codePoint) ||
    DROPPED_CLASSES.test(char)
  );
}

/**
 * The character-dropping step of sanitizeUntrusted on its own: drops the characters listed
 * above and turns U+2028 and U+2029 into "\n". Nothing else changes.
 */
export function dropHiddenCharacters(raw: string): string {
  let out = "";
  for (const char of raw.replace(LINE_SEPARATORS, "\n")) {
    if (!isDropped(char)) out += char;
  }
  return out;
}
