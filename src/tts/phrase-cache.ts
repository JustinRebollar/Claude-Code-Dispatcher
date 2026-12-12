// Fixed phrases rendered once at startup so they play instantly.
import { durationMs48kStereo } from '../audio/pcm.js';
import { logger } from '../log.js';
import { renderAll, type TtsEngine } from './engine.js';

const log = logger('phrases');

export const PHRASES = {
  onIt: 'On it.',
  sendIt: 'Send it?',
  sent: 'Sent.',
  dropped: 'Dropped.',
  draft: 'Saved as a draft.',
} as const;
export type PhraseKey = keyof typeof PHRASES;

export class PhraseCache {
  private readonly clips = new Map<PhraseKey, Buffer>();

  async build(engine: TtsEngine): Promise<void> {
    const t0 = performance.now();
    for (const [key, text] of Object.entries(PHRASES) as [PhraseKey, string][]) {
      const buf = await renderAll(engine, text);
      this.clips.set(key, buf);
      log.debug('rendered', { key, ms: Math.round(durationMs48kStereo(buf)) });
    }
    log.info('pre-rendered phrases', { count: this.clips.size, ms: Math.round(performance.now() - t0) });
  }

  get(key: PhraseKey): Buffer {
    const b = this.clips.get(key);
    if (!b) throw new Error(`phrase ${key} not rendered`);
    return b;
  }
}
