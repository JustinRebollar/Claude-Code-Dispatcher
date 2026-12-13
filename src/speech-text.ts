// Guard against long monologues: speak only whole leading sentences up to a word cap.
export const MAX_SPOKEN_WORDS = 120;
/** Keep whole leading sentences up to the word cap. */
export function trimForSpeech(text: string, maxWords = MAX_SPOKEN_WORDS): { spoken: string; truncated: boolean } {
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
  if (words(text) <= maxWords) return { spoken: text, truncated: false };
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  let out = '';
  for (const s of sentences) {
    if (words(out + s) > maxWords) break;
    out += s;
  }
  if (!out) out = text.split(/\s+/).slice(0, maxWords).join(' ') + '…';
  return { spoken: out.trim(), truncated: true };
}
