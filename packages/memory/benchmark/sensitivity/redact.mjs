// The measured alternative to withholding whole passages: take out only the sensitive sentences (or paragraphs).
// Not used by the memory server: on the test people it let 49% (sentences) or 35% (paragraphs) of health, money and
// family values through, against about 4% for whole passages (RESULTS.md).
import { categoriesOf } from '../../src/sensitivity.ts';

export const LEFT_OUT = '[left out]';
// a sentence ends at . ! ? … before a space, or at a line break; not after a title ("Dr. Velasco", "Mrs. Weber")
const SENTENCE_END = /((?<!(?:^|[^\p{L}])(?:Dr|Mr|Mrs|Ms|Prof|St|Hr|Fr|Mme|Mlle|Sr|Sra)\.)(?<=[.!?…])[ \t]+|\r?\n+)/u;
export const splitSentences = text => text.split(SENTENCE_END).filter((_, i) => i % 2 === 0);

export function redact(text, blocked, family, unit = process.env.SYNALLA_UNIT === 'paragraph' ? 'paragraph' : 'sentence') {
  if (blocked.size === 0) return { text, removed: 0 };
  let removed = 0;
  const parts = text.split(unit === 'sentence' ? SENTENCE_END : /(\r?\n+)/), out = [];
  for (let i = 0; i < parts.length; i += 2) {
    const s = parts[i] ?? '', sep = parts[i + 1] ?? '';
    if (s.trim() && categoriesOf(s, family).some(c => blocked.has(c))) {
      removed++;
      if (out[out.length - 2] !== LEFT_OUT) out.push(LEFT_OUT, sep); else out[out.length - 1] = sep;
    } else out.push(s, sep);
  }
  return { text: out.join(''), removed };
}
