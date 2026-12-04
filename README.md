# Mochi for the web

A voice-first 3D character for the web. The visitor presses once and talks;
Mochi, a small plush spirit with long ears and a sprout, listens, answers with a
lip-synced mouth, changes expression, looks around, and can be interrupted at
any time. No push-to-talk. Vietnamese first,
English on par.

It runs on the public [Voice API](https://docs.assistantcore.com/en/developers/voice-api)
(`/v1/voice`) in standard mode with `server_vad` turn detection: server VAD,
streaming ASR, LLM, and TTS.
The native iOS app with the same character is
[character-ios](https://github.com/assistant-core/character-ios); it uses this
server as its broker.

## Demo

[![Mochi on the web: watch the demo on YouTube](docs/demo.jpg)](https://youtu.be/EcSFVd88MyY)

The conversation is in Vietnamese. The same character on iPhone: [YouTube Short](https://youtube.com/shorts/3l6oxL4hhp8).

## Run locally

Requires Node 24 or newer and a running Assistant Core API.

1. Create a developer API key with the `voice:connect` scope (Admin > Developers).
2. Add `http://localhost:3040` to the assistant's allowed voice origins.
3. Configure and start:

```bash
cp .env.example .env
```

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:3040. The conversation uses the assistant's configured
language; `?lang=en` only switches the interface text. `?mode=realtime` uses
the speech-to-speech provider (no emotion events there).

| Variable | Meaning |
| :--- | :--- |
| `ASSISTANTCORE_API_URL` | Public API base URL, the same one browsers reach: the voice socket opens on its host, and the page's CSP allows only that host. Must be `https` in production. |
| `ASSISTANTCORE_API_KEY` | Developer key with `voice:connect`. Stays on the server. |
| `PORT` | Listen port, default `3040`. |
| `TRUST_PROXY` | `1` behind a proxy that appends `X-Forwarded-For`. |
| `SESSIONS_PER_MINUTE`, `SESSIONS_PER_HOUR` | Per-IP session limits, default 6 and 40. |

## Deploy

The production server uses only Node built-ins, so the image ships `server/` and
the built `dist/`:

```bash
docker build -t character-web .
```

```bash
docker run -p 3040:3040 -e ASSISTANTCORE_API_URL=https://api.example.com -e ASSISTANTCORE_API_KEY=... character-web
```

Without Docker: `npm ci && npm run build && npm start`. Add the public origin to
the assistant's allowed voice origins. The page needs HTTPS for microphone access.

## How it works

```
browser                                   broker (server/)              Assistant Core
  press  ── POST /api/session ──────────▶  origin check, rate limit ──▶ POST /v1/voice/sessions
         ◀── single-use token ───────────  (API key never leaves)
  mic 16 kHz PCM ─── WebSocket /v1/voice ─────────────────────────────▶ VAD → ASR → LLM → TTS
  speaker + face ◀── 24 kHz PCM, transcript, response.emotion ───────
```

- **Broker** (`server/`): mints session tokens with the server-held key. Same-origin
  check for browsers (native clients send no `Origin` and get the same limits),
  per-IP limits, an HttpOnly visitor cookie for `external_user_id`, CSP and static
  files.
- **Audio** (`src/audio/`): an AudioWorklet filters and resamples the mic to 16 kHz
  in 40 ms frames. Output plays on the AudioContext clock with an adaptive jitter
  lead.
- **Barge-in** (`src/audio/echo-gate.ts`): while the character speaks, the mic sends
  silence unless it is clearly louder than the learned echo of the playback. When
  it opens, playback ducks; the server's `input_audio.speech_started` confirms the
  interruption and the client flushes the reply.
- **Lip sync** (`src/lipsync/`): language-independent and audio-driven. Each 10 ms
  frame gets LPC formants (F1/F2), voicing, and high-frequency energy, mapped to
  mouth openness, spread, and teeth with speaker adaptation, then sampled at the
  moment the audio is heard.
- **Character** (`src/character/`): a procedural three.js creature, no assets.
  The face is painted by a shader in angular coordinates on the head (eyes with
  iris gradient, glints and a bumped glass dome, lids, lashes, brows, nose,
  mouth, blush, tears), so it stays crisp at any size. Fur uses wrapped diffuse
  with a warm subsurface tint, sheen, fresnel fuzz and a fine grain. Ears curl
  along their length and, like the arms and sprout, run on springs for
  follow-through. The behavior layer adds blinks, saccades, gaze toward the
  pointer, gaze aversion while thinking, nods and paw gestures on stressed
  syllables, ear twitches, a greeting wave and a giggle when poked. The
  backdrop, floating motes and light rig follow the light or dark theme.
- **Emotion**: the session asks for `emotion: true`; each reply starts with
  `response.emotion`, and the face blends into one of 20 expressions. Keyword cues
  in the captions cover replies without one.

## Test

```bash
npm run typecheck
```

```bash
npm test
```

## License

[MIT](LICENSE)
