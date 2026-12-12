import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze, cleanTranscript, isClaude } from '../src/phrases.ts';

test('wake phrase and near-misses', () => {
  for (const s of ['Hey Claude.', 'hey cloud', 'Hi Claude!', 'Hey, Clyde', 'hay claud', 'Hey Clawed.']) {
    assert.ok(analyze(s).wake, s);
  }
  for (const s of ['Hey there.', 'I love the cloud', 'Claude is great', 'okay']) {
    assert.equal(analyze(s).wake, undefined, s);
  }
});

test('text after the wake phrase starts the prompt', () => {
  assert.equal(analyze('Hey Claude, fix the failing test').wake?.after, 'fix the failing test');
  assert.equal(analyze('Hey Claude.').wake?.after, '');
});

test('end phrase variants strip themselves', () => {
  assert.equal(analyze("Run the build. That's all, Claude.").end?.before, 'Run the build.');
  assert.equal(analyze('that is it claude').end?.before, '');
  assert.equal(analyze('Ship it. That’s it, Cloud.').end?.before, 'Ship it.');
});

test('all three phrases in one utterance', () => {
  const a = analyze("Hey Claude, what's on my calendar? That's all, Claude.");
  assert.ok(a.wake);
  const rest = analyze(a.wake.after);
  assert.equal(rest.end?.before, "what's on my calendar?");
});

test('cancel phrases', () => {
  for (const s of ['Cancel Claude', 'never mind, Claude.', 'Nevermind cloud']) assert.ok(analyze(s).cancel, s);
  assert.ok(!analyze('cancel the meeting').cancel);
});

test('stop / yes / no', () => {
  assert.ok(analyze('Stop.').stop);
  assert.ok(analyze('stop it').stop);
  assert.ok(!analyze('do not stop the server when the tests pass').stop);
  assert.ok(analyze('Yes, send it.').yes);
  assert.ok(analyze('Yeah.').yes);
  assert.ok(analyze('Nope.').no);
  const both = analyze('No, send it.');
  assert.ok(!both.yes && !both.no);
});

test('claude fuzzy match', () => {
  assert.ok(isClaude('claude') && isClaude('cloud') && isClaude('clauda'));
  assert.ok(!isClaude('clean') && !isClaude('code'));
});

test('hallucination filter', () => {
  assert.equal(cleanTranscript(' you'), '');
  assert.equal(cleanTranscript('Thank you.'), '');
  assert.equal(cleanTranscript('[BLANK_AUDIO]'), '');
  assert.equal(cleanTranscript('(music) Hey Claude'), 'Hey Claude');
});
