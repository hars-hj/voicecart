# Voice AI Shopping Assistant — Architecture

## 1. Executive Summary

The **Voice AI Shopping Assistant** is a real-time, voice-first English shopping assistant built with **Node.js, Express, TypeScript, and vanilla ES6 browser modules**.

Customers can search and discover products, compare pack sizes and unit prices, add/update/replace/remove cart items using natural phrasing, manage a live budget, set preferences or standing instructions, interrupt playback mid-sentence via two-stage barge-in, and place orders guarded by deterministic two-turn confirmation.

```mermaid
flowchart TB
    subgraph Browser ["Browser Client (Vanilla ES6 + localStorage)"]
        direction TB
        Mic["Microphone Capture<br/>(16 kHz PCM Mono)"]
        VAD["Calibrated Energy VAD<br/>(RMS + Hangover + Misfire Filter)"]
        BargeIn["Two-Stage Barge-in<br/>(Duck 20% / Stop >=350 ms)"]
        Queue["Single-Flight Turn Lock & FIFO Queue<br/>(Max 3 items, 75 s safety timer)"]
        PlayQueue["Sentence Playback Queue<br/>(Blob URL + HTML5 Audio)"]
        Store[("localStorage Persistence<br/>(vsa.deviceId, vsa.conversation,<br/>vsa.profile, vsa.settings)")]
    end

    subgraph Server ["Express Backend (Stateless TypeScript)"]
        direction TB
        MiscEP["GET /health, /api/config, /api/test-sse"]
        TurnEP["POST /api/turn<br/>(Multipart WAV or JSON, 3 MB cap)"]
        STT["STT Adapter<br/>(Sarvam saaras:v4, mode: transcribe, en-IN)"]
        Orch["Orchestrator & Prompt Builder<br/>(system_prompt_en.txt + CURRENT_STATE)"]
        LLM["LLM Tool Loop<br/>(ScaleMax / Sarvam / Gemini / Mock, max 6 steps)"]
        Tools["Tool Registry (14 Tools) & Guards<br/>(Catalog, Cart, Budget, Two-Turn Order Guard)"]
        SpeechPrep["Speech Normalizer & Sentence Splitter"]
        TTS["Concurrent TTS Synthesis<br/>(Sarvam bulbul:v3, en-IN)"]
        SSE["SSE Writer<br/>(transcript, status, tool, products, state, sentence, done)"]
    end

    Mic --> VAD --> BargeIn --> Queue
    Queue -->|POST /api/turn| TurnEP
    TurnEP --> STT --> Orch --> LLM
    LLM <--> Tools
    LLM --> SpeechPrep --> TTS --> SSE
    SSE -->|SSE stream| PlayQueue
    SSE -->|state event| Store
```

---

## 2. Core Architectural Principles

1. **Stateless Server, Client-Held State**: The server holds no session state in memory or a database. The browser persists `ShoppingState`, up to the last `20` conversation messages, customer profile, and settings in `localStorage` and sends them on every `POST /api/turn`.
2. **English-Only Voice Pipeline**: Audio goes straight from browser 16 kHz mono WAV capture to English STT (`saaras:v4`, `mode: 'transcribe'`, `language_code: 'en-IN'`), English LLM reasoning (`config/system_prompt_en.txt`), and English TTS (`en-IN`), with no translation step.
3. **Deterministic Server-Side Guardrails**: Catalog pricing, stock checks, pack/fractional rules, over-budget blocking, and two-turn order confirmation (cart MD5 hash + `confirmation_turn_index`) are enforced in TypeScript server code, never left to prompt compliance alone.
4. **Ordered SSE Streaming (`state` Before Audio)**: `POST /api/turn` always emits the complete `state` event before any `sentence` audio clip so the client never misses state mutations on interruption or stream errors.
5. **Single-Flight Turn Serialization**: Only one turn executes at a time (`turnInFlight`), and queued user actions (`turnQueue`, max 3) wait until both the SSE stream completes and queued audio finishes playing (`onQueueEmpty`) before dispatching.

---

## 3. End-to-End Turn Lifecycle

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Browser as Browser Client
    participant Server as Express Server
    participant STT as Sarvam STT
    participant LLM as LLM Adapter
    participant Tools as Tool Registry
    participant TTS as Sarvam TTS

    User->>Browser: Speaks utterance or submits text
    Browser->>Browser: VAD detects speech end / checks >=250 ms speech
    Browser->>Server: POST /api/turn (audio WAV or text, state, messages, profile, settings)
    opt Voice Input
        Server->>STT: Transcribe (saaras:v4, en-IN, transcribe)
        STT-->>Server: Transcript (>=2 letters check)
    end
    Server-->>Browser: SSE event: transcript
    Server->>Server: Recompute state & build prompt with CURRENT_STATE
    Server->>LLM: Stream completion with 14 tool schemas
    loop Tool Execution Loop (max 6 model calls)
        LLM-->>Server: Tool call(s)
        Server->>Tools: Execute against catalog & state
        Tools-->>Server: Structured JSON result
        Server-->>Browser: SSE event: status / tool / products
        Server->>LLM: Append tool response & continue
    end
    opt Auto-Discovery Fallback (0 tools executed on product inquiry)
        Server->>Tools: Catalog search & emit products (kind: search)
    end
    LLM-->>Server: Final assistant reply
    Server->>Server: Normalize text & split sentences
    Server-->>Browser: SSE event: state (cart, total, order_event, total_sentences)
    Browser->>Browser: Update cart UI & save state to localStorage
    par Concurrent TTS Synthesis
        Server->>TTS: Synthesize sentence 0..N (en-IN)
    end
    loop Sequential Audio Emission
        Server-->>Browser: SSE event: sentence (index, audio_b64)
        Browser->>Browser: Play WAV via Blob URL queue
    end
    Server-->>Browser: SSE event: done (metrics)
    Browser->>Browser: Playback drains -> release turn lock -> run next queued turn
```

---

## 4. API & SSE Contract

### Endpoints
- `GET /health`: Returns `200 {"ok":true}`.
- `GET /api/config`: Returns client runtime defaults:
  - `slowTimerMs` (`25000`)
  - `vad` thresholds from `config/config.json`
  - `voiceDefaults` (`speakerEn`, `pace`)
  - `fixedPhrases` (`/audio/greeting_en.wav`, `/audio/didnt_catch_en.wav`, `/audio/error_en.wav`, `/audio/slow_en.wav`)
- `GET /api/test-sse`: Emits periodic SSE ping events for streaming/proxy verification.
- `POST /api/turn`: Accepts `multipart/form-data` (`audio` field + JSON `payload`, 3 MB upload limit) or `application/json`. Disconnection is tracked on `res.on('close')` rather than `req.on('close')`.

### SSE Event Sequence on `POST /api/turn`
1. `transcript`: `{ turn_id, text }` (recognised speech or trimmed text input).
2. `status`: Stage indicator (`searching`, `updating_cart`, `recommending`, `confirming`, `ordering`, `speaking`, etc.).
3. `tool`: Executed tool telemetry (`name`, `args`, `ok`, `ms`, `summary`).
4. `products`: `{ kind: 'search' | 'complementary' | 'clear', items }` to refresh or clear UI product cards.
5. `state`: `{ turn_id, state, cart_lines, cart_total, order_event?, assistant_text, total_sentences }` — **guaranteed to emit before any `sentence` audio**.
6. `sentence`: `{ index, text, normalized_text, language: 'en', mime: 'audio/wav', audio_b64, ms_tts }` (synthesized concurrently, emitted in strict index order).
7. `done`: `{ turn_id, assistant_text, metrics: { stt_ms, llm_calls, tts_first_ms, total_ms }, warnings }`.
8. `error`: `{ code, recoverable, spoken_key?, message? }` (e.g., `empty_transcript` triggers `didnt_catch_en.wav`).

---

## 5. Subsystems

### 5.1 Frontend (`static/`)
No bundler or client build step; served directly as ES6 modules:
- **Audio & Calibrated Energy VAD (`static/js/audio.js`)**:
  - Captures `16 kHz` mono PCM (`AudioContext` + WAV encoder) with echo cancellation, noise suppression, and auto-gain control.
  - Startup noise calibration (~1.5 s) adapts `speechThreshold` and `bargeinThreshold` to ambient noise.
  - Default `VAD_CONFIG` parameters: `endSilenceMs: 1100`, `prerollMs: 400`, `negativeSpeechThreshold: 0.3`, `minSpeechMs: 250`, `maxUtteranceS: 25`. Segments under 250 ms of active speech frames are discarded locally.
  - **Two-Stage Barge-in**: Initial speech energy above `bargeinThreshold` ducks playback volume to `0.2`; sustained speech for `>= 350 ms` stops playback and triggers a turn; brief noise restores full volume without losing context.
- **Turn Coordinator (`static/js/main.js`)**:
  - Maintains `turnInFlight` lock, `turnSeqMap` / `latestValidTurnSeq` stale-event filtering, `turnQueue` (max 3 queued turns across voice, text, and product-card clicks), 25 s slow-turn clip timer (`slowTimer`), and 75 s safety timeout (`turnSafetyTimer`).
  - When a turn is interrupted via barge-in, assistant conversation history is truncated to the sentences actually heard and `{ heard_sentences, total_sentences }` is sent on the next request.
- **Playback (`static/js/playback.js`)**:
  - Converts base64 WAV audio to `Blob` URLs (`URL.createObjectURL`) and revokes them after playback or cancellation to avoid HTML5 data-URI stalls.
- **State, UI & Telemetry (`static/js/store.js`, `ui.js`, `settings.js`, `api.js`, `debug.js`)**:
  - `localStorage` keys: `vsa.deviceId`, `vsa.conversation`, `vsa.profile`, `vsa.settings`.
  - Settings modal exposes TTS pace and VAD sensitivity controls plus session data clear.
  - Debug drawer shows live VAD energy, `CURRENT_STATE` JSON, tool execution telemetry, stage latencies, and one-click JSON log export (audio and API secrets excluded).

### 5.2 Backend Pipeline & Adapters (`src/`)
- **Orchestrator (`src/core/orchestrator.ts`)**:
  - Calls `recomputeState()`, runs STT if `audioBuffer` is present (rejecting transcripts with fewer than 2 letters as `empty_transcript`), constructs the turn prompt, slices conversation history to the last 20 messages (2000-char per-message cap), runs `runToolLoop`, applies auto-discovery fallback when a product inquiry triggers zero tools, splits/normalizes speech, emits `state`, and synthesizes sentence audio concurrently with a single retry on TTS failure.
- **Prompt Builder (`src/core/prompt.ts`)**:
  - Loads [config/system_prompt_en.txt](file:///c:/projects/voice%20shopping%20agent/config/system_prompt_en.txt) and appends `CURRENT_STATE: <compact JSON>` containing cart lines/total, budget/remaining budget, preferences, instructions, `last_shown`, `pending_order`, `last_cart_action`, compact profile, and optional `interruption_note`.
- **LLM Tool Loop (`src/core/llmLoop.ts`)**:
  - Caps turns at `maxCallsPerTurn` (`6`).
  - Detects leaked tool syntax (`<tool_call>`, `default_api:*`, etc.) in final text and performs one corrective re-prompt before returning text to TTS normalization.
- **Adapters (`src/adapters/`)**:
  - **LLM (`src/adapters/llm/`)**:
    - `ScaleMaxLLMAdapter` (`scalemax`, `gpt-6.1-terra`, `gemini-3.8-flash`): OpenAI Chat Completions SSE streaming (`/chat/completions`) with parallel tool calling (`SCALEMAX_*` variables can also point to OpenAI, Groq, OpenRouter, Ollama, or other OpenAI-compatible endpoints).
    - `SarvamLLMAdapter` (`sarvam_105b_conv`, `sarvam_105b_base`): Sarvam chat completions (`sarvam-105b-conversations` default). Default profile in [config/config.json](file:///c:/projects/voice%20shopping%20agent/config/config.json).
    - `GeminiLLMAdapter`: Direct Gemini `streamGenerateContent` SSE adapter (used when Gemini profile is selected without `SCALEMAX_APIKEY`).
    - `MockLLMAdapter`: Deterministic offline adapter for tests.
  - **STT (`src/adapters/stt/`)**: `SarvamSTTAdapter` (`saaras:v4`, `mode: 'transcribe'`, `language_code: 'en-IN'`) and `MockSTTAdapter`.
  - **TTS (`src/adapters/tts/`)**: `SarvamTTSAdapter` (`bulbul:v3`, `en-IN`, default speaker `ishita`, pace `1.0`) and `MockTTSAdapter`.
- **Speech Preparation (`src/speech/`)**:
  - `normalize.ts`: Unicode NFC cleanup, strips markdown/emojis/leaked tool tags, and expands `₹` (`1 rupee` / `<amount> rupees`).
  - `sentences.ts`: Splits on `. ? !` while protecting abbreviations, decimals, and numbered lists.

### 5.3 Catalog, Tools & Guardrails (`src/tools/`)
- **Catalog (`data/catalog.json`, `src/tools/catalog.ts`, `src/util/text.ts`, `src/tools/taxonomy.ts`)**:
  - 120 English products across Groceries, Personal Care & Household, Electronics & Accessories, and Gifts; benchmark items `P001`–`P029` preserved with zero organic tags.
  - Search combines exact/alias matching, Unicode NFC cleanup (`normalizeText`), Sorensen-Dice character n-gram fuzzy matching (`src/util/text.ts`), umbrella category mapping (`taxonomy.ts`), and in-stock sibling recommendations when an item is out of stock.
- **14 Registered Tools (`src/tools/registry.ts`)**:
  - Discovery & info: `search_products`, `recommend_complementary`, `compare_products`, `view_cart`
  - Cart mutations: `add_to_cart`, `add_items` (multi-item with transcript quantity/unit cross-checking in `src/tools/cart.ts`), `update_quantity`, `remove_from_cart`, `replace_cart_item`
  - State & checkout: `set_budget`, `save_preference`, `save_instruction`, `request_order_confirmation`, `place_order`
- **Deterministic Guards (`src/tools/guards.ts`, `src/tools/cart.ts`)**:
  - **Fractional Quantity Rule**: Decimal quantities are permitted only for items marked `fractional: true` (plus weight/volume unit parsing in `add_items`) and rejected for discrete packaged counts.
  - **Budget Guard**: Projected cart totals exceeding `state.budget` return `status: 'over_budget'` unless explicitly approved (`confirm_over_budget: true`).
  - **Order Confirmation Guard & Pending-Order Refresh**: `request_order_confirmation` stores an MD5 `cart_hash` of sorted cart lines and `confirmation_turn_index`. Any subsequent cart mutation clears or invalidates confirmation (`recomputeState` recomputes totals/hashes deterministically), and `place_order` succeeds only when the cart is non-empty, `cart_hash` matches, and `state.turn_index > pending_order.confirmation_turn_index`.

---

## 6. Repository Structure

```text
├── config/
│   ├── config.json               # Runtime defaults (LLM, STT, TTS, VAD, history, limits)
│   └── system_prompt_en.txt      # English voice assistant system prompt
├── data/
│   └── catalog.json              # 120 validated English products (P001–P029 preserved)
├── docs/
│   ├── LOCAL_SETUP.md            # Local setup, OpenAI-compatible provider config, troubleshooting
│   └── demo_guide.md             # Spoken evaluation script
├── eval/                         # Python text-only LLM benchmark harness & pytest suite
├── scripts/                      # Catalog builder, fixed WAV generator, CLI turn replay & benchmarks
├── src/
│   ├── adapters/                 # llm/, stt/, tts/ provider & mock adapters
│   ├── api/                      # Express routes (/health, /api/config, /api/test-sse, /api/turn)
│   ├── core/                     # orchestrator.ts, prompt.ts, llmLoop.ts, state.ts
│   ├── speech/                   # normalize.ts, sentences.ts
│   ├── tools/                    # catalog.ts, taxonomy.ts, cart.ts, guards.ts, registry.ts
│   ├── util/                     # text.ts (Unicode NFC & n-gram similarity)
│   ├── config.ts
│   ├── server.ts
│   └── types.ts
├── static/
│   ├── audio/                    # Pre-rendered English fixed WAVs (greeting, didnt_catch, error, slow)
│   ├── js/                       # api.js, audio.js, debug.js, main.js, playback.js, settings.js, store.js, ui.js
│   ├── index.html
│   └── styles.css
└── tests/
    ├── scenarios/                # Python E2E scenario runner & unit tests
    └── unit/                     # 35 Vitest unit & integration test files (166 tests)
```
