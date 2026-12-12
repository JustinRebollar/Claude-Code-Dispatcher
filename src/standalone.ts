// Checkpoint 1: the full voice flow with no Claude. Replies "You said: ...".
import './stdout-guard.js';
import { startApp } from './app.js';
import { EchoDispatcher } from './dispatch.js';
import { logger } from './log.js';

const log = logger('standalone');

process.on('unhandledRejection', (e) => log.error('unhandled rejection', { err: e }));
process.on('uncaughtException', (e) => log.error('uncaught exception', { err: e }));

try {
  const app = await startApp((session) => new EchoDispatcher((id, text, progress) => session.reply(id, text, progress)));
  // Let the event loop drain instead of process.exit(): onnxruntime-node aborts on a hard exit.
  const stop = (sig: string) => void app.shutdown(sig);
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
} catch (e) {
  log.error('failed to start', { err: e });
  process.exitCode = 1;
}
