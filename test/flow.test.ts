import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Flow, type Effect, type Scheduler } from '../src/flow.ts';

/** Deterministic clock: advance(ms) fires due timers in order. */
class FakeClock implements Scheduler {
  t = 0;
  private id = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now() {
    return this.t;
  }
  set(ms: number, fn: () => void) {
    const id = ++this.id;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clear(h: unknown) {
    this.timers.delete(h as number);
  }
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = due[1].at;
      due[1].fn();
    }
    this.t = end;
  }
}

let clock: FakeClock;
let effects: Effect[];
let flow: Flow;
let n = 0;

const opts = {
  wakeTimeoutMs: 10_000,
  quietTimeoutMs: 20_000,
  confirmTimeoutMs: 10_000,
  maxSpeechMs: 120_000,
  tickMs: 15_000,
  newChatId: () => `c${++n}`,
};

/** User says something: speech start/end then the transcribed chunk. */
function say(text: string, durationMs = 1500) {
  flow.handle({ type: 'speechStart' });
  clock.advance(durationMs);
  flow.handle({ type: 'speechEnd' });
  flow.handle({ type: 'chunk', text, durationMs, sttMs: 200, endedAt: clock.now() });
}
const of = <T extends Effect['type']>(type: T) => effects.filter((e): e is Extract<Effect, { type: T }> => e.type === type);
const sounds = () => of('sound').map((e) => e.sound);

beforeEach(() => {
  clock = new FakeClock();
  effects = [];
  n = 0;
  flow = new Flow(opts, clock, (e) => effects.push(e));
});

test('ignores speech without the wake phrase', () => {
  say('what is the weather like');
  assert.equal(flow.state, 'idle');
  assert.deepEqual(sounds(), []);
});

test('full flow: wake, capture across pauses, end phrase', () => {
  say('Hey Claude.');
  assert.equal(flow.state, 'listening');
  assert.deepEqual(sounds(), ['chime']);
  say('Add a dark mode toggle.');
  clock.advance(5000); // a pause is fine
  say('Put it in settings.');
  say("That's all, Claude.");
  const [sub] = of('submit');
  assert.equal(sub?.prompt, 'Add a dark mode toggle. Put it in settings.');
  assert.deepEqual(of('phrase').map((p) => p.key), ['onIt']);
  assert.equal(flow.state, 'working');
});

test('all three in one breath', () => {
  say("Hey Claude, run the tests. That's it, Claude.");
  assert.equal(of('submit')[0]?.prompt, 'run the tests.');
});

test('no speech within 10 s of the chime: falling tone, idle', () => {
  say('Hey Claude.');
  clock.advance(9_900);
  assert.equal(flow.state, 'listening');
  clock.advance(200);
  assert.equal(flow.state, 'idle');
  assert.deepEqual(sounds(), ['chime', 'falling']);
});

test('quiet 20 s -> "Send it?" -> yes sends', () => {
  say('Hey Claude, refactor the parser');
  clock.advance(20_000);
  assert.equal(flow.state, 'confirming');
  assert.deepEqual(of('phrase').map((p) => p.key), ['sendIt']);
  say('Yes.');
  assert.equal(of('submit')[0]?.prompt, 'refactor the parser');
});

test('"Send it?" -> no drops', () => {
  say('Hey Claude, refactor the parser');
  clock.advance(20_000);
  say('No.');
  assert.equal(of('submit').length, 0);
  assert.equal(flow.state, 'idle');
  assert.equal(sounds().at(-1), 'falling');
});

test('"Send it?" unanswered saves an unsent draft, runs nothing', () => {
  say('Hey Claude, refactor the parser');
  clock.advance(20_000);
  clock.advance(11_000);
  assert.equal(of('draft')[0]?.prompt, 'refactor the parser');
  assert.equal(of('submit').length, 0);
  assert.equal(flow.state, 'idle');
});

test('cancel at any point', () => {
  say('Hey Claude, delete the branch');
  say('never mind, Claude');
  assert.equal(flow.state, 'idle');
  assert.equal(of('submit').length, 0);
  assert.equal(sounds().at(-1), 'falling');
});

test('cancel in the same breath as the wake phrase', () => {
  say('Hey Claude, cancel Claude');
  assert.equal(flow.state, 'idle');
  assert.equal(of('submit').length, 0);
});

test('2 minute cap asks "Send it?"', () => {
  say('Hey Claude.');
  for (let i = 0; i < 4; i++) say('a long stretch of speech', 30_000);
  assert.equal(flow.state, 'confirming');
});

test('working: tick every 15 s until the reply, then speak and go idle', () => {
  say("Hey Claude, do it. That's all Claude.");
  clock.advance(31_000);
  assert.deepEqual(sounds().filter((s) => s === 'tick').length, 2);
  assert.equal(flow.handle({ type: 'reply', chatId: 'c1', text: 'Done.', progress: false }), 'speaking');
  assert.equal(flow.state, 'speaking');
  const speak = of('speak')[0]!;
  clock.advance(30_000);
  assert.equal(sounds().filter((s) => s === 'tick').length, 2, 'no ticks while speaking');
  flow.handle({ type: 'playbackDone', seq: speak.reply.seq });
  assert.equal(flow.state, 'idle');
});

test('progress line goes back to working', () => {
  say("Hey Claude, do it. That's all Claude.");
  flow.handle({ type: 'reply', chatId: 'c1', text: 'Working on it.', progress: true });
  flow.handle({ type: 'playbackDone', seq: of('speak')[0]!.reply.seq });
  assert.equal(flow.state, 'working');
});

test('speaking: only stop / cancel are heard', () => {
  say("Hey Claude, do it. That's all Claude.");
  flow.handle({ type: 'reply', chatId: 'c1', text: 'A long answer.', progress: false });
  say('Hey Claude, something else');
  assert.equal(flow.state, 'speaking');
  say('Stop.');
  assert.equal(of('stopPlayback').length, 1);
  assert.equal(flow.state, 'idle');
  // the late playbackDone of the stopped line is ignored
  flow.handle({ type: 'playbackDone', seq: of('speak')[0]!.reply.seq });
  assert.equal(flow.state, 'idle');
});

test('reply arriving while the user is capturing is queued, then spoken', () => {
  say("Hey Claude, first. That's all Claude.");
  say('Hey Claude, second');
  assert.equal(flow.handle({ type: 'reply', chatId: 'c1', text: 'First done.', progress: false }), 'queued');
  assert.equal(flow.state, 'capturing');
  say("That's all Claude.");
  assert.equal(of('submit').length, 2);
  assert.equal(flow.state, 'speaking');
  flow.handle({ type: 'playbackDone', seq: of('speak')[0]!.reply.seq });
  assert.equal(flow.state, 'working', 'still waiting for the second prompt');
});

test('speech in progress holds the quiet timer', () => {
  say('Hey Claude, start');
  flow.handle({ type: 'speechStart' });
  clock.advance(25_000);
  assert.equal(flow.state, 'capturing');
});

test('empty prompt is dropped, not sent', () => {
  say('Hey Claude.');
  say("That's all, Claude.");
  assert.equal(of('submit').length, 0);
  assert.equal(flow.state, 'idle');
});
