// .env (secrets and IDs) + config/<platform>.json (OS-specific commands and paths).
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { ROOT } from './log.js';

const envPath = join(ROOT, '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

const snowflake = z.string().regex(/^\d{15,22}$/, 'must be a Discord ID (digits only)');

const EnvSchema = z.object({
  DISCORD_TOKEN: z.string().min(20, 'missing: the voice bot token'),
  ALLOWED_USER_ID: snowflake,
  GUILD_ID: snowflake,
  LOG_CHANNEL_ID: snowflake,
  TTS_VOICE: z.string().default('af_heart'),
});

const PlatformSchema = z.object({
  whisper: z.object({
    bin: z.string(),
    model: z.string(),
    host: z.string().default('127.0.0.1'),
    port: z.number().int().default(8178),
    args: z.array(z.string()).default([]),
    prompt: z.string().default('Hey Claude.'),
    startupTimeoutMs: z.number().int().default(120_000),
  }),
  tts: z.object({
    model: z.string().default('onnx-community/Kokoro-82M-v1.0-ONNX'),
    dtype: z.enum(['fp32', 'fp16', 'q8', 'q4', 'q4f16']).default('q8'),
    device: z.string().default('cpu'),
  }),
});

export type PlatformConfig = z.infer<typeof PlatformSchema>;
export type EnvConfig = z.infer<typeof EnvSchema>;

function abs(p: string): string {
  return isAbsolute(p) ? p : join(ROOT, p);
}

export function loadPlatformConfig(): PlatformConfig {
  const file = join(ROOT, 'config', `${process.platform}.json`);
  if (!existsSync(file)) throw new Error(`no platform config at ${file}`);
  const cfg = PlatformSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  cfg.whisper.bin = abs(process.env.WHISPER_BIN ?? cfg.whisper.bin);
  cfg.whisper.model = abs(process.env.WHISPER_MODEL ?? cfg.whisper.model);
  if (process.env.TTS_DTYPE) cfg.tts.dtype = PlatformSchema.shape.tts.shape.dtype.parse(process.env.TTS_DTYPE);
  if (process.env.TTS_DEVICE) cfg.tts.device = process.env.TTS_DEVICE;
  return cfg;
}

export function loadEnvConfig(): EnvConfig {
  const r = EnvSchema.safeParse(process.env);
  if (!r.success) {
    const problems = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`bad .env (${envPath}): ${problems}`);
  }
  return r.data;
}

/** Timings from the spec. Kept here so they are easy to tune in one place. */
export const TIMING = {
  silenceMs: 800, // end of an utterance chunk
  minChunkMs: 300, // shorter chunks are noise
  wakeTimeoutMs: 10_000, // chime -> must start talking
  quietTimeoutMs: 20_000, // capturing -> "Send it?"
  confirmTimeoutMs: 10_000, // "Send it?" -> save draft
  maxSpeechMs: 120_000, // prompt cap
  tickMs: 15_000, // working tick
} as const;
