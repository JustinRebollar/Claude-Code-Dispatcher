// Swappable text-to-speech. Engines yield Discord-ready PCM (48 kHz stereo s16le) as it is produced.
export interface TtsEngine {
  readonly name: string;
  /** Load the model once. Called at startup. */
  warmup(): Promise<void>;
  /** Stream audio for text, sentence by sentence where the engine supports it. */
  synthesize(text: string): AsyncIterable<Buffer>;
  /** Release native resources before exit. */
  dispose(): Promise<void>;
}

/** Fully render text to one buffer (used for pre-rendered phrases). */
export async function renderAll(engine: TtsEngine, text: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const p of engine.synthesize(text)) parts.push(p);
  return Buffer.concat(parts);
}
