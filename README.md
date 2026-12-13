# voice-dispatcher

Talk to Claude Code from a Discord voice call. Say **"hey claude"**, speak your prompt, say **"that's all claude"**. Everything runs locally: whisper.cpp for speech-to-text, Kokoro for text-to-speech.

## Design
[ARCHITECTURE.md](ARCHITECTURE.md) has the flow diagram, what happens to one prompt from start to finish, the state machine and its timeouts, and the security model. [DECISIONS.md](DECISIONS.md) logs each choice and why.

**Why not an existing tool?** Claude Code's built-in `/voice` needs the mic on the computer running Claude Code, and the Discord voice bots that exist either put Claude behind a separate agent (Papercup), send each request through `claude -p` (Jarvis Voice), or leave the Claude Code side for you to build (broca-machina). This one joins the Claude Code session you already have open as a channel, shares it with Discord text, waits for "that's all claude" before sending, and keeps speech processing on this machine. Full comparison: [ARCHITECTURE.md](ARCHITECTURE.md#why-build-this-instead-of-using-an-existing-tool).

## Setup (macOS)
```sh
# Node 24 (fnm, no Homebrew) — already done on this Mac
# cmake for building whisper.cpp — already done
python3 -m venv .tools && .tools/bin/pip install cmake
./scripts/setup-whisper.sh      # builds whisper-server (Metal) + downloads the model
npm install
cp .env.example .env            # then fill it in
```
Windows: install Node 24, Git, CMake, VS 2022 Build Tools and the CUDA Toolkit, then run `scripts/setup-whisper.ps1`. Paths are in `config/win32.json`.

### Discord bot
1. Create an application at https://discord.com/developers/applications and add a bot. Copy its token into `DISCORD_TOKEN`. No privileged intents are needed.
2. Invite it to your server, replacing `APP_ID`: `https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot&permissions=3148800` (View Channels, Send Messages, Connect, Speak).
3. Turn on Developer Mode in Discord (Settings → Advanced). Right-click your name, the server and the log channel to copy `ALLOWED_USER_ID`, `GUILD_ID` and `LOG_CHANNEL_ID`.

## Run
```sh
npm run standalone   # checkpoint 1: no Claude, replies "You said: ..."
npm run smoke        # no Discord: Kokoro speaks test phrases, whisper hears them back
npm test             # phrase matcher, state machine, PCM
```
`ECHO_DELAY_MS=40000 npm run standalone` delays the echo so you can hear the working tick and try "hey claude" while it's working.

Logs go to stderr and `logs/voice.log`. The file gets debug detail, including connection, DAVE and per-utterance packet counts. Each prompt logs one `METRIC` line:

| field | meaning |
|---|---|
| `speech_ms` | your speech in the prompt, wake chunk to end phrase |
| `stt_total_ms` / `stt_last_ms` | whisper time across all chunks / for the chunk holding the end phrase |
| `end_to_ack_ms` | end of your speech → "On it" starts playing |
| `think_ms` | prompt dispatched → reply received (echo: ~0; Claude: its working time) |
| `tts_first_audio_ms` | Kokoro time to the first sentence of audio |
| `end_to_reply_ms` | end of your speech → reply starts playing |

## Use with Claude Code (checkpoint 2)
One-time registration, at user scope so it loads from any project folder:
```sh
npm run build
claude mcp add --scope user voice -- \
  /Users/justinrebollar/.local/share/fnm/aliases/default/bin/node \
  /Users/justinrebollar/projects/voice-dispatcher/dist/channel.js
```
Start Claude Code with the Discord text channel and this voice channel, from any project folder:
```sh
VOICE_CHANNEL=1 claude --channels plugin:discord@claude-plugins-official --dangerously-load-development-channels server:voice
```
Choose "I am using this for local development" at the prompt. Sessions started without `VOICE_CHANNEL=1` still spawn the server, but it stays inert: no bot, no models, no tools. Run only one voice session at a time, because a second one finds the whisper port taken and its `speak` reports the error.

After editing `src/`, run `npm run build`; the next Claude Code session picks it up.

### Desktop launcher
One-time install, which you can rerun after moving the repo:
```sh
./scripts/install-launcher-mac.sh                                          # macOS: ~/Desktop/Voice Dispatcher.app
powershell -ExecutionPolicy Bypass -File scripts\install-launcher-windows.ps1   # Windows: Desktop shortcut
```
Double-click the icon and pick the project folder to start Claude Code in. Return or OK reuses the last folder. The launcher rebuilds `dist/` when `src/` has changed, then runs the command above in a terminal window: Terminal on macOS, PowerShell on Windows. On first use, macOS asks to let Voice Dispatcher control Terminal. Allow it. On Windows, register the `voice` MCP server with that machine's `node` and `dist\channel.js` paths first.

## Commands
| say | when | effect |
|---|---|---|
| hey claude (hi claude, hey cloud…) | idle or working | chime, start listening; words after it start the prompt |
| that's all claude / that's it claude | capturing | "On it", send |
| cancel claude / never mind claude | any time | falling tone, drop |
| yes / no | after "Send it?" | send / drop. No answer in 10 s: saved to the log channel as an unsent draft |
| stop | while it speaks | cut the reply off |
