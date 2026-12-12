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
