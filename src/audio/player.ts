// Serial, interruptible playback of raw 48 kHz stereo PCM into a Discord AudioPlayer.
import { PassThrough } from 'node:stream';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  type AudioPlayerState,
  type AudioResource,
} from '@discordjs/voice';
import { logger } from '../log.js';

const log = logger('player');

export interface PlayHooks {
  /** Fired when Discord starts sending this item's audio. */
  onStart?: () => void;
}

export class Player {
  readonly audio = createAudioPlayer({
    // Keep "playing" through short TTS underflows instead of stopping after 5 empty frames (100 ms).
    behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: 250 },
  });
  private chain: Promise<void> = Promise.resolve();
  private generation = 0;
  private pending = 0;
  private finishCurrent?: () => void;

  constructor() {
    this.audio.on('error', (e) => log.error('audio player error', { err: e }));
    this.audio.on('stateChange', (o, n) => {
      if (o.status !== n.status) log.debug(`${o.status} -> ${n.status}`);
    });
  }

  get idle(): boolean {
    return this.pending === 0 && this.audio.state.status === AudioPlayerStatus.Idle;
  }

  /** Queue a finished clip. Resolves when it finished, was stopped, or skipped. */
  playClip(buf: Buffer, label: string, hooks: PlayHooks = {}): Promise<void> {
    return this.enqueue(label, (gen) => this.run(label, gen, hooks, async (s) => void s.end(buf)));
  }

  /** Play only if nothing is queued or playing (used for the working tick). */
  playIfIdle(buf: Buffer, label: string): void {
    if (this.idle) void this.playClip(buf, label);
  }

  /**
   * Queue streamed audio. Waits for the first buffer before starting the resource, so
   * onStart marks real audio, then pumps the rest as it arrives.
   */
  playStream(src: AsyncIterable<Buffer>, label: string, hooks: PlayHooks = {}): Promise<void> {
    return this.enqueue(label, async (gen) => {
      const it = src[Symbol.asyncIterator]();
      const first = await it.next();
      if (first.done || gen !== this.generation) {
        await it.return?.();
        return;
      }
      await this.run(label, gen, hooks, async (s) => {
        s.write(first.value);
        try {
          for (;;) {
            const n = await it.next();
            if (n.done || gen !== this.generation) break;
            if (!s.write(n.value)) await new Promise((r) => s.once('drain', r));
          }
        } finally {
          await it.return?.();
          s.end();
        }
      });
    });
  }

  /** Stop what is playing and drop everything queued. */
  stop(reason: string): void {
    this.generation++;
    log.info('stop', { reason, wasPlaying: this.audio.state.status !== AudioPlayerStatus.Idle });
    this.audio.stop(true);
    this.finishCurrent?.();
  }

  private enqueue(label: string, fn: (gen: number) => Promise<void>): Promise<void> {
    const gen = this.generation;
    this.pending++;
    const p = this.chain
      .then(() => (gen === this.generation ? fn(gen) : log.debug('skipped (stopped)', { label })))
      .catch((e) => log.error('playback failed', { label, err: e }))
      .finally(() => this.pending--);
    this.chain = p;
    return p;
  }

  private run(label: string, gen: number, hooks: PlayHooks, feed: (s: PassThrough) => Promise<void>): Promise<void> {
    if (gen !== this.generation) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const stream = new PassThrough({ highWaterMark: 1 << 20 });
      const resource: AudioResource = createAudioResource(stream, { inputType: StreamType.Raw });
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.audio.off('stateChange', onState);
        if (this.finishCurrent === finish) this.finishCurrent = undefined;
        stream.destroy();
        resolve();
      };
      const onState = (o: AudioPlayerState, n: AudioPlayerState) => {
        if (n.status === AudioPlayerStatus.Playing && o.status !== AudioPlayerStatus.Playing && 'resource' in n && n.resource === resource) {
          log.debug('playing', { label });
          hooks.onStart?.();
        }
        if (n.status === AudioPlayerStatus.Idle && 'resource' in o && o.resource === resource) finish();
      };
      this.audio.on('stateChange', onState);
      this.finishCurrent = finish;
      feed(stream).catch((e) => {
        log.error('feed failed', { label, err: e });
        finish();
      });
      this.audio.play(resource);
    });
  }
}
