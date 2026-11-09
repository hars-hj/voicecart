# Voice AI Shopping Assistant

> A production-ready, mobile-first Voice AI Shopping Assistant with natural Telugu, English, and Codemix conversational voice intelligence, real-time cart and budget tracking, two-stage barge-in interruption, and strict server-side order safety guards.

[![Node.js Version](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/typescript-5.7.3-blue.svg)](https://www.typescriptlang.org/)
[![Vitest](https://img.shields.io/badge/tests-205%20passed-success.svg)](https://vitest.dev/)
[![Deployment](https://img.shields.io/badge/deploy-Render-46E3B7.svg)](https://render.com/)

📚 **Submission Documents**:
- 🏛️ **[Technical Architecture Document](docs/ARCHITECTURE.md)** (System design, Mermaid diagrams, subsystem deep dives, latency benchmarks)
- 🚀 **[Local Setup & Quickstart Guide](docs/LOCAL_SETUP.md)** (Prerequisites, installation, environment variables, offline mode, browser testing)

---

## Table of Contents
1. [Submission Deliverables](#submission-deliverables)
2. [Overview & Capabilities](#overview--capabilities)
3. [Architecture & Pipeline](#architecture--pipeline)
4. [Key Engineering Decisions](#key-engineering-decisions)
5. [Catalog & Safety Invariants](#catalog--safety-invariants)
6. [Local Setup & Quickstart](#local-setup--quickstart)
7. [Testing & Verification](#testing--verification)
8. [Deployment (Render)](#deployment-render)
9. [Observability & Debug Drawer](#observability--debug-drawer)
10. [Repository Structure](#repository-structure)

---

## Submission Deliverables
- **Live Deployment URL**: `https://voice-shopping-assistant.onrender.com` (Render Free Plan)
- **Technical Architecture Document**: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Local Setup & Quickstart Guide**: [`docs/LOCAL_SETUP.md`](docs/LOCAL_SETUP.md)
- **Demonstration Script & Guide**: [`docs/demo_guide.md`](docs/demo_guide.md)

---

## Overview & Capabilities

The Voice AI Shopping Assistant allows customers to discover products, compare options, edit their shopping cart, manage budgets, and place orders through spoken dialogue in **Telugu**, **English**, or natural **Codemix** (mixed Telugu and English).

### Key Features
- **Natural Codemix Voice Interaction**: Full conversational voice pipeline powered by Sarvam AI speech models (`saaras:v4` STT in `codemix` mode and `bulbul:v4-flash` TTS) and Sarvam 105B Conversations LLM (`sarvam-2-105b-conversations`), with fallback support for Google Gemini (`gemini-2.5-flash` / `gemini-3.7-flash`).
- **Zero-Unconfirmed-Orders Safety Guard**: Orders cannot be placed accidentally or hallucinated by model prompts. Requires a formal two-phase confirmation (`request_order_confirmation` snapshot followed by explicit user confirmation in a subsequent turn).
- **Pending-Order Refresh**: Modifying the cart mid-confirmation automatically invalidates the confirmation snapshot, re-calculates the hash, updates totals, and mandates renewed confirmation.
- **Strict Budget Tracking & Over-Budget Prompting**: Tracks remaining budgets in real-time. Adding an item that exceeds the budget triggers an audible warning and requires explicit customer approval.
- **Two-Stage Barge-In Interruption**:
  - Initial voice activity immediately ducks assistant playback volume to 20%.
  - Sustained speech (>= 350 ms) stops playback, clears the queue, and truncates the conversation history to only the sentences the user actually heard.
  - Background noise or false interruptions automatically resume unplayed audio without dropping context.
- **Telugu Linguistic Intelligence**: Handles Unicode NFC normalization, Telugu digit conversion (`౦-౯` to `0-9`), morphological inflection stripping (e.g., `కందిపప్పే` -> `కందిపప్పు`), and character n-gram fuzzy matching for colloquial product aliases.
- **Mobile-First & Resilient**: Works on desktop and mobile browsers; resilient to cold starts and page reloads via client-held state; includes a text-input fallback if the microphone is unavailable.

---

## Architecture & Pipeline

The system uses a cascaded architecture designed for low latency, stateless horizontal scaling, and complete resilience against server restarts:

```
[ Browser Client ]
  │  Audio Recording (16 kHz Float32 PCM) + Energy VAD
  │  POST /api/turn (multipart audio or JSON payload)
  ▼
[ Node.js / Express Backend ]
  │
  ├── 1. Speech-to-Text (STT) ────► Sarvam saaras:v4 (Codemix Mode)
  │                                  (Extracts verbatim user utterance)
  │
  ├── 2. Language Classifier ──────► Script-ratio classifier (te, en, mixed)
  │
  ├── 3. Dynamic Prompt Builder ───► Injects CURRENT_STATE JSON, Profile & Truncated History
  │
  ├── 4. Tool Execution Loop ──────► Executes catalog search, cart edits & guards
  │                                  (Capped at 6 model calls per turn; tool-syntax leak retry)
  │
  ├── 5. Safety Guards ────────────► Budget guard & Pending-order refresh guard
  │
  ├── 6. State Recomputation ──────► Deterministic cart totals & MD5 hash calculation
  │
  ├── 7. Server-Sent Events (SSE) ─► Streams: transcript, status, tool, products, state
  │                                  (Crucial: complete state emitted BEFORE any audio)
  │
  ├── 8. Sentence Splitter ────────► Splits text on punctuation (. ? ! ।); protects decimals
  │
  ├── 9. Speech Normalizer ────────► ₹457.50 -> 457.50 రూపాయలు; strips markdown & emoji
  │
  └── 10. Text-to-Speech (TTS) ────► Concurrent synthesis via Sarvam bulbul:v4-flash
                                     (Streams sentence audio events sequentially to client)
  ▼
[ Browser Playback Queue ]
  │  Plays sentence WAV audio in order
  │  Two-stage interruption: duck volume on onset, stop on sustained speech
  └── Renders real-time cart, product cards & budget progress bar
```

### Server-Sent Events (SSE) Streaming Order
The backend enforces a deterministic event order over `POST /api/turn`:
1. `transcript`: Recognized user text.
2. `status`: Stage indicators (`searching`, `updating_cart`, `speaking`).
3. `tool`: Executed tool name, input arguments, and result status.
4. `products`: Structured product cards for client UI display.
5. `state`: Complete updated `ShoppingState` (cart, budget, preferences, hash). **Guaranteed to arrive before any sentence audio.**
6. `sentence`: Individual normalized sentences with base64 WAV audio clips.
7. `done`: Final metrics (turn duration, STT ms, LLM calls and ms, TTS first-sentence latency).

---

## Key Engineering Decisions

| Decision | Implementation | Rationale |
|:---|:---|:---|
| **D1: Cascaded Pipeline** | Browser VAD -> STT -> LLM with tools -> sentence-level TTS. | Maximum modularity; allows independent provider tuning and headless unit testing with mock adapters. |
| **D2: Codemix Language** | Telugu in Telugu script, English in Latin script. No translation pivot. | Eliminates translation latency and preserves natural Indian English/Telugu grocery terminology. |
| **D3: Client-Held State** | Browser owns and re-submits `ShoppingState` and last 20 messages on each turn. | Zero server-side session stickiness. Tolerates free-tier server restarts and page refreshes without data loss. |
| **D4: Order Guard & Refresh** | Server enforces two-turn confirmation; mid-confirmation cart edits re-snapshot and block `place_order`. | Eliminates accidental order placement and hallucinated orders. |
| **D5: Two-Stage Interruption** | Duck to 20% on speech onset; stop at 350 ms; resume on false barge-in noise. | Eliminates self-interruption from speaker echo while maintaining responsive interruption. |
| **D6: Normalization** | Deterministic regex expansion of currency and abbreviations before TTS. | Prevents synthetic voice from spelling out symbols (e.g. "rupee symbol four hundred"). |
| **D7: Fast First Sentence** | Sentences synthesized concurrently; first sentence streamed as soon as ready. | Lowers perceived voice response latency to ~1.2s. |

---

## Catalog & Safety Invariants

- **120 Curated Products**: Located in [`data/catalog.json`](file:///c:/projects/voice%20shopping%20agent/data/catalog.json) across 4 categories: *Groceries*, *Personal Care & Household*, *Electronics & Accessories*, and *Gifts*.
- **Preservation Invariant**: Catalog items `P001` through `P029` are preserved with 100% field fidelity from the evaluation benchmark.
- **Zero Organic Tags**: Confirmed 0 products with `organic` tags or attributes across the entire catalog.
- **Fractional Rule**: Fractional quantities (e.g., `0.5 kg`, `1.5 kg`) are strictly permitted only for loose produce and bulk staples (e.g., loose onions, loose potatoes, loose jaggery). Packaged items (e.g., packaged atta, biscuits, bottles) reject fractional quantities.
- **Out-of-Stock Fallback**: When a searched item is out of stock, search results surface nearest-price in-stock alternatives from the exact same subcategory.

---

## Local Setup & Quickstart

### Prerequisites
- **Node.js**: `>= 20.0.0`
- **npm**: `>= 10.0.0`
- **Python**: `>= 3.10` (required only for running the scenario evaluation suite)
- **Sarvam AI API Key**: Get one at [sarvam.ai](https://www.sarvam.ai/)

### 1. Clone & Install
```bash
git clone https://github.com/your-username/voice-shopping-assistant.git
cd voice-shopping-assistant
npm install
```

### 2. Environment Configuration
Copy the template and fill in your API credentials:
```bash
cp .env.example .env
```
Edit `.env`:
```env
SARVAM_API_KEY=your_sarvam_api_key_here
PORT=8000
LLM_PROFILE=sarvam_105b_conv
```

### 3. Generate Fixed Audio Clips (First time only)
Generate the 8 pre-rendered cache audio clips (`greeting`, `didnt_catch`, `error`, `slow` in English & Telugu):
```bash
npm run build
npx tsx scripts/makeFixedAudio.ts
```

### 4. Start Development Server
```bash
npm run dev
```
Open `http://localhost:8000` in Google Chrome or Safari.

### 5. Production Build & Start
```bash
npm run build
npm start
```

---

## Testing & Verification

### 1. Automated Vitest Suite (105 Tests)
Runs 24 unit and integration test suites covering catalog search, cart operations, guards, prompt construction, sentence splitting, normalization, language classification, interruption logic, and multi-turn scenarios:
```bash
npm test
```

### 2. Python Scenario Runner Logic Tests
Verifies the SSE parser, `ShoppingState` converter, and tool syntax leak checker:
```bash
python tests/scenarios/test_runner_logic.py
```

### 3. End-to-End Scenario Suite
Executes the evaluation scenario suite (`TC1-TC10`, `TL1-TL5`, `TP1-TP3`) against a running server:
```bash
# Terminal 1: Run server
npm start

# Terminal 2: Run scenarios
python tests/scenarios/run.py --url http://localhost:8000 --tests tests/scenarios/data/tests_extended.yaml
```

### 4. Command-Line Audio Replay Tool
Test end-to-end turn processing from the terminal using text or WAV audio:
```bash
npx tsx scripts/replayTurn.ts --text "ఒక కిలో కందిపప్పు వేయండి"
```

---

## Deployment (Render)

The application is pre-configured for automated deployment to the **Render** free tier via [`render.yaml`](file:///c:/projects/voice%20shopping%20agent/render.yaml).

### Deploy Instructions
1. Push your repository to GitHub.
2. In the Render Dashboard, select **New + -> Blueprint** and connect your repository.
3. Configure environment variables in the Render settings:
   - `SARVAM_API_KEY`: Your live Sarvam API key.
   - `LLM_PROFILE`: `sarvam_105b_conv`
   - `NODE_VERSION`: `22`
4. The service deploys with:
   - **Build Command**: `npm ci && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/health`
   - **Region**: Singapore (`sin`)

### Mitigating Free-Tier Spin-Downs
- **Client Wake-Up Screen**: The web client checks `GET /health` with automatic retries on startup and displays an informative wake-up screen while the server un-idles.
- **Client-Held State**: A server restart mid-session never drops conversation history or cart items, because the browser re-submits state on every turn.
- **Uptime Monitoring**: Set up an external ping (e.g. UptimeRobot, BetterStack) to hit `https://<your-app>.onrender.com/health` every 10 minutes to keep the container warm during evaluation.

---

## Observability & Debug Drawer

Click the **`🛠️ Debug`** button (or press `Escape`) to toggle the built-in telemetry drawer:

- **Live State Viewer**: Formatted JSON representation of active `ShoppingState` (cart, budget, preferences, hash, turn index).
- **Stage Latency Breakdowns**:
  - `STT`: Speech-to-text transcription latency.
  - `LLM`: Total LLM time, per-call durations, and tool execution counts.
  - `First Sentence TTS`: Time from user speech completion to first audio playback.
  - `Total Turn`: End-to-end turnaround time.
- **Executed Tool Log**: Chronological list of tool invocations with argument values, status badges, and output messages.
- **Speech Normalization Telemetry**: Compares displayed assistant text with normalized spoken text.
- **VAD Energy Telemetry**: Real-time microphone RMS level, ambient noise floor, and speech/barge-in threshold meters.
- **Download Session Log**: Exports a sanitized JSON file containing turn histories, state snapshots, tool logs, and timing metrics (**strictly audited to omit raw audio and API secrets**).

---

## Evaluation Traceability

| Requirement | Implementation Detail | Location in Codebase |
|:---|:---|:---|
| **Spoken Codemix Conversational Flow** | `saaras:v4` STT + `sarvam-2-105b-conversations` + `bulbul:v4-flash` TTS | [`src/adapters/`](file:///c:/projects/voice%20shopping%20agent/src/adapters/) |
| **Catalog Search & Inflections** | Unicode NFC, Telugu digit converter, morphological stemmer, Sorensen-Dice similarity | [`src/util/telugu.ts`](file:///c:/projects/voice%20shopping%20agent/src/util/telugu.ts), [`src/tools/catalog.ts`](file:///c:/projects/voice%20shopping%20agent/src/tools/catalog.ts) |
| **Budget Enforcement** | Real-time budget tracking; requires explicit user approval before exceeding budget | [`src/tools/guards.ts`](file:///c:/projects/voice%20shopping%20agent/src/tools/guards.ts) |
| **Order Safety & Refresh** | Two-turn order placement; cart edit during confirmation resets hash and requires re-confirmation | [`src/tools/guards.ts`](file:///c:/projects/voice%20shopping%20agent/src/tools/guards.ts), [`src/tools/cart.ts`](file:///c:/projects/voice%20shopping%20agent/src/tools/cart.ts) |
| **Two-Stage Interruption** | Dynamic volume ducking (20%), sustained barge-in cutoff (350 ms), history truncation | [`static/js/playback.js`](file:///c:/projects/voice%20shopping%20agent/static/js/playback.js), [`static/js/audio.js`](file:///c:/projects/voice%20shopping%20agent/static/js/audio.js) |
| **Speech Normalization** | Currency expansion (`₹` -> `రూపాయలు`/`rupees`), markdown stripper, abbreviation protector | [`src/speech/normalize.ts`](file:///c:/projects/voice%20shopping%20agent/src/speech/normalize.ts) |
| **Stateless Resilience** | Client-held state in `localStorage` resubmitted each turn; survives page reloads | [`static/js/store.js`](file:///c:/projects/voice%20shopping%20agent/static/js/store.js) |
| **Observability** | Structured JSON logging; real-time in-app debug drawer; sanitized session log download | [`static/js/debug.js`](file:///c:/projects/voice%20shopping%20agent/static/js/debug.js) |

*For a full unscripted spoken evaluation script, see [`docs/demo_guide.md`](file:///c:/projects/voice%20shopping%20agent/docs/demo_guide.md).*

---

## Repository Structure

```
├── config/                     # Configuration JSON and base system prompts
│   ├── config.json             # Runtime configuration defaults
│   ├── system_prompt_codemix.txt # Codemix instructions
│   └── system_prompt_en.txt    # English instructions
├── data/                       # Catalog database
│   └── catalog.json            # 120 validated products (P001–P029 preserved)
├── docs/                       # Documentation and evaluation guides
│   └── demo_guide.md           # Spoken demo script and evaluator walkthrough
├── scripts/                    # Developer tooling & utilities
│   ├── makeCatalog.ts          # Catalog generator and validator
│   ├── makeFixedAudio.ts       # Audio cache clip pre-renderer
│   ├── replayTurn.ts           # CLI turn replay utility
│   └── runServer.ts            # Standalone server launcher
├── src/                        # Node.js & TypeScript backend source
│   ├── adapters/               # Provider adapters with mocks
│   │   ├── llm/                # Sarvam 105B, Gemini, Mock LLM adapters
│   │   ├── stt/                # Sarvam Saaras STT and Mock adapters
│   │   └── tts/                # Sarvam Bulbul TTS and Mock adapters
│   ├── api/                    # Express routing
│   │   ├── misc.ts             # Health check & config endpoints
│   │   └── turn.ts             # POST /api/turn SSE streaming endpoint
│   ├── core/                   # Core conversational logic
│   │   ├── language.ts         # Script-ratio language classifier
│   │   ├── llmLoop.ts          # Multi-step tool loop & leak detection
│   │   ├── orchestrator.ts     # End-to-end turn orchestrator
│   │   ├── prompt.ts           # Dynamic prompt & state builder
│   │   └── state.ts            # State sanitization & recomputation
│   ├── speech/                 # Audio text preparation
│   │   ├── normalize.ts        # Currency and speech text cleaner
│   │   └── sentences.ts        # Sentence boundary segmenter
│   ├── tools/                  # Tool implementations & guards
│   │   ├── cart.ts             # Cart add, update, remove, compare
│   │   ├── catalog.ts          # Fuzzy search & alternative discovery
│   │   ├── guards.ts           # Budget guard & order confirmation refresh
│   │   └── registry.ts         # Tool schemas & dispatcher
│   ├── util/                   # Linguistic utilities
│   │   └── telugu.ts           # Unicode NFC, Telugu digits & stemmer
│   ├── config.ts               # Environment configuration loader
│   ├── server.ts               # Express server factory
│   └── types.ts                # TypeScript data interfaces
├── static/                     # Mobile-first frontend assets
│   ├── audio/                  # Pre-rendered fixed audio clips (.wav)
│   ├── js/                     # Modular client-side JavaScript
│   │   ├── api.js              # Resilient SSE stream reader
│   │   ├── audio.js            # Mic capture, 16kHz resampling, VAD & WAV
│   │   ├── debug.js            # Telemetry drawer & session log export
│   │   ├── main.js             # Application lifecycle orchestrator
│   │   ├── playback.js         # Audio playback queue & interruption
│   │   ├── settings.js         # Runtime tuning settings modal
│   │   ├── store.js            # LocalStorage persistence manager
│   │   └── ui.js               # Reactive DOM rendering & product cards
│   ├── index.html              # Main single-page application
│   └── styles.css              # Responsive styles & animations
├── tests/                      # Automated test suites
│   ├── scenarios/              # Milestone 6 scenario runner & tests
│   │   ├── data/               # Extended test scenarios (TP1–TP3)
│   │   ├── run.py              # Python scenario test runner
│   │   └── test_runner_logic.py # Runner logic unit tests
│   └── unit/                   # 24 Vitest unit & integration test files
├── .env.example                # Environment configuration template
├── package.json                # Project dependencies and npm scripts
├── render.yaml                 # Render Blueprint deployment configuration
└── tsconfig.json               # TypeScript compiler options
```

---

## License
MIT License. Created for the Voice AI Shopping Assistant project.
