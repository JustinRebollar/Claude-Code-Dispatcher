// Logger: every line goes to stderr and logs/voice.log. Never stdout (that is the MCP transport).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';

/** Repo root, resolved from this file (src/ or dist/), never from cwd. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOG_FILE = join(ROOT, 'logs', 'voice.log');
mkdirSync(dirname(LOG_FILE), { recursive: true });

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const fileMin = ORDER.debug;
let stderrMin = ORDER[(process.env.LOG_LEVEL as Level) in ORDER ? (process.env.LOG_LEVEL as Level) : 'info'];

function fmtFields(fields?: Record<string, unknown>): string {
  if (!fields) return '';
  return Object.entries(fields)
    .map(([k, v]) => {
      const s = typeof v === 'string' ? v : v instanceof Error ? v.stack ?? v.message : JSON.stringify(v);
      return ` ${k}=${typeof v === 'string' && /\s/.test(s) ? JSON.stringify(s) : s}`;
    })
    .join('');
}

function write(level: Level, tag: string, msg: string, fields?: Record<string, unknown>): void {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${tag}] ${msg}${fmtFields(fields)}\n`;
  if (ORDER[level] >= fileMin) {
    try {
      appendFileSync(LOG_FILE, line);
    } catch {
      /* disk errors must never take the bot down */
    }
  }
  if (ORDER[level] >= stderrMin) process.stderr.write(line);
}

/** Change stderr verbosity unless LOG_LEVEL was set explicitly. The log file always gets debug. */
export function setDefaultStderrLevel(level: Level): void {
  if (!process.env.LOG_LEVEL) stderrMin = ORDER[level];
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export function logger(tag: string): Logger {
  return {
    debug: (m, f) => write('debug', tag, m, f),
    info: (m, f) => write('info', tag, m, f),
    warn: (m, f) => write('warn', tag, m, f),
    error: (m, f) => write('error', tag, m, f),
  };
}

/** Raw multi-line text (e.g. a dependency report), one log line per input line. */
export function logBlock(tag: string, level: Level, text: string): void {
  for (const l of text.split('\n')) if (l.trim()) write(level, tag, l);
}

export { format };
