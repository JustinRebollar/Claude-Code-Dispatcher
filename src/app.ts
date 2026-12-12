// Builds and starts everything shared by the standalone script and the channel server.
import { generateDependencyReport } from '@discordjs/voice';
import { Player } from './audio/player.js';
import { buildSounds } from './audio/tones.js';
import { TIMING, loadEnvConfig, loadPlatformConfig } from './config.js';
import { Bot } from './discord/bot.js';
import { VoiceLink } from './discord/voice.js';
import type { Dispatcher } from './dispatch.js';
import { logBlock, logger } from './log.js';
import { Session } from './session.js';
import { WhisperServer } from './stt/whisper-server.js';
import { KokoroEngine } from './tts/kokoro.js';
import { PhraseCache } from './tts/phrase-cache.js';

const log = logger('app');

export interface App {
  session: Session;
  shutdown(reason: string): Promise<void>;
}

export async function startApp(makeDispatcher: (session: Session) => Dispatcher): Promise<App> {
  log.info('starting', { node: process.version, platform: `${process.platform}-${process.arch}`, pid: process.pid });
  logBlock('deps', 'info', generateDependencyReport());

  const env = loadEnvConfig();
  const platform = loadPlatformConfig();

  const whisper = new WhisperServer(platform.whisper);
  const tts = new KokoroEngine(platform.tts, env.TTS_VOICE);
  const phrases = new PhraseCache();

  let stopping: Promise<void> | undefined;
  let bot: Bot | undefined;
  let voice: VoiceLink | undefined;
  const player = new Player();

  const shutdown = (reason: string): Promise<void> =>
    (stopping ??= (async () => {
      log.info('shutting down', { reason });
      const hard = setTimeout(() => {
        log.error('shutdown took over 5 s, forcing exit');
        whisper.killNow();
        process.exit(1);
      }, 5000);
      hard.unref();
      player.stop('shutdown');
      voice?.leave('shutdown');
      await bot?.stop().catch((e) => log.warn('client destroy failed', { err: e }));
      await whisper.stop().catch((e) => log.warn('whisper stop failed', { err: e }));
      await tts.dispose().catch((e) => log.warn('tts dispose failed', { err: e }));
      log.info('bye');
    })());
  process.once('exit', () => whisper.killNow());

  try {
    // Load models before touching Discord, so the bot never joins a call it cannot serve.
    await Promise.all([whisper.start(), tts.warmup()]);
    await phrases.build(tts);

    voice = new VoiceLink(env.ALLOWED_USER_ID, player, TIMING.silenceMs);
    const b = new Bot(env, voice);
    bot = b;
    const session = new Session({
      voice,
      player,
      whisper,
      tts,
      phrases,
      sounds: buildSounds(),
      postLog: (t) => b.postLog(t),
    });
    session.setDispatcher(makeDispatcher(session));
    await b.start();
    log.info('up: say "hey claude" in a voice channel');
    return { session, shutdown };
  } catch (e) {
    await shutdown('startup failed');
    throw e;
  }
}
