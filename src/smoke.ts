// No-Discord smoke test: Kokoro speaks test phrases, whisper transcribes them back, the
// phrase matcher analyzes the transcript. Prints timings. Usage: npm run smoke
import './stdout-guard.js';
import { stereo48kToMono16k, silence48kStereo } from './audio/pcm.js';
import { loadPlatformConfig } from './config.js';
import { logger } from './log.js';
import { analyze, cleanTranscript } from './phrases.js';
import { WhisperServer } from './stt/whisper-server.js';
import { KokoroEngine } from './tts/kokoro.js';

const log = logger('smoke');
const platform = loadPlatformConfig();
const whisper = new WhisperServer(platform.whisper);
const tts = new KokoroEngine(platform.tts, process.env.TTS_VOICE ?? 'af_heart');

const SAMPLES = [
  'Hey Claude.',
  'Hey Claude, what time is it in Tokyo? That is all, Claude.',
  'Hi Claude, rename the config loader. That is it, Claude.',
  'Never mind, Claude.',
  'Yes, send it.',
  'Stop.',
];

try {
  await Promise.all([whisper.start(), tts.warmup()]);
  for (const text of SAMPLES) {
    const t0 = performance.now();
    let firstMs = 0;
    const parts: Buffer[] = [];
    for await (const p of tts.synthesize(text)) {
      if (!parts.length) firstMs = performance.now() - t0;
      parts.push(p);
    }
    const ttsMs = performance.now() - t0;
    const pcm = Buffer.concat([silence48kStereo(200), ...parts, silence48kStereo(200)]);
    const stt = await whisper.transcribe(stereo48kToMono16k(pcm));
    const a = analyze(cleanTranscript(stt.text));
    log.info('sample', {
      said: text,
      heard: stt.text,
      tts_first_audio_ms: Math.round(firstMs),
      tts_total_ms: Math.round(ttsMs),
      stt_ms: stt.ms,
      wake: a.wake ? `after="${a.wake.after}"` : false,
      end: a.end ? `before="${a.end.before}"` : false,
      cancel: a.cancel,
      yes: a.yes,
      stop: a.stop,
    });
  }
  // noise robustness: pure silence and low noise must not produce a wake phrase
  for (const [name, buf] of [
    ['silence', new Int16Array(16_000)],
    ['noise', Int16Array.from({ length: 16_000 }, () => Math.round((Math.random() - 0.5) * 600))],
  ] as const) {
    const stt = await whisper.transcribe(buf);
    log.info('sample', { said: `(${name})`, heard: stt.text, cleaned: cleanTranscript(stt.text), wake: !!analyze(stt.text).wake });
  }
} catch (e) {
  log.error('smoke failed', { err: e });
  process.exitCode = 1;
} finally {
  await whisper.stop();
  await tts.dispose();
}
