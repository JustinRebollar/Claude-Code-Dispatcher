// Where captured prompts go. Checkpoint 1 echoes; checkpoint 2 pushes into Claude Code.

export interface Submission {
  chatId: string;
  prompt: string;
}

export interface Dispatcher {
  readonly name: string;
  submit(s: Submission): Promise<void>;
}

export type ReplyFn = (chatId: string, text: string, progress: boolean) => Promise<string>;

export interface ChannelNotification {
  method: 'notifications/claude/channel';
  params: { content: string; meta: Record<string, string> };
}

/** Checkpoint 2: push the prompt into the Claude Code session as a channel event. */
export class ChannelDispatcher implements Dispatcher {
  readonly name = 'claude-channel';
  constructor(private readonly send: (n: ChannelNotification) => Promise<void>) {}

  async submit({ chatId, prompt }: Submission): Promise<void> {
    // Claude Code does not acknowledge; this resolves once written to the transport.
    await this.send({
      method: 'notifications/claude/channel',
      params: { content: prompt, meta: { chat_id: chatId, source: 'voice' } },
    });
  }
}

/** Standalone test mode: answers "You said: ..." after an optional delay (ECHO_DELAY_MS). */
export class EchoDispatcher implements Dispatcher {
  readonly name = 'echo';
  constructor(
    private readonly reply: ReplyFn,
    private readonly delayMs = Number(process.env.ECHO_DELAY_MS ?? 0),
  ) {}

  async submit({ chatId, prompt }: Submission): Promise<void> {
    setTimeout(() => void this.reply(chatId, `You said: ${prompt}`, false), this.delayMs);
  }
}
