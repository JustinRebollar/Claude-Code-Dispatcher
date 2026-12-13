import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trimForSpeech } from '../src/speech-text.ts';

test('short text is spoken as is', () => {
  assert.deepEqual(trimForSpeech('Done. Tests pass.'), { spoken: 'Done. Tests pass.', truncated: false });
});

test('long text keeps whole leading sentences', () => {
  const r = trimForSpeech('One two three. Four five six. Seven eight nine.', 6);
  assert.deepEqual(r, { spoken: 'One two three. Four five six.', truncated: true });
});

test('one giant sentence is cut by words', () => {
  const r = trimForSpeech('a b c d e f g h', 3);
  assert.deepEqual(r, { spoken: 'a b c…', truncated: true });
});
