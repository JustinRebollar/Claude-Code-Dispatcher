# Architecture

voice-dispatcher runs Claude Code hands-free from a Discord voice call. Say "hey claude", speak a prompt, say "that's all claude", and hear a short spoken answer when the work is done. It is built for one person driving to work while Claude Code runs on a computer at home.

This doc covers how the pieces fit together. [DECISIONS.md](DECISIONS.md) has the reasoning behind each individual choice.

## The big picture

```mermaid
flowchart LR
  phone["Phone<br/>(Discord app)"] <-->|"encrypted voice (DAVE)"| vcall["Discord voice call"]
  vcall -->|"your audio only"| recv

  subgraph vd["voice-dispatcher process (dist/channel.js)"]
    recv["VoiceLink<br/>src/discord/voice.ts"] --> stt["whisper-server<br/>child process, 127.0.0.1:8178"]
    stt --> sm["Flow state machine<br/>src/flow.ts"]
    sm --> sess["Session<br/>src/session.ts"]
    sess --> tts["Kokoro + player<br/>src/tts, src/audio"]
  end

  sess -->|"prompt (channel event)"| cc["Claude Code session"]
  cc -->|"mcp__voice__speak"| sess
  tts -->|"spoken reply, chimes, ticks"| vcall
  sess -->|"prompts, replies, drafts"| logch["Log text channel"]

  dms["Discord DMs and @mentions"] <--> plugin["Official Discord plugin"]
  plugin <--> cc
```

One Claude Code session runs two channels side by side:

- **The official Discord plugin** handles text: DMs and @mentions, filtered by its allowlist.
- **This repo's `voice` server** handles the call. Claude Code starts it over stdio as an MCP server.

Both feed the same conversation. A prompt typed at a red light and one spoken on the freeway land in the same context and the same project folder.

## One prompt, start to finish

1. **You speak.** Discord on your phone sends encrypted Opus audio into the call.
2. **Only your audio is heard.** `VoiceLink` (`src/discord/voice.ts`) follows you into the call and subscribes to `ALLOWED_USER_ID` only. Nobody else's audio is decoded.
3. **Speech is cut into chunks.** Discord stops sending packets when you go quiet, so 800 ms of silence ends a chunk. Chunks under 300 ms are dropped as noise.
4. **Chunks become text.** Each chunk is decoded and resampled from 48 kHz stereo to 16 kHz mono (`src/audio/pcm.ts`), then posted to `whisper-server`, a whisper.cpp child process that keeps the model loaded on the GPU. A filter drops whisper's usual hallucinations on near-silence ("you", "Thank you.").
5. **The state machine decides what the text means**: wake phrase, more prompt, end phrase, an answer to "Send it?", "stop", or noise (`src/flow.ts`).
6. **The prompt goes to Claude.** On the end phrase, "On it" plays and `ChannelDispatcher` (`src/dispatch.ts`) sends the prompt to Claude Code as a channel event with a new `chat_id` and `source: "voice"`.
7. **Claude works** in the session's folder with its normal tools and permission rules. A soft tick plays every 15 seconds so silence never means "dead".
8. **Claude answers by calling a tool.** It calls `mcp__voice__speak(chat_id, text, progress?)` (`src/channel.ts`). Its instructions ask for about 40 words. Anything over 120 words is cut at a sentence boundary for speech, and the full text goes to the log channel.
9. **The reply is spoken.** Kokoro (`src/tts/kokoro.ts`, voice `af_heart`) synthesizes 24 kHz audio, which is upsampled to 48 kHz stereo and streamed into the call (`src/audio/player.ts`).
10. **Everything is recorded.** The prompt and reply are posted to the log channel, and a `METRIC` line with the timings goes to `logs/voice.log` (fields are listed in the README).

## Startup

1. You start Claude Code with `VOICE_CHANNEL=1` and the channel flags (see the README).
2. Claude Code spawns `dist/channel.js`. User-scope servers start in every session, so without `VOICE_CHANNEL=1` the server stays inert: no bot, no models, no tools.
3. The MCP handshake finishes first (about 2 s), so Claude Code never waits on models or Discord.
4. In the background, `startApp` (`src/app.ts`) starts whisper-server, warms up Kokoro and pre-renders the fixed phrases ("On it.", "Send it?", "Sent.", "Dropped.", "Saved as a draft.").
5. Only then does the bot log in to Discord, so it never joins a call it can't serve. A `speak` call made during startup waits for it; if startup failed, `speak` returns the error.

## Conversation state machine

`src/flow.ts` has no Discord, audio or network code. Events go in (speech start and end, transcript chunks, replies, playback done) and effects come out (sounds, phrases, submit, draft, speak, stop). Time comes from an injected scheduler, so `test/flow.test.ts` covers every path without a call.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> listening: hey claude (chime)
  listening --> capturing: first words
  listening --> idle: 10 s of silence (falling tone)
  capturing --> working: that's all claude (On it, send)
  capturing --> confirming: 20 s quiet or 2 min of speech (Send it?)
  confirming --> working: yes, or the end phrase
  confirming --> capturing: kept talking (3+ words)
  confirming --> idle: no, or 10 s without an answer (saved as a draft)
  working --> listening: hey claude (new prompt)
  working --> speaking: reply arrives
  working --> idle: cancel claude
  speaking --> working: done or stop, prompts still out
  speaking --> idle: done or stop, nothing pending
```

A few rules the diagram leaves out:

- **"Cancel claude" works in every state.** While working, Claude keeps running and a late reply is still spoken.
- **Outcomes return to `working`, not `idle`, while earlier prompts are still out.** That covers sending, dropping and timeouts.
- **Replies never talk over you.** A reply that arrives while you are speaking is queued and played when you finish.
- **"Stop" cuts the current reply** but keeps other pending prompts.

### Timeouts

Values live in `TIMING` in `src/config.ts`. The capture timers pause while you are talking and restart when you stop, so a long sentence never times out mid-word.

| Timer | Length | What happens when it runs out |
|---|---|---|
| Wake | 10 s after the chime | No prompt started: falling tone, back to idle |
| Quiet | 20 s of silence while capturing | Asks "Send it?" |
| Confirm | 10 s after "Send it?" (plus 1 s for the clip) | Prompt saved to the log channel as an unsent draft |
| Prompt cap | 2 min of total speech | Asks "Send it?" |
| Working tick | every 15 s | Soft tick while a prompt is out |
| `speak` fallback | 20 s | The tool returns anyway, so Claude is never blocked on audio |
| End of chunk | 800 ms of silence | Chunk goes to whisper (under 300 ms is dropped) |

## Security model

- **Only your voice.** The receiver subscribes to `ALLOWED_USER_ID` before decoding anything.
- **No approvals by voice.** Anyone audible in the call could say "yes", and a voice can't prove who is speaking. Permission prompts stay in the terminal or the Discord text channel, which checks your user ID.
- **Speech is processed on this machine.** No cloud speech-to-text or text-to-speech service gets your audio. Discord relays the call with end-to-end encryption (DAVE), and only prompt and reply text goes to Claude and to your log channel.
- **Opt-in per session.** Nothing starts unless the launching shell sets `VOICE_CHANNEL=1`. It is deliberately not read from `.env`.
- **Secrets stay out of git.** The bot token lives in `.env`, which is gitignored and read from the repo root. Keep this repo private: it controls a bot that can run commands on your computer.

## Where things live

| Path | Job |
|---|---|
| `src/channel.ts` | MCP channel server: capability, instructions for Claude, the `speak` tool, the `VOICE_CHANNEL` gate |
| `src/app.ts` | Starts whisper, Kokoro, the phrase cache and the Discord bot, in that order |
| `src/session.ts` | Glue: chunks into the state machine, effects out to the player, dispatcher and log channel; metrics |
| `src/flow.ts` | Conversation state machine |
| `src/phrases.ts` | Wake, end, cancel, yes, no and stop matching, including common mishearings of "Claude" |
| `src/dispatch.ts` | `ChannelDispatcher` (to Claude Code) and `EchoDispatcher` (standalone mode) |
| `src/discord/bot.ts` | Bot login, follows you into calls, posts to the log channel |
| `src/discord/voice.ts` | Joins the call, receives your Opus audio, chunks it |
| `src/stt/whisper-server.ts` | Spawns and calls whisper-server |
| `src/tts/` | `TtsEngine` interface, Kokoro engine, pre-rendered phrases |
| `src/audio/` | Player, PCM resampling, synthesized tones, eager TTS start |
| `src/speech-text.ts` | Trims replies for speech (120-word limit) |
| `src/stdout-guard.ts`, `src/log.ts` | Keep stdout clean for MCP; logging to stderr and `logs/voice.log` |
| `src/standalone.ts`, `src/smoke.ts` | Echo mode without Claude; Kokoro-to-whisper smoke test without Discord |
| `config/darwin.json`, `config/win32.json` | Per-OS whisper binary, model, flags, port and TTS settings |

Common changes:

- **Timings:** `TIMING` in `src/config.ts`.
- **Phrases or mishearings:** `src/phrases.ts`, then `npm test`.
- **How Claude talks:** the instructions in `src/channel.ts`.
- **A different voice engine:** implement `TtsEngine` (`src/tts/engine.ts`).
- **After any change in `src/`:** run `npm run build`. Claude Code runs the compiled `dist/`, and the next session picks it up.

## Why build this instead of using an existing tool

Checked in December 2026. Several projects overlap with this one, but none combined what this needed.

| Option | What it does | Why it didn't fit |
|---|---|---|
| [Claude Code `/voice`](https://code.claude.com/docs/en/voice-dictation) | Built-in dictation: hold or tap a key and your speech is typed into the prompt | Needs the microphone on the computer running Claude Code and doesn't work in remote sessions, so it can't help from the car. Push-to-talk only; a wake word is a feature request. |
| [Papercup](https://powder-nomad.github.io/papercup/) | Discord voice bot with local faster-whisper and Kokoro. Start a call with `/pickup`, talk, pause. A Haiku "speaker" agent hands bigger jobs to sandboxed background Claude Code instances. | A pause ends your turn, and Claude Code sits behind a separate front agent instead of the session you already use. Early (v0.2). |
| [Jarvis Voice (openjarvis)](https://github.com/lancejames221b/openjarvis) | Discord voice bot with DAVE support. Sends requests through `claude -p`, uses a wake word after idle time and checks a voiceprint. | Requests go through `claude -p` rather than an ongoing interactive session. Much broader scope (calendar, email, personas). |
| [broca-machina](https://glama.ai/mcp/servers/codyslater/broca-machina) | General "ears and mouth" for Discord voice: Whisper in, Piper out, any text backend including an MCP host | A building block, not a Claude Code integration. |
| [OpenClaw discord-voice skills](https://www.skills.sh/sundial-org/awesome-openclaw-skills/discord-voice) | Voice conversations in Discord with the OpenClaw (Clawdbot) agent | A different agent, and cloud speech services by default (Whisper API, Deepgram, ElevenLabs). |

What this project combines:

1. **The same session as text.** It is a Claude Code channel, so voice and Discord text share one conversation, one project folder, the same `CLAUDE.md` and the same permission rules. Claude answers by calling a tool (`speak`), not by having its output scraped.
2. **Explicit start and end phrases.** Driving means pausing mid-thought and constant road noise, and a pause shouldn't send half a prompt. "Send it?" and saved drafts catch the edge cases.
3. **Local speech, subscription billing.** whisper.cpp and Kokoro run on this machine with no speech API to pay for, and Claude runs on the Claude Code subscription instead of an API key.
4. **Built for one driver.** Replies are short enough to follow at highway speed, details go to the log channel and to pull requests for later review, and nothing is approved by voice.

Building it also meant owning every layer: Discord voice receive, audio resampling, the state machine and the MCP channel protocol. That was part of the point.

### Ideas worth borrowing

- **Voiceprint check (Jarvis).** Useful as an extra filter on top of user-ID gating. It is not authentication, because a recording of your voice could pass.
- **Background jobs (Papercup).** Hang up and the work continues, with commands to spawn, check and list jobs. This is close to the planned "one worktree and pull request per request" step.
- **A dedicated voice activity detector (Silero VAD), used by Papercup and Jarvis.** Worth trying if Discord's silence gaps prove unreliable in the car.
