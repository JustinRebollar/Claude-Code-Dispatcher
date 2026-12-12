// Runs whisper.cpp's whisper-server as a child process so the model stays loaded,
// and transcribes 16 kHz mono chunks over HTTP.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { PlatformConfig } from '../config.js';
import { wav16kMono } from '../audio/pcm.js';
import { logger } from '../log.js';

const log = logger('whisper');

export interface Transcript {
  text: string;
  ms: number;
}

export class WhisperServer {
  private child?: ChildProcess;
  private stopping = false;
  private readonly base: string;

  constructor(private readonly cfg: PlatformConfig['whisper']) {
    this.base = `http://${cfg.host}:${cfg.port}`;
  }

  async start(): Promise<void> {
    const { bin, model, host, port, args } = this.cfg;
    if (!existsSync(bin)) throw new Error(`whisper-server not found at ${bin}. Run scripts/setup-whisper.sh (or .ps1).`);
    if (!existsSync(model)) throw new Error(`whisper model not found at ${model}. Run scripts/setup-whisper.sh (or .ps1).`);
    if (await this.healthy()) {
      throw new Error(`something is already listening on ${this.base}; a stale whisper-server? Stop it or change whisper.port in config/${process.platform}.json`);
    }

    const argv = ['-m', model, '--host', host, '--port', String(port), ...args];
    log.info('spawning', { bin, argv: argv.join(' ') });
    const t0 = performance.now();
    // stdin: 'ignore' so the child never reads our MCP stdin.
    const child = spawn(bin, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    for (const s of [child.stdout, child.stderr]) {
      createInterface({ input: s! }).on('line', (l) => l.trim() && log.debug(l));
    }
    const exited = new Promise<never>((_, rej) =>
      child.once('exit', (code, sig) => {
        if (!this.stopping) log.error('whisper-server exited', { code, sig });
        rej(new Error(`whisper-server exited during startup (code ${code}, signal ${sig}); see logs/voice.log`));
      }),
    );
    exited.catch(() => {});

    const deadline = Date.now() + this.cfg.startupTimeoutMs;
    while (Date.now() < deadline) {
      await Promise.race([new Promise((r) => setTimeout(r, 250)), exited]);
      if (await this.healthy()) {
        log.info('ready', { ms: Math.round(performance.now() - t0) });
        // warm the first inference (Metal/CUDA kernels compile lazily)
        await this.transcribe(new Int16Array(16_000)).catch(() => {});
        return;
      }
    }
    throw new Error(`whisper-server did not become ready within ${this.cfg.startupTimeoutMs} ms`);
  }

  private async healthy(): Promise<boolean> {
    try {
      const r = await fetch(this.base + '/', { signal: AbortSignal.timeout(1000) });
      return r.ok;
    } catch {
      return false;
    }
  }

  async transcribe(samples: Int16Array): Promise<Transcript> {
    const t0 = performance.now();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav16kMono(samples))], { type: 'audio/wav' }), 'chunk.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    form.append('prompt', this.cfg.prompt);
    const r = await fetch(this.base + '/inference', { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`whisper /inference HTTP ${r.status}: ${await r.text()}`);
    const body = (await r.json()) as { text?: string; error?: string };
    if (body.error) throw new Error(`whisper error: ${body.error}`);
    return { text: (body.text ?? '').replace(/\s+/g, ' ').trim(), ms: Math.round(performance.now() - t0) };
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    this.stopping = true;
    log.info('stopping whisper-server', { pid: child.pid });
    const gone = new Promise<void>((r) => child.once('exit', () => r()));
    child.kill('SIGTERM');
    const t = setTimeout(() => child.kill('SIGKILL'), 2000);
    await gone;
    clearTimeout(t);
  }

  /** Synchronous best-effort kill for process 'exit' handlers. */
  killNow(): void {
    try {
      this.child?.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}
