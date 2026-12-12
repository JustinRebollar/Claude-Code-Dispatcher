// Short UI sounds, synthesized at startup (no asset files). All 48 kHz stereo s16le.
import { DISCORD_RATE, monoFloatToStereo48k } from './pcm.js';

export type Sound = 'chime' | 'falling' | 'tick';

interface Note {
  freq: number;
  ms: number;
  gain: number;
}

function render(notes: Note[], gapMs = 0): Buffer {
  const parts: Float32Array[] = [];
  for (const n of notes) {
    const len = Math.round((n.ms / 1000) * DISCORD_RATE);
    const f = new Float32Array(len + Math.round((gapMs / 1000) * DISCORD_RATE));
    const attack = Math.min(len, Math.round(0.005 * DISCORD_RATE));
    for (let i = 0; i < len; i++) {
      const t = i / DISCORD_RATE;
      const env = i < attack ? i / attack : Math.exp((-4 * (i - attack)) / len); // quick attack, soft decay
      // fundamental + a quiet octave for a bell-ish tone
      f[i] = n.gain * env * (0.8 * Math.sin(2 * Math.PI * n.freq * t) + 0.2 * Math.sin(4 * Math.PI * n.freq * t));
    }
    parts.push(f);
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const all = new Float32Array(total);
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  return monoFloatToStereo48k(all, DISCORD_RATE);
}

export function buildSounds(): Record<Sound, Buffer> {
  return {
    // rising: listening
    chime: render(
      [
        { freq: 660, ms: 110, gain: 0.35 },
        { freq: 990, ms: 180, gain: 0.35 },
      ],
      10,
    ),
    // falling: cancelled / timed out / dropped
    falling: render(
      [
        { freq: 700, ms: 120, gain: 0.3 },
        { freq: 440, ms: 220, gain: 0.3 },
      ],
      10,
    ),
    // soft tick: still working
    tick: render([{ freq: 1500, ms: 35, gain: 0.12 }]),
  };
}
