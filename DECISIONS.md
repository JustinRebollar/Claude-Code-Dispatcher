# Decisions

Short log of choices and why. Newest at the bottom.

## Setup
- **Node 24 LTS via fnm, installed with `--force-no-brew`.** No Homebrew on this Mac and you wanted to be asked before Homebrew installs. fnm is user-level and has a Windows equivalent (winget). Node 24 satisfies `@discordjs/voice`'s `>=22.12`.
- **cmake from pip into `.tools/` (gitignored venv).** Needed only to build whisper.cpp. No sudo, no Homebrew, removable by deleting the folder.
- **whisper.cpp pinned to v1.9.6, built from source** by `scripts/setup-whisper.sh` (Metal) / `.ps1` (CUDA). Its server keeps the model loaded between requests.
- **Whisper model: large-v3-turbo q5_0.** Measured about 230 ms per short chunk on the M5 Pro with Metal, with clean transcripts of "Hey Claude", "That is all Claude", "Never mind Claude".
- **npm's blocked install scripts are left blocked.** npm 11 skips package install scripts by default. Everything still works: `@discordjs/opus` ships a Node 24 prebuild, onnxruntime-node ships its macOS binary, and esbuild's binary comes from its platform package. Checked by loading each one.

## Audio
- **No ffmpeg.** `@discordjs/opus` decodes received Opus and encodes our raw PCM. Resampling is plain TypeScript (`src/audio/pcm.ts`): 48k stereo → 16k mono for whisper, Kokoro's 24k mono → 48k stereo for Discord.
- **Chunking uses Discord's per-user `AfterSilence` 800 ms, not a custom VAD.** Discord clients stop sending packets during silence, so the end of a receive stream is the end of an utterance. Chunks under 300 ms are dropped as noise.
- **Whisper hallucination filter.** On near-silence whisper returns things like "you" or "Thank you." (seen in the smoke test). These and `[BLANK_AUDIO]`-style tags are discarded before the state machine sees them.
- **Whisper prompt "Hey Claude."** biases spelling toward "Claude". The smoke test confirmed silence and noise do not turn into a false wake phrase.
- **Tones are synthesized in code** (`src/audio/tones.ts`): no asset files, nothing to ship per OS.
- **Player `maxMissedFrames: 250`.** The library default (5 frames = 100 ms) would stop playback on any TTS underflow.
- **TTS is started eagerly** (`src/audio/eager.ts`) so synthesis runs while "On it" is still playing.

## TTS
- **`TtsEngine` interface** (`warmup`, `synthesize` → stream of 48k stereo PCM, `dispose`). Kokoro is one implementation; swap engines by writing another.
- **Kokoro fp32, not q8.** Measured on the M5 Pro: fp32 first audio 180–380 ms vs q8 570–1030 ms. q8 is smaller but slower on CPU. `TTS_DTYPE` overrides it.
- **kokoro-js 1.2.1 bug worked around.** `stream(string)` never closes its internal sentence splitter, so it hangs forever. We build a `TextSplitterStream`, push the text and close it ourselves.
- **Fixed phrases pre-rendered at startup**: "On it.", "Send it?", "Sent.", "Dropped.", "Saved as a draft." (about 0.9 s total).

## Flow
- **`src/flow.ts` is a pure state machine** (events in, effects out, injected clock) so every timeout and phrase path is unit-tested without Discord or audio.
- **States:** idle, listening, capturing, confirming (the "Send it?" question), working, speaking. "confirming" is an extra state the spec implies.
- **Phrase matching on word tokens** with an explicit list of "Claude" mishearings plus edit distance ≤ 1. The prompt is cut from the original text, so it keeps punctuation and casing.
- **Timers pause while you are talking.** The 10 s / 20 s / 10 s timers clear on speech start and re-arm on speech end, so a long sentence never times out mid-word.
- **During "Send it?"**: yes/no/cancel/end phrase are answers; three or more other words mean you kept talking, so it goes back to capturing; anything shorter is ignored. "No, send it" counts as neither.
- **2-minute cap** triggers "Send it?" rather than silently sending or dropping.
- **"Hey claude" still works while working.** The tick pauses; a reply that arrives while you are talking is queued and spoken when you finish.
- **"Cancel claude" while working** stops the tick and goes idle. Claude keeps running; a late reply is still spoken.
- **"Stop" while speaking** cuts the audio but keeps any other prompt pending. "Cancel claude" while speaking also drops what is queued.
- **Playback-done events carry a per-reply sequence number**, because a progress line and the final answer share a chat_id.

## Process
- **stdout is reserved for MCP.** `src/stdout-guard.ts` is imported first and routes every `console.*` call to the logger (stderr + `logs/voice.log`). Verified: a full start/stop writes 0 bytes to stdout.
- **`.env` is resolved from the repo root, not the cwd**, with Node's built-in `process.loadEnvFile` (no dotenv). Claude Code will start the server from whatever project folder you are in.
- **OS-specific commands live in `config/darwin.json` and `config/win32.json`** (whisper binary, model, flags, port, TTS dtype/device).
- **Models load before Discord login**, so the bot never joins a call it cannot serve.
- **No `process.exit()` on shutdown.** onnxruntime-node aborts with "mutex lock failed" on a hard exit; letting the event loop drain exits cleanly. A 5 s fallback forces exit if something hangs.
- **Sender gating by user ID in the receiver**, before decoding: other users' audio is never subscribed to.

## Checkpoint 2: channel server
- **Server name `voice`**, so Claude Code tags events `source="voice"` and the tool shows up as `mcp__voice__speak`. Meta also carries `source: "voice"` as specified; the value matches the server name, so there is no conflict.
- **Registered at user scope with absolute paths** (`claude mcp add --scope user voice -- <fnm default node> <repo>/dist/channel.js`). `server:voice` in `--dangerously-load-development-channels` resolves user-scope servers: verified in Claude Code 2.1.346's debug log ("Channel notifications registered").
- **Gated by `VOICE_CHANNEL=1` in the launching shell.** A user-scope server is spawned by every Claude Code session. Without the gate, every `claude` anywhere would load the models, log the bot in and join your call. Without the variable the server is inert: no tools, about 300 ms to start, exits with the session. The variable is not read from `.env` on purpose.
- **No `MCP_PROTOCOL_NEGOTIATION`.** That variable is read by Claude Code and changes the handshake for every server. Our SDK (1.32.2) tops out at protocol 2025-11-25, so Claude Code classes it "legacy" and registers it as a channel (confirmed in the debug log). Revisit if the SDK is upgraded to one that speaks 2026-07-28.
- **Compiled `dist/`, not tsx.** Claude Code starts the server with the cwd of whatever project you are in; a tsx loader resolved from cwd would fail there. Run `npm run build` after changing `src/`.
- **MCP connects first, the bot starts in the background**, so the handshake never waits on models or Discord login (about 2 s). A `speak` call during startup waits for it; if startup failed, `speak` returns the error.
- **`speak(chat_id, text, progress?)`.** The `progress` flag is an addition: a progress line keeps the working tick going, the final reply stops it. The tool returns once playback starts (or says it was queued because you are talking), with a 20 s fallback so Claude is never blocked on audio.
- **Length guard: 120 words.** Longer text is cut at a sentence boundary for speech, the full text goes to the log channel, and the tool result tells Claude to keep it short. The instructions ask for about 40 words.
- **No permission relay over voice.** Anyone who can be heard in the call could approve tool use, and a spoken "yes" cannot authenticate you. Approvals stay in the terminal (or the Discord text channel, which gates by user ID).
- **stderr is warn-and-up in channel mode.** Claude Code files every stderr line from a server under `[ERROR]` in its debug log; `logs/voice.log` still gets everything.

## Build vs. reuse
- **Built custom instead of adopting Claude Code's `/voice` or an existing Discord voice bot** (Papercup, Jarvis Voice, broca-machina, OpenClaw discord-voice). None of them joins the Claude Code session you already have open as a channel, ends a prompt on a spoken phrase instead of a pause, and keeps speech on this machine on the subscription. Comparison and ideas worth borrowing: [ARCHITECTURE.md](ARCHITECTURE.md#why-build-this-instead-of-using-an-existing-tool).
