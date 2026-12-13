// Checkpoint 2: the voice bot as a Claude Code channel server (MCP over stdio).
// Spoken prompts go in as notifications/claude/channel; Claude answers with the speak tool.
//
// Registered at user scope, so EVERY Claude Code session spawns this process. It only starts
// the voice bot when VOICE_CHANNEL=1 is in the environment of the shell that launched claude;
// otherwise it is an inert MCP server with no tools.
import './stdout-guard.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js';
import { startApp, type App } from './app.js';
import { ChannelDispatcher } from './dispatch.js';
import { ROOT, logger, setDefaultStderrLevel } from './log.js';
import { MAX_SPOKEN_WORDS, trimForSpeech } from './speech-text.js';

// Claude Code files all server stderr under [ERROR] in its debug log; keep stderr to real problems.
setDefaultStderrLevel('warn');
const log = logger('channel');
const active = process.env.VOICE_CHANNEL === '1';
const version = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;

process.on('unhandledRejection', (e) => log.error('unhandled rejection', { err: e }));
process.on('uncaughtException', (e) => log.error('uncaught exception', { err: e }));

const INSTRUCTIONS = [
  'Voice prompts arrive as <channel source="voice" chat_id="...">: the user said them aloud in a Discord voice call. Answer them only with the speak tool, passing the chat_id back; text you only write in the terminal is never heard. This applies to voice events only; messages from other channels (such as Discord text) are answered the way those channels say.',
  'Each speak call is at most 2 short sentences (about 40 words) of plain spoken language. No code, file paths, symbols or lists unless the user asks for them. Say the outcome and the one thing the user needs to know or decide.',
  'Put everything else (diffs, reasoning, test output, follow-ups) in the pull request description, or in REVIEW.md when there is no PR.',
  'If a task will take more than about 30 seconds, first call speak with one short line and progress: true, then call speak again with the result (progress false). The final speak stops the working tick the user hears.',
].join('\n\n');

const SPEAK_RESULT_TIMEOUT_MS = 20_000;

const mcp = new Server(
  { name: 'voice', version },
  {
    capabilities: { experimental: { 'claude/channel': {} }, tools: {} },
    instructions: INSTRUCTIONS,
  },
);

let app: App | undefined;
let startError: Error | undefined;
let starting: Promise<void> | undefined;

mcp.oninitialized = () => {
  log.info('client initialized', {
    client: mcp.getClientVersion(),
    capabilities: mcp.getClientCapabilities(),
    active,
  });
};

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: active
    ? [
        {
          name: 'speak',
          description:
            'Speak a reply aloud in the Discord voice call. Pass chat_id from the <channel source="voice"> tag. At most 2 short sentences of plain spoken language. Set progress: true for an interim progress line on long tasks; the final reply (progress false) stops the working tick.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              chat_id: { type: 'string', description: 'chat_id from the voice channel tag' },
              text: { type: 'string', description: 'What to say. Plain spoken language, no code or paths.' },
              progress: { type: 'boolean', description: 'true for an interim progress line; omit for the final reply' },
            },
            required: ['chat_id', 'text'],
          },
        },
      ]
    : [],
}));

mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
  const fail = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] });
  if (req.params.name !== 'speak') return fail(`unknown tool: ${req.params.name}`);
  if (!active) return fail('voice channel is inactive in this session (start claude with VOICE_CHANNEL=1)');

  const args = (req.params.arguments ?? {}) as { chat_id?: unknown; text?: unknown; progress?: unknown };
  if (typeof args.chat_id !== 'string' || !args.chat_id) return fail('chat_id is required');
  if (typeof args.text !== 'string' || !args.text.trim()) return fail('text is required');
  const progress = args.progress === true;

  await starting;
  if (!app) return fail(`voice bot is not running: ${startError?.message ?? 'still starting'}. See logs/voice.log.`);

  const { spoken, truncated } = trimForSpeech(args.text.trim());
  log.info('speak', { chatId: args.chat_id, progress, words: args.text.split(/\s+/).length, truncated });

  const status = await Promise.race([
    app.session.reply(args.chat_id, spoken, progress, truncated ? args.text.trim() : undefined),
    new Promise<string>((r) => setTimeout(() => r('speaking (playback is queued behind other audio)'), SPEAK_RESULT_TIMEOUT_MS)),
  ]);
  let text = status;
  if (truncated) {
    text += `. Your text was over ${MAX_SPOKEN_WORDS} words: only the first part was spoken. Keep voice replies to about 40 words and put details in the PR description or REVIEW.md.`;
  }
  return { content: [{ type: 'text' as const, text }] };
});

// ---- startup -----------------------------------------------------------------

const transport = new StdioServerTransport();
await mcp.connect(transport);
{
  // Log the protocol handshake: a channel must not negotiate 2026-07-28 (see DECISIONS.md).
  const inner = transport.onmessage;
  transport.onmessage = (m: JSONRPCMessage) => {
    if ('method' in m && m.method === 'initialize') {
      const requested = (m.params as { protocolVersion?: string } | undefined)?.protocolVersion;
      log.info('initialize', {
        requested,
        answered: requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
      });
    }
    inner?.(m);
  };
}
log.info('MCP connected', { version, active, pid: process.pid, cwd: process.cwd() });

if (active) {
  starting = startApp((session) => new ChannelDispatcher((n) => mcp.notification(n)))
    .then((a) => {
      app = a;
    })
    .catch((e: Error) => {
      startError = e;
      log.error('voice bot failed to start', { err: e });
    });
} else {
  log.info('inactive: VOICE_CHANNEL is not 1, so the voice bot is not started in this session');
}

// ---- shutdown ----------------------------------------------------------------

let shuttingDown = false;
async function shutdown(reason: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('channel shutdown', { reason });
  // Last-resort exit if something keeps the loop alive (process.exit can abort onnxruntime, so only then).
  setTimeout(() => {
    log.error('still alive 8 s after shutdown, forcing exit');
    process.exit(0);
  }, 8000).unref();
  await starting;
  await app?.shutdown(reason);
  await mcp.close().catch(() => {});
  process.stdin.destroy();
}

// Claude Code closing the session closes our stdin.
process.stdin.on('end', () => void shutdown('stdin end'));
process.stdin.on('close', () => void shutdown('stdin closed'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
