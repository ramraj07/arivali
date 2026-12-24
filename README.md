# Arivali

A small suite of backend-less web apps. Each app is plain HTML, CSS and JavaScript with no build step. API keys are entered once, stored only in this browser's local storage, and sent straight from the browser to each provider.

| App | Path | What it does |
|---|---|---|
| Home | `/` | Links to the apps and holds the shared API keys (Anthropic, OpenAI, ElevenLabs). |
| Live Commentary | `/commentary/` | Talk continuously; it records the audio, transcribes live, and runs an AI commentary feed (fact-checks, links, context) as you talk. Mobile-first and installable on iPhone. |
| Dialogue | `/dialogue/` | Two LLMs talk to each other. |
| Space Sector Defense | `/sector-defense/` | Maze-building tower defense game. No keys needed. |
| சொல்லாடல் (Tamil Wordle) | `/tamil-wordle/` | Daily Tamil word puzzle. No keys needed. |

Run locally with any static server, e.g. `python3 -m http.server`, then open `http://localhost:8000/`. The microphone needs `https` or `localhost`.

## Hosting

`.github/workflows/pages.yml` publishes the site to GitHub Pages on every push to `main` (or on demand from the Actions tab). One-time setup: in **Settings → Pages**, set **Source** to **GitHub Actions**. The site is then served at `https://<owner>.github.io/<repo>/`.

## Shared API keys

All apps read and write one localStorage entry, `arivali.keys` (`shared/keys.js`). Enter keys on the home page or in any app's settings and every app sees them. Everything is per-browser: on an iPhone, the home-screen app and Safari keep separate storage, so enter the keys inside the installed app.

## Prompt caching

Every model call in the suite is shaped so repeated context is read from cache:

- **Claude**: requests use automatic caching (top-level `cache_control`), which caches everything up to the latest message. Conversations only ever grow at the end, so each request re-reads the earlier turns from cache.
- **GPT**: OpenAI caches matching prefixes automatically; each conversation also sends a stable `prompt_cache_key` so its requests land on the same cache.
- **Dialogue**: each side's history is append-only; the cache key is per run and side. Each reply shows how many input tokens were cached.
- **Live Commentary**: each session is one growing conversation. Every pass appends the new speech as a user turn and the notes as the assistant turn, and the system prompt is fixed for the session (its date is the session's start date). Cards show input and cached tokens, and the sessions list shows the share of prompt tokens served from cache. Past about 40,000 words the conversation restarts with a trimmed recap.
- Caches expire after about 5 minutes without a hit, and are per model, so switching model or effort mid-session starts a new cache. Very short prompts (under the model's minimum cacheable length) aren't cached.

## Live Commentary

1. Open `/commentary/`, tap ⚙︎ and add an **ElevenLabs** key plus an **Anthropic** or **OpenAI** key. Pick the commentary provider and model.
2. Tap the red button and talk. The top panel shows the live transcript (scrollable; tap a timestamp to play from there once stopped). The bottom panel shows commentary, newest on top.
3. Commentary runs every *N* seconds once enough new words have come in (both adjustable), and **Comment now** forces a pass. Each pass sends the new speech to the model as the next turn of one ongoing conversation (see Prompt caching), with the provider's web search tool on, so links come from real search results. Cited sources show as chips; other search results are folded underneath.
4. Tap stop. The session is saved on the device. **Export** builds a `.zip` with the audio, `session.md` (transcript with notes inline), `transcript.md`, `commentary.md` and `session.json`. On a phone it opens the share sheet so you can save it to Files.

How it works:

- **Recording**: `MediaRecorder` (AAC/`audio/mp4` on Safari, Opus/WebM elsewhere) writes 4-second pieces into IndexedDB as you talk, so a crash or interruption keeps everything up to that point. Sessions (transcript, commentary) are stored in IndexedDB too; localStorage is too small for audio.
- **Transcription**: an AudioWorklet taps the mic, the page downsamples to 16 kHz PCM and streams it to ElevenLabs' realtime speech-to-text WebSocket (`scribe_v2_realtime` by default, `scribe_v3_live` selectable) with VAD commits. Browsers can't send auth headers on a WebSocket, so the app first mints a single-use token (`POST /v1/single-use-token/realtime_scribe`) with your key; the key itself is never put in a URL. If the socket drops it reconnects with a fresh token and buffers up to ~30 s of audio meanwhile.
- **Commentary**: `shared/llm.js` streams from the Claude Messages API (`web_search_20260318` tool, server-side refusal fallback on, adaptive thinking, effort default `low` for speed) or the OpenAI Responses API (`web_search` tool with sources included).
- **Install**: `manifest.webmanifest` plus a service worker that caches the app shell, so Safari's *Add to Home Screen* gives a full-screen app that opens offline (recording and commentary still need a connection).

### iPhone limits

- iOS suspends a web app's microphone when the screen locks, when you switch apps, or during a call. The app asks for a screen wake lock while recording so the screen stays on, marks any background gap in the transcript, and stops cleanly (keeping what was captured) if iOS ends the microphone track. There is no way for a web app to keep recording with the screen locked.
- iOS may clear site data for web apps that aren't opened for a few weeks; export anything worth keeping.
- The installed app may ask for microphone permission again on each launch.
- Audio is about 0.5 MB per minute at 64 kbps.

## Dialogue

1. Open settings (☰). For **Side A** and **Side B**, pick a provider (Anthropic or OpenAI), a model, a system prompt and the thinking options.
2. Paste your API keys (or set them on the home page) and a **starter prompt**, and choose which side receives it.
3. Press **Start**. Each reply becomes the other side's next user message, up to **Max replies**.

- **Pause** stops the in-flight request (the partial reply is discarded). **Resume** continues from the last complete reply and picks up any setting changes.
- **Clear** empties the transcript so the next Start begins a new run.
- Every run is saved in local storage (🕘 lists them; click one to reopen or continue it).
- **Download .md** exports the transcript, including thinking.

| Provider | Models | Controls |
|---|---|---|
| Anthropic | Claude Opus 5.5, Sonnet 5.5, Fable 5.1, Haiku 5.5, custom ID | Thinking (summary shown / hidden / off), effort `low`–`max`, optional server-side refusal fallback |
| OpenAI (Responses API) | GPT-6 Astra, GPT-6.1 Sol, GPT-6 Sol, GPT-6 Luna, custom ID | Reasoning effort, reasoning summary, verbosity |

## Files

- `index.html`, `suite.css`: home page and shared key settings
- `shared/keys.js`: the shared key store
- `shared/llm.js`: streaming Claude and GPT clients with web search
- `commentary/`: Live Commentary (`app.js`, `app.css`, `pcm-worklet.js`, `zip.js`, `sw.js`, `manifest.webmanifest`, `icons/`)
- `dialogue/`: the two-model dialogue app

## Space Sector Defense

A tower defense game in plain JavaScript and canvas (no build step, no WebAssembly needed: the pathing grid is a few hundred cells). Open `/sector-defense/` on a phone and add it to the home screen to play full screen.

- Enemies leave rifts on the left (and the top on Standard and up) and walk the shortest route to the station. Platforms are walls; a placement that would seal every route, or trap an enemy, is refused. Aerial enemies fly straight over.
- Six platforms with five levels each (upgrades take the platform offline for a while; sell returns 75%, or 100% before the first wave). Seven enemy types, a boss every tenth wave that inherits the trait of the wave before it, and a preview bar of upcoming waves.
- Difficulty: Easy (one entry, 30 integrity, 30 s waves), Standard (two entries; flyers escort ground waves from wave 16), Hard (15 integrity, 20 s waves, faster health growth, escorts from wave 11, twin bosses). `node`-runnable balance: `js/game.js` has no DOM, so a scripted player can run whole games headless.
- Modes: Easy, Standard, Hard; challenges (Emitters only, Fixed budget, Century, Blitz); variants (Asteroid field, Swarm). Best results are kept in localStorage.
- The game in progress autosaves to localStorage (`arivali.ssd.save`) every 2 seconds, on every build, sell or upgrade, and when the page is hidden. After a refresh it comes back paused; the menu also shows a Resume card. In-flight shots aren't saved.
- Touch: pick a platform, tap a square to preview, tap again to build. Mouse: click builds. Keys: 1-6, U, S, T, N, F, P, Esc.
- Balance check: `node sector-defense/test/balance.mjs [mode ...]` plays whole games headless with a test player (`test/brain.js`, mazes in `test/mazes.js`). It also replays a scripted core layout (Ramraj's Hard win) on two-entry modes. Targets: the general player wins Standard every time; on Hard only the core layout wins, and with little integrity left.
- Code: `js/data.js` (all numbers: platforms, enemies, modes, wave formula), `js/grid.js` (8-way Dijkstra pathing), `js/game.js` (simulation, no DOM), `js/render.js` (canvas), `js/main.js` (UI and input). `window.SSD` exposes the running game for testing.

## சொல்லாடல் (Tamil Wordle)

- Each box is one Tamil letter (akshara: அ, க, கா, க்…), so words are 3 or 4 letters, picked by the player. 6 tries.
- Scoring is Wordle's (green / yellow / grey, repeats counted properly) plus half-match corners: blue when only the consonant (மெய்) is right in that box, purple when only the vowel (உயிர்) is right. Share grids show half-matches as 🟦.
- Keyboard: consonants and vowels, plus two rows of vowel signs that relabel themselves with the consonant just typed (தா, தி, த்…). Physical Tamil keyboards work too.
- Daily word is the same for everyone (seeded order, puzzle #1 = 21 Dec 2026); practice mode gives random words. Progress and stats live in localStorage `arivali.tamilwordle`.
- Words: `js/words.js`. Answers are a hand-picked list of everyday words; accepted guesses are those plus the Tamil Virtual University word list from [open-tamil](https://github.com/Ezhil-Language-Foundation/open-tamil) (MIT). Words outside the list are allowed on a second ↵, because that list misses many common words.
- Our own word list: `/tamil-wordle/curate.html` (linked from the help) uses the shared Anthropic or OpenAI key. Claude suggests everyday words the old dictionary lacks (28 topics), then labels every candidate everyday / valid / obscure / not a word, in batches of 300 that resume after a pause. Everyday words become answers; all but "not a word" are guesses. It exports `tamil-words.json`; `node tamil-wordle/tools/build-words.mjs tamil-words.json` rewrites `js/words.js`. Changing the answer list reshuffles the daily order.
- Logic is DOM-free in `js/tamil.js`; `node tamil-wordle/test/score.test.mjs` checks it and the word lists.
