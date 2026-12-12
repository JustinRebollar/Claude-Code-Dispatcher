import assert from 'node:assert/strict';
import { test } from 'node:test';
import { durationMs48kStereo, monoFloatToStereo48k, stereo48kToMono16k, wav16kMono } from '../src/audio/pcm.ts';

test('24 kHz mono float -> 48 kHz stereo doubles frames, duplicates channels', () => {
  const src = Float32Array.from({ length: 2400 }, (_, i) => Math.sin(i / 10) * 0.5);
  const out = monoFloatToStereo48k(src, 24_000);
  assert.equal(out.length, 4800 * 4);
  assert.equal(Math.round(durationMs48kStereo(out)), 100);
  for (let i = 0; i < 4800; i += 97) assert.equal(out.readInt16LE(i * 4), out.readInt16LE(i * 4 + 2));
});

test('clamps out-of-range samples', () => {
  const out = monoFloatToStereo48k(Float32Array.from([2, -2]), 48_000);
  assert.equal(out.readInt16LE(0), 32767);
  assert.equal(out.readInt16LE(4), -32768);
});

test('48 kHz stereo -> 16 kHz mono keeps duration and level', () => {
  const frames = 48_000;
  const buf = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    buf.writeInt16LE(1000, i * 4);
    buf.writeInt16LE(3000, i * 4 + 2);
  }
  const mono = stereo48kToMono16k(buf);
  assert.equal(mono.length, 16_000);
  assert.equal(mono[100], 2000);
});

test('wav header', () => {
  const wav = wav16kMono(new Int16Array(160));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16_000);
  assert.equal(wav.length, 44 + 320);
});
