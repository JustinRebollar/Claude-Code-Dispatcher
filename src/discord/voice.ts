// Voice connection + receive. Audio receive is undocumented by Discord, so this logs a lot.
import { EventEmitter } from 'node:events';
import opus from '@discordjs/opus'; // CommonJS: default import under ESM
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
  type VoiceConnection,
} from '@discordjs/voice';
import type { VoiceBasedChannel } from 'discord.js';
import { durationMs48kStereo, rms, stereo48kToMono16k } from '../audio/pcm.js';
import type { Player } from '../audio/player.js';
import { logger } from '../log.js';

const log = logger('voice');

export interface AudioChunk {
  pcm16k: Int16Array;
  durationMs: number;
  endedAt: number;
}

export interface VoiceLinkEvents {
  speechStart: [];
  speechEnd: [];
  chunk: [AudioChunk];
  connected: [];
  disconnected: [];
}

export class VoiceLink extends EventEmitter<VoiceLinkEvents> {
  private connection?: VoiceConnection;
  private readonly opus = new opus.OpusEncoder(48_000, 2);
  private readonly ignoredUsers = new Set<string>();

  constructor(
    private readonly allowedUserId: string,
    private readonly player: Player,
    private readonly silenceMs: number,
  ) {
    super();
  }

  get channelId(): string | undefined {
    return this.connection?.joinConfig.channelId ?? undefined;
  }

  get ready(): boolean {
    return this.connection?.state.status === VoiceConnectionStatus.Ready;
  }

  async join(channel: VoiceBasedChannel): Promise<void> {
    if (this.connection && this.channelId === channel.id) return;
    this.leave('switching channel');
    log.info('joining', { channel: channel.name, channelId: channel.id });

    const conn = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false, // must hear the user
      selfMute: false,
      daveEncryption: true,
      debug: true,
    });
    this.connection = conn;

    conn.on('stateChange', (o, n) => {
      log.info(`connection ${o.status} -> ${n.status}`);
    });
    conn.on('debug', (m) => log.debug(m));
    conn.on('error', (e) => log.error('connection error', { err: e }));
    conn.on('transitioned', (id) => log.info('DAVE transitioned', { transitionId: id }));

    conn.on(VoiceConnectionStatus.Disconnected, async () => {
      // Moved between channels or a network blip: give it 5 s to reconnect on its own.
      try {
        await Promise.race([
          entersState(conn, VoiceConnectionStatus.Signalling, 5_000),
          entersState(conn, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        if (this.connection === conn) this.leave('disconnected and did not recover');
      }
    });

    conn.subscribe(this.player.audio);
    this.attachReceiver(conn);

    try {
      await entersState(conn, VoiceConnectionStatus.Ready, 30_000);
      log.info('ready', { channel: channel.name });
      this.emit('connected');
    } catch (e) {
      log.error('could not reach Ready within 30 s', { err: e });
      if (this.connection === conn) this.leave('join failed');
    }
  }

  leave(reason: string): void {
    const conn = this.connection;
    if (!conn) return;
    this.connection = undefined;
    log.info('leaving', { reason });
    this.player.stop('leaving voice');
    if (conn.state.status !== VoiceConnectionStatus.Destroyed) conn.destroy();
    this.emit('disconnected');
  }

  private attachReceiver(conn: VoiceConnection): void {
    const receiver = conn.receiver;

    receiver.speaking.on('start', (userId) => {
      if (userId !== this.allowedUserId) {
        if (!this.ignoredUsers.has(userId)) {
          this.ignoredUsers.add(userId);
          log.info('ignoring audio from non-allowed user', { userId });
        }
        return; // sender gating: never subscribe, never decode
      }
      if (receiver.subscriptions.has(userId)) return; // utterance already in progress
      this.emit('speechStart');

      const stream = receiver.subscribe(userId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: this.silenceMs },
      });
      const frames: Buffer[] = [];
      let packets = 0;
      let bad = 0;
      const t0 = Date.now();

      stream.on('data', (packet: Buffer) => {
        packets++;
        try {
          frames.push(this.opus.decode(packet));
        } catch (e) {
          bad++;
          if (bad <= 3) log.warn('opus decode failed', { bytes: packet.length, err: (e as Error).message });
        }
      });
      stream.on('error', (e) => log.error('receive stream error', { err: e }));
      stream.once('close', () => {
        const pcm = Buffer.concat(frames);
        const durationMs = Math.round(durationMs48kStereo(pcm));
        const pcm16k = stereo48kToMono16k(pcm);
        log.debug('utterance', {
          packets,
          decodeErrors: bad,
          durationMs,
          wallMs: Date.now() - t0,
          rms: rms(pcm16k).toFixed(4),
        });
        if (packets > 0 && frames.length === 0) {
          log.warn('received packets but decoded none (DAVE/decrypt problem?)', { packets });
        }
        this.emit('speechEnd');
        this.emit('chunk', { pcm16k, durationMs, endedAt: Date.now() });
      });
    });

    receiver.speaking.on('end', (userId) => {
      if (userId === this.allowedUserId) log.debug('speaking end (gateway)');
    });
  }
}
