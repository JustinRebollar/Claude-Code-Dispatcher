// PCM conversions. Discord speaks 48 kHz stereo s16le; whisper wants 16 kHz mono; Kokoro gives 24 kHz mono float32.

export const DISCORD_RATE = 48_000;
const BYTES_PER_FRAME_48K_STEREO = 4; // 2 channels * 2 bytes

export function durationMs48kStereo(buf: Buffer): number {
  return (buf.length / BYTES_PER_FRAME_48K_STEREO / DISCORD_RATE) * 1000;
}

/** 48 kHz stereo s16le -> 16 kHz mono int16. Averages channels, 3-tap box filter, decimate by 3. */
export function stereo48kToMono16k(buf: Buffer): Int16Array {
  const frames = Math.floor(buf.length / BYTES_PER_FRAME_48K_STEREO);
  const out = new Int16Array(Math.floor(frames / 3));
  for (let o = 0; o < out.length; o++) {
    let sum = 0;
    for (let k = 0; k < 3; k++) {
      const off = (o * 3 + k) * BYTES_PER_FRAME_48K_STEREO;
      sum += buf.readInt16LE(off) + buf.readInt16LE(off + 2);
    }
    out[o] = Math.round(sum / 6);
  }
  return out;
}

function clamp16(x: number): number {
  const v = Math.round(x * 32767);
  return v > 32767 ? 32767 : v < -32768 ? -32768 : v;
}

/** Mono float32 at any rate -> 48 kHz stereo s16le, linear interpolation. */
export function monoFloatToStereo48k(samples: Float32Array, rate: number): Buffer {
  const ratio = rate / DISCORD_RATE;
  const outFrames = Math.floor(samples.length / ratio);
  const out = Buffer.alloc(outFrames * BYTES_PER_FRAME_48K_STEREO);
  const last = samples.length - 1;
  for (let i = 0; i < outFrames; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = i0 < last ? i0 + 1 : last;
    const frac = pos - i0;
    const s = clamp16(samples[i0]! * (1 - frac) + samples[i1]! * frac);
    out.writeInt16LE(s, i * 4);
    out.writeInt16LE(s, i * 4 + 2);
  }
  return out;
}

export function silence48kStereo(ms: number): Buffer {
  return Buffer.alloc(Math.round((ms / 1000) * DISCORD_RATE) * BYTES_PER_FRAME_48K_STEREO);
}

/** 16-bit mono WAV file for whisper-server. */
export function wav16kMono(samples: Int16Array, rate = 16_000): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Root-mean-square level of 16k mono samples, 0..1. Used for logging only. */
export function rms(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length) / 32768;
}
