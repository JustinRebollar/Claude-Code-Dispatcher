// The conversation state machine. Pure: no Discord, audio or network. Events go in through
// handle(), effects come out through emit(), time comes from an injected Scheduler.
import { analyze } from './phrases.js';
import type { PhraseKey } from './tts/phrase-cache.js';
import type { Sound } from './audio/tones.js';

export type State = 'idle' | 'listening' | 'capturing' | 'confirming' | 'working' | 'speaking';

export interface Chunk {
  text: string; // cleaned transcript ('' never reaches the flow)
  durationMs: number; // speech length of the chunk
  sttMs: number; // transcription time
  endedAt: number; // scheduler time when the speaker went quiet
}

export interface PromptMetrics {
  speechMs: number;
  chunks: number;
  sttTotalMs: number;
  sttLastMs: number;
  endPhraseAt: number; // when the chunk holding the end phrase (or the "yes") ended
}

export interface Reply {
  chatId: string;
  text: string;
  progress: boolean;
  /** Full text for the log channel when the spoken text was shortened. */
  logText?: string;
  /** Optional callback the session uses to tell the caller what became of this reply. */
  notify?: (status: string) => void;
}

/** A reply as it is being spoken; seq tells apart lines that share a chat_id. */
export interface SpokenReply extends Reply {
  seq: number;
}

export type FlowEvent =
  | { type: 'speechStart' }
  | { type: 'speechEnd' }
  | ({ type: 'chunk' } & Chunk)
  | ({ type: 'reply' } & Reply)
  | { type: 'playbackDone'; seq: number };

export type Effect =
  | { type: 'state'; from: State; to: State; reason: string }
  | { type: 'sound'; sound: Sound }
  | { type: 'phrase'; key: PhraseKey }
  | { type: 'submit'; chatId: string; prompt: string; metrics: PromptMetrics }
  | { type: 'draft'; prompt: string; reason: string }
  | { type: 'speak'; reply: SpokenReply }
  | { type: 'stopPlayback'; reason: string }
  | { type: 'ignored'; state: State; text: string };

export interface Scheduler {
  now(): number;
  set(ms: number, fn: () => void): unknown;
  clear(handle: unknown): void;
}

export interface FlowOptions {
  wakeTimeoutMs: number;
  quietTimeoutMs: number;
  confirmTimeoutMs: number;
  maxSpeechMs: number;
  tickMs: number;
  newChatId: () => string;
}

/** Extra time on the confirm timer to cover the "Send it?" clip itself. */
const CONFIRM_LEAD_MS = 1000;

export class Flow {
  state: State = 'idle';
  private parts: string[] = [];
  private metrics: PromptMetrics = Flow.emptyMetrics();
  private readonly outstanding = new Set<string>(); // submitted prompts without a final reply
  private readonly queued: Reply[] = []; // replies that arrived while the user was talking
  private current?: SpokenReply; // what is being spoken
  private seq = 0;
  private timer?: unknown;
  private tickTimer?: unknown;
  private userSpeaking = false;

  constructor(
    private readonly opts: FlowOptions,
    private readonly clock: Scheduler,
    private readonly emit: (e: Effect) => void,
  ) {}

  private static emptyMetrics(): PromptMetrics {
    return { speechMs: 0, chunks: 0, sttTotalMs: 0, sttLastMs: 0, endPhraseAt: 0 };
  }

  get pendingPrompts(): number {
    return this.outstanding.size;
  }

  /** Returns what happened to a reply event: spoken now, or queued behind the user. */
  handle(ev: FlowEvent): 'speaking' | 'queued' | void {
    switch (ev.type) {
      case 'speechStart':
        this.userSpeaking = true;
        if (this.isCapture()) this.clearTimer();
        return;
      case 'speechEnd':
        this.userSpeaking = false;
        this.armCaptureTimer();
        return;
      case 'chunk':
        return this.onChunk(ev);
      case 'reply':
        return this.onReply(ev);
      case 'playbackDone':
        if (this.state === 'speaking' && this.current?.seq === ev.seq) {
          this.current = undefined;
          this.resume('reply spoken');
        }
        return;
    }
  }

  private isCapture(): boolean {
    return this.state === 'listening' || this.state === 'capturing' || this.state === 'confirming';
  }

  // ---- chunks ----------------------------------------------------------------

  private onChunk(c: Chunk): void {
    const a = analyze(c.text);
    switch (this.state) {
      case 'idle':
      case 'working': {
        if (!a.wake) {
          if (this.state === 'working' && a.cancel) return this.cancelWorking();
          return this.emit({ type: 'ignored', state: this.state, text: c.text });
        }
        this.clearTick();
        this.parts = [];
        this.metrics = Flow.emptyMetrics();
        this.emit({ type: 'sound', sound: 'chime' });
        this.to('listening', 'wake phrase');
        return this.capture(a.wake.after, c);
      }
      case 'listening':
      case 'capturing':
        return this.capture(c.text, c);
      case 'confirming':
        return this.onConfirmAnswer(c);
      case 'speaking':
        if (a.cancel) {
          this.emit({ type: 'stopPlayback', reason: 'cancel phrase' });
          this.current = undefined;
          this.queued.length = 0;
          this.outstanding.clear();
          this.emit({ type: 'sound', sound: 'falling' });
          return this.to('idle', 'cancelled while speaking');
        }
        if (a.stop) {
          this.emit({ type: 'stopPlayback', reason: 'stop' });
          this.current = undefined;
          return this.resume('stopped by user');
        }
        return this.emit({ type: 'ignored', state: this.state, text: c.text });
    }
  }

  /** Add text to the prompt being captured, handling cancel/end phrases inside it. */
  private capture(text: string, c: Chunk): void {
    const a = analyze(text);
    if (a.cancel) return this.drop('cancel phrase');
    this.metrics.speechMs += c.durationMs;
    this.metrics.chunks++;
    this.metrics.sttTotalMs += c.sttMs;
    this.metrics.sttLastMs = c.sttMs;
    if (a.end) {
      this.append(a.end.before);
      this.metrics.endPhraseAt = c.endedAt;
      return this.submit();
    }
    this.append(text);
    if (this.parts.length && this.state === 'listening') this.to('capturing', 'first words');
    if (this.metrics.speechMs >= this.opts.maxSpeechMs) return this.confirm('2 minute cap');
    this.armCaptureTimer();
  }

  private onConfirmAnswer(c: Chunk): void {
    const a = analyze(c.text);
    if (a.cancel || a.no) return this.drop(a.cancel ? 'cancel phrase' : 'answered no');
    if (a.end || a.yes) {
      if (a.end) this.append(a.end.before);
      this.metrics.endPhraseAt = c.endedAt;
      return this.submit();
    }
    if (a.words >= 3 && this.metrics.speechMs < this.opts.maxSpeechMs) {
      // they kept talking instead of answering: treat it as more prompt
      this.to('capturing', 'resumed talking');
      return this.capture(c.text, c);
    }
    this.emit({ type: 'ignored', state: this.state, text: c.text });
    this.armCaptureTimer();
  }

  private append(text: string): void {
    const t = text.trim();
    if (t) this.parts.push(t);
  }

  // ---- outcomes --------------------------------------------------------------

  private submit(): void {
    const prompt = this.parts.join(' ').trim();
    if (!prompt) return this.drop('empty prompt');
    const chatId = this.opts.newChatId();
    this.outstanding.add(chatId);
    this.emit({ type: 'phrase', key: 'onIt' });
    this.emit({ type: 'submit', chatId, prompt, metrics: { ...this.metrics } });
    this.parts = [];
    this.resume('submitted');
  }

  private drop(reason: string): void {
    this.emit({ type: 'sound', sound: 'falling' });
    this.parts = [];
    this.resume(`dropped: ${reason}`);
  }

  private confirm(reason: string): void {
    this.to('confirming', reason);
    this.emit({ type: 'phrase', key: 'sendIt' });
    this.armTimer(this.opts.confirmTimeoutMs + CONFIRM_LEAD_MS, () => this.onConfirmTimeout());
  }

  private onConfirmTimeout(): void {
    const prompt = this.parts.join(' ').trim();
    this.parts = [];
    if (prompt) {
      this.emit({ type: 'draft', prompt, reason: 'no answer to "Send it?"' });
      this.emit({ type: 'phrase', key: 'draft' });
    } else {
      this.emit({ type: 'sound', sound: 'falling' });
    }
    this.resume('confirm timed out');
  }

  private cancelWorking(): void {
    this.clearTick();
    this.outstanding.clear();
    this.emit({ type: 'sound', sound: 'falling' });
    this.to('idle', 'cancelled while working');
  }

  // ---- replies ---------------------------------------------------------------

  private onReply(r: Reply): 'speaking' | 'queued' {
    if (this.isCapture() || this.state === 'speaking') {
      this.queued.push(r);
      return 'queued';
    }
    this.speak(r);
    return 'speaking';
  }

  private speak(r: Reply): void {
    this.clearTick();
    if (!r.progress) this.outstanding.delete(r.chatId);
    const spoken: SpokenReply = { ...r, seq: ++this.seq };
    this.current = spoken;
    this.to('speaking', r.progress ? 'progress line' : 'reply');
    this.emit({ type: 'speak', reply: spoken });
  }

  /** After any outcome: speak queued replies, else wait for outstanding prompts, else idle. */
  private resume(reason: string): void {
    this.clearTimer();
    const next = this.queued.shift();
    if (next) return this.speak(next);
    if (this.outstanding.size) {
      this.to('working', reason);
      this.armTick();
    } else {
      this.to('idle', reason);
    }
  }

  // ---- timers ----------------------------------------------------------------

  private armCaptureTimer(): void {
    if (this.userSpeaking) return;
    if (this.state === 'listening') this.armTimer(this.opts.wakeTimeoutMs, () => this.drop('no speech after chime'));
    else if (this.state === 'capturing') this.armTimer(this.opts.quietTimeoutMs, () => this.confirm('quiet for 20 s'));
    else if (this.state === 'confirming') this.armTimer(this.opts.confirmTimeoutMs, () => this.onConfirmTimeout());
  }

  private armTimer(ms: number, fn: () => void): void {
    this.clearTimer();
    this.timer = this.clock.set(ms, () => {
      this.timer = undefined;
      fn();
    });
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.clock.clear(this.timer);
    this.timer = undefined;
  }

  private armTick(): void {
    this.clearTick();
    this.tickTimer = this.clock.set(this.opts.tickMs, () => {
      this.tickTimer = undefined;
      if (this.state !== 'working') return;
      this.emit({ type: 'sound', sound: 'tick' });
      this.armTick();
    });
  }

  private clearTick(): void {
    if (this.tickTimer !== undefined) this.clock.clear(this.tickTimer);
    this.tickTimer = undefined;
  }

  private to(next: State, reason: string): void {
    const from = this.state;
    if (from !== next) {
      if (from === 'working') this.clearTick();
      this.clearTimer();
    }
    this.state = next;
    this.emit({ type: 'state', from, to: next, reason });
  }
}
