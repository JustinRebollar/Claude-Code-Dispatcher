// Discord client: follows ALLOWED_USER_ID in and out of voice in GUILD_ID, posts to LOG_CHANNEL_ID.
import { Client, Events, GatewayIntentBits, type VoiceBasedChannel, type VoiceState } from 'discord.js';
import type { EnvConfig } from '../config.js';
import { logger } from '../log.js';
import type { VoiceLink } from './voice.js';

const log = logger('bot');
const MAX_MESSAGE = 1900;

export class Bot {
  readonly client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

  constructor(
    private readonly env: EnvConfig,
    private readonly voice: VoiceLink,
  ) {
    this.client.on(Events.VoiceStateUpdate, (o, n) => void this.onVoiceState(o, n));
    this.client.on(Events.Error, (e) => log.error('client error', { err: e }));
    this.client.on(Events.Warn, (m) => log.warn(m));
    this.client.on(Events.ShardDisconnect, (ev) => log.warn('gateway disconnected', { code: ev.code }));
    this.client.on(Events.ShardResume, () => log.info('gateway resumed'));
  }

  async start(): Promise<void> {
    const ready = new Promise<void>((r) => this.client.once(Events.ClientReady, () => r()));
    await this.client.login(this.env.DISCORD_TOKEN);
    await ready;
    log.info('logged in', { as: this.client.user?.tag });

    const guild = await this.client.guilds.fetch(this.env.GUILD_ID).catch(() => undefined);
    if (!guild) throw new Error(`bot is not in guild ${this.env.GUILD_ID}; invite it first`);
    const state = guild.voiceStates.cache.get(this.env.ALLOWED_USER_ID);
    if (state?.channel) {
      log.info('user already in voice, joining', { channel: state.channel.name });
      await this.voice.join(state.channel);
    } else {
      log.info('waiting for user to join a voice channel', { guild: guild.name });
    }
  }

  private async onVoiceState(o: VoiceState, n: VoiceState): Promise<void> {
    if (n.guild.id !== this.env.GUILD_ID || n.id !== this.env.ALLOWED_USER_ID) return;
    if (o.channelId === n.channelId) return; // mute/deafen/stream toggles
    if (n.channel) {
      log.info('user joined/moved', { from: o.channel?.name ?? null, to: n.channel.name });
      await this.voice.join(n.channel as VoiceBasedChannel);
    } else {
      log.info('user left voice', { from: o.channel?.name ?? null });
      this.voice.leave('user left');
    }
  }

  /** Post to the log channel, split to fit Discord's message limit. Never throws. */
  async postLog(text: string): Promise<void> {
    try {
      const ch = await this.client.channels.fetch(this.env.LOG_CHANNEL_ID);
      if (!ch || !ch.isSendable()) throw new Error('LOG_CHANNEL_ID is not a channel the bot can send to');
      for (let i = 0; i < text.length; i += MAX_MESSAGE) await ch.send(text.slice(i, i + MAX_MESSAGE));
    } catch (e) {
      log.error('log channel post failed', { err: e });
    }
  }

  async stop(): Promise<void> {
    await this.client.destroy();
  }
}
