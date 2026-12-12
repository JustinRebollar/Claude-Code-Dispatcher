// Spoken-command detection on whisper transcripts. Matches on normalized word tokens
// (lowercase, apostrophes and punctuation dropped) but slices the ORIGINAL text, so the
// prompt keeps its punctuation and casing.

interface Tok {
  norm: string;
  start: number; // char offset in original text
  end: number;
}

export function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}'’]+/gu)) {
    const norm = m[0].toLowerCase().replace(/['’]/g, '');
    if (norm) out.push({ norm, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

// Ways whisper hears "Claude".
const CLAUDE = new Set(['claude', 'claud', 'clawed', 'clawd', 'cloud', 'clod', 'clyde', 'claudes', 'clouds', 'klaud', 'klod', 'clode', 'claudy']);
export function isClaude(word: string): boolean {
  return CLAUDE.has(word) || (word.length >= 5 && levenshtein(word, 'claude') <= 1);
}

/** A step consumes 1+ tokens at position i, or returns 0 for no match. */
type Step = (t: Tok[], i: number) => number;
const words =
  (...alts: string[]): Step =>
  (t, i) => {
    for (const alt of alts) {
      const parts = alt.split(' ');
      if (parts.every((p, k) => t[i + k]?.norm === p)) return parts.length;
    }
    return 0;
  };
const claude: Step = (t, i) => (t[i] && isClaude(t[i].norm) ? 1 : 0);

const WAKE: Step[] = [words('hey', 'hi', 'hay', 'hei', 'heya', 'hiya', 'hej'), claude];
const END: Step[] = [words('thats', 'that is', 'that s', 'dats'), words('all', 'it'), claude];
const CANCEL: Step[] = [words('cancel', 'cancelled', 'canceled', 'never mind', 'nevermind', 'nvm'), claude];

interface Span {
  start: number; // token index
  end: number; // exclusive
}

function find(t: Tok[], pattern: Step[]): Span | undefined {
  for (let i = 0; i < t.length; i++) {
    let j = i;
    let ok = true;
    for (const step of pattern) {
      const n = step(t, j);
      if (!n) {
        ok = false;
        break;
      }
      j += n;
    }
    if (ok) return { start: i, end: j };
  }
  return undefined;
}

/** Trim whitespace and the punctuation left behind when a command phrase is cut out. */
export function clean(s: string): string {
  return s
    .replace(/^[\s,.;:!?\-–—]+/, '')
    .replace(/[\s,;:\-–—]+$/, '')
    .trim();
}

export interface Split {
  before: string;
  after: string;
}

export interface Analysis {
  words: number;
  wake?: Split;
  end?: Split;
  cancel: boolean;
  stop: boolean;
  yes: boolean;
  no: boolean;
}

const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'yea', 'ya', 'sure', 'send', 'affirmative', 'correct', 'go', 'okay', 'ok']);
const NO = new Set(['no', 'nope', 'nah', 'drop', 'dont', 'scrap', 'discard', 'negative', 'delete']);

export function analyze(text: string): Analysis {
  const t = tokenize(text);
  const split = (s?: Span): Split | undefined =>
    s && {
      before: clean(text.slice(0, t[s.start]!.start)),
      after: clean(text.slice(t[s.end - 1]!.end)),
    };
  const short = t.length > 0 && t.length <= 5;
  const yes = short && t.some((x) => YES.has(x.norm));
  const no = short && t.some((x) => NO.has(x.norm));
  return {
    words: t.length,
    wake: split(find(t, WAKE)),
    end: split(find(t, END)),
    cancel: !!find(t, CANCEL),
    stop: t.length > 0 && t.length <= 4 && t.some((x) => x.norm === 'stop'),
    // contradicting answers ("no, send it") count as neither, so we keep waiting
    yes: yes && !no,
    no: no && !yes,
  };
}

// Whisper output on near-silence or noise. Compared after normalization.
const HALLUCINATIONS = new Set([
  '',
  'you',
  'thank you',
  'thanks',
  'thank you very much',
  'thanks for watching',
  'thank you for watching',
  'bye',
  'hmm',
  'uh',
  'um',
  'the',
]);

/** Strip [BLANK_AUDIO], (music) etc. Returns '' if nothing real is left. */
export function cleanTranscript(text: string): string {
  const stripped = text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const norm = tokenize(stripped)
    .map((x) => x.norm)
    .join(' ');
  return HALLUCINATIONS.has(norm) ? '' : stripped;
}
