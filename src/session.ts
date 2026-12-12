// Glue: audio chunks -> whisper -> Flow; Flow effects -> player / TTS / dispatcher / log channel.
import { eager } from './audio/eager.js';
import type { Player } from './audio/player.js';
import type { Sound } from './audio/tones.js';
import { TIMING } from './config.js';
import type { Dispatcher } from './dispatch.js';
import type { AudioChunk, VoiceLink } from './discord/voice.js';
import { Flow, type Effect, type PromptMetrics, type SpokenReply } from './flow.js';
import { logger } from './log.js';
import { cleanTranscript } from './phrases.js';
import type { WhisperServer } from './stt/whisper-server.js';
import type { TtsEngine } from './tts/engine.js';
import type { PhraseCache } from './tts/phrase-cache.js';

const log = logger('session');

interface PromptRecord {
  prompt: string;
  metrics: PromptMetrics;
  submittedAt: number;
  ackStart?: Promise<number>;
  repliedAt?: number;
  measured: boolean;
}

export interface SessionDeps {
  voice: VoiceLink;
  player: Player;
  whisper: WhisperServer;
  tts: TtsEngine;
  phrases: PhraseCache;
  sounds: Record<Sound, Buffer>;
  postLog: (text: string) => Promise<void>;
}

const quote = (s: string) =>
  s
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

export class Session {
  readonly flow: Flow;
  private dispatcher?: Dispatcher;
  private readonly records = new Map<string, PromptRecord>();
  private sttChain: Promise<void> = Promise.resolve();
  private chatCounter = 0;
  private pendingAck?: Promise<number>;

  constructor(private readonly d: SessionDeps) {
    this.flow = new Flow(
      {
        wakeTimeoutMs: TIMING.wakeTimeoutMs,
        quietTimeoutMs: TIMING.quietTimeoutMs,
        confirmTimeoutMs: TIMING.confirmTimeoutMs,
        maxSpeechMs: TIMING.maxSpeechMs,
        tickMs: TIMING.tickMs,
        newChatId: () => `v${Date.now().toString(36)}${(++this.chatCounter).toString(36)}`,
      },
      {
        now: () => Date.now(),
        set: (ms, fn) => setTimeout(fn, ms),
        clear: (h) => clearTimeout(h as NodeJS.Timeout),
      },
      (e) => this.onEffect(e),
    );

    d.voice.on('speechStart', () => this.flow.handle({ type: 'speechStart' }));
    d.voice.on('speechEnd', () => this.flow.handle({ type: 'speechEnd' }));
    d.voice.on('chunk', (c) => {
      this.sttChain = this.sttChain.then(() => this.onChunk(c)).catch((e) => log.error('chunk failed', { err: e }));
    });
  }

  setDispatcher(dispatcher: Dispatcher): void {
    this.dispatcher = dispatcher;
  }

  /** A reply to speak (from the echo dispatcher or Claude's speak tool). Resolves when playback starts. */
  reply(chatId: string, text: string, progress: boolean, logText?: string): Promise<string> {
    const rec = this.records.get(chatId);
    if (rec && !progress) rec.repliedAt ??= Date.now();
    if (!rec) log.warn('reply for unknown chat_id; speaking anyway', { chatId });
    return new Promise<string>((resolve) => {
      const r = this.flow.handle({ type: 'reply', chatId, text, progress, logText, notify: resolve });
      if (r === 'queued') {
        log.info('reply queued until the user finishes talking', { chatId, state: this.flow.state });
        resolve('queued: the user is talking; it will be spoken when they finish');
      }
    });
  }

  // ---- input -------------------------------------------------------------------

  private async onChunk(c: AudioChunk): Promise<void> {
    if (c.durationMs < TIMING.minChunkMs) {
      log.debug('chunk too short, skipped', { durationMs: c.durationMs });
      return;
    }
    const { text, ms } = await this.d.whisper.transcribe(c.pcm16k);
    const cleaned = cleanTranscript(text);
    log.info('heard', { state: this.flow.state, speechMs: c.durationMs, sttMs: ms, text, kept: cleaned !== '' });
    if (!cleaned) return;
    this.flow.handle({ type: 'chunk', text: cleaned, durationMs: c.durationMs, sttMs: ms, endedAt: c.endedAt });
  }

  // ---- effects -----------------------------------------------------------------

  private onEffect(e: Effect): void {
    switch (e.type) {
      case 'state':
        log.info(`state ${e.from} -> ${e.to}`, { reason: e.reason });
        return;
      case 'ignored':
        log.debug('ignored in state', { state: e.state, text: e.text });
        return;
      case 'sound':
        if (e.sound === 'tick') this.d.player.playIfIdle(this.d.sounds.tick, 'tick');
        else void this.d.player.playClip(this.d.sounds[e.sound], e.sound);
        return;
      case 'phrase': {
        const clip = this.d.phrases.get(e.key);
        if (e.key === 'onIt') {
          this.pendingAck = new Promise<number>((r) => void this.d.player.playClip(clip, e.key, { onStart: () => r(Date.now()) }));
        } else {
          void this.d.player.playClip(clip, e.key);
        }
        return;
      }
      case 'stopPlayback':
        this.d.player.stop(e.reason);
        return;
      case 'submit':
        return void this.submit(e.chatId, e.prompt, e.metrics);
      case 'draft':
        log.info('saving unsent draft', { reason: e.reason, chars: e.prompt.length });
        void this.d.postLog(`📝 **Unsent draft** (not run: ${e.reason})\n${quote(e.prompt)}`);
        return;
      case 'speak':
        return void this.speak(e.reply);
    }
  }

  private async submit(chatId: string, prompt: string, metrics: PromptMetrics): Promise<void> {
    const rec: PromptRecord = { prompt, metrics, submittedAt: Date.now(), ackStart: this.pendingAck, measured: false };
    this.pendingAck = undefined;
    this.records.set(chatId, rec);
    log.info('prompt captured', { chatId, chars: prompt.length, speechMs: metrics.speechMs, chunks: metrics.chunks, prompt });
    if (!this.dispatcher) {
      log.error('no dispatcher set; prompt dropped', { chatId });
      return;
    }
    try {
      await this.dispatcher.submit({ chatId, prompt });
      log.info('dispatched', { chatId, to: this.dispatcher.name });
    } catch (e) {
      log.error('dispatch failed', { chatId, err: e });
      void this.d.postLog(`⚠️ Could not deliver voice prompt (${(e as Error).message})\n${quote(prompt)}`);
    }
  }

  private async speak(r: SpokenReply): Promise<void> {
    const rec = this.records.get(r.chatId);
    const said = r.logText ?? r.text;
    void this.d.postLog(
      r.progress
        ? `⏳ ${said}`
        : rec
          ? `🎙️ **You:**\n${quote(rec.prompt)}\n🔊 **Claude:**\n${quote(said)}`
          : `🔊 **Claude:**\n${quote(said)}`,
    );

    if (!this.d.voice.ready) {
      log.warn('not in a voice channel; reply posted to log channel only', { chatId: r.chatId });
      r.notify?.('not in a voice channel: posted to the log channel instead');
      this.flow.handle({ type: 'playbackDone', seq: r.seq });
      return;
    }

    const t0 = Date.now();
    let firstAudioMs: number | undefined;
    const audio = eager(this.d.tts.synthesize(r.text), () => (firstAudioMs = Date.now() - t0));
    let started = false;
    await this.d.player.playStream(audio, `reply ${r.chatId}#${r.seq}`, {
      onStart: () => {
        started = true;
        r.notify?.('spoken');
        if (rec && !r.progress && !rec.measured) void this.logMetrics(r.chatId, rec, Date.now(), firstAudioMs);
      },
    });
    if (!started) r.notify?.('not spoken: playback was stopped');
    this.flow.handle({ type: 'playbackDone', seq: r.seq });
  }

  private async logMetrics(chatId: string, rec: PromptRecord, replyStart: number, ttsFirstAudioMs?: number): Promise<void> {
    rec.measured = true;
    const end = rec.metrics.endPhraseAt;
    const ack = rec.ackStart ? await Promise.race([rec.ackStart, new Promise<undefined>((r) => setTimeout(r, 0))]) : undefined;
    log.info('METRIC', {
      chatId,
      speech_ms: rec.metrics.speechMs,
      chunks: rec.metrics.chunks,
      stt_total_ms: rec.metrics.sttTotalMs,
      stt_last_ms: rec.metrics.sttLastMs,
      end_to_ack_ms: ack !== undefined ? ack - end : null,
      think_ms: rec.repliedAt ? rec.repliedAt - rec.submittedAt : null,
      tts_first_audio_ms: ttsFirstAudioMs ?? null,
      end_to_reply_ms: replyStart - end,
    });
  }
}
