// Kokoro-82M via kokoro-js, in-process, model loaded once.
import { KokoroTTS, TextSplitterStream } from 'kokoro-js';
import { monoFloatToStereo48k } from '../audio/pcm.js';
import type { PlatformConfig } from '../config.js';
import { logger } from '../log.js';
import type { TtsEngine } from './engine.js';

const log = logger('kokoro');
type Voice = NonNullable<Parameters<KokoroTTS['generate']>[1]>['voice'];

export class KokoroEngine implements TtsEngine {
  readonly name = 'kokoro';
  private tts?: KokoroTTS;

  constructor(
    private readonly cfg: PlatformConfig['tts'],
    private readonly voice: string,
  ) {}

  async warmup(): Promise<void> {
    const t0 = performance.now();
    log.info('loading model', { model: this.cfg.model, dtype: this.cfg.dtype, device: this.cfg.device });
    this.tts = await KokoroTTS.from_pretrained(this.cfg.model, {
      dtype: this.cfg.dtype,
      device: this.cfg.device as 'cpu',
    });
    if (!(this.voice in this.tts.voices)) {
      throw new Error(`TTS_VOICE "${this.voice}" is not a Kokoro voice. Try one of: ${Object.keys(this.tts.voices).join(', ')}`);
    }
    await this.tts.generate('Ready.', { voice: this.voice as Voice });
    log.info('ready', { ms: Math.round(performance.now() - t0), voice: this.voice });
  }

  async dispose(): Promise<void> {
    // onnxruntime-node aborts the process ("mutex lock failed") if its session is alive at exit.
    await this.tts?.model.dispose();
    this.tts = undefined;
  }

  async *synthesize(text: string): AsyncIterable<Buffer> {
    if (!this.tts) throw new Error('kokoro not loaded');
    // kokoro-js 1.2.1 bug: stream(string) never closes its internal splitter, so the last
    // sentence never comes out. Build the splitter ourselves and close it.
    const splitter = new TextSplitterStream();
    splitter.push(text);
    splitter.close();
    for await (const { text: sentence, audio } of this.tts.stream(splitter, { voice: this.voice as Voice })) {
      log.debug('sentence', { chars: sentence.length, samples: audio.audio.length, rate: audio.sampling_rate });
      yield monoFloatToStereo48k(audio.audio, audio.sampling_rate);
    }
  }
}
