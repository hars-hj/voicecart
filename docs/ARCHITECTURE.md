# Voice AI Shopping Assistant — Technical Architecture Document

## 1. Executive Summary

The **Voice AI Shopping Assistant** is a real-time, voice-first multimodal shopping agent built with **Node.js, TypeScript, and modern browser standards**. It enables natural, fluid shopping interactions in **Telugu**, **English**, and **Telugu-English Codemix**.

The assistant handles end-to-end e-commerce workflows: discovering products, comparing alternatives, adjusting quantities, tracking real-time budgets, navigating out-of-stock items, handling dietary preferences, and placing orders only after explicit two-turn confirmation.

```mermaid
flowchart TB
    subgraph Browser ["Client: Browser (Stateless UI & Storage)"]
        direction TB
        Mic["Microphone Capture<br/>(16 kHz PCM Mono)"]
        VAD["Dual-Threshold VAD<br/>(Silero / Energy)"]
        BargeIn["Two-Stage Barge-in<br/>(Duck 20% / Stop >=350ms)"]
        Queue["Turn Lock & FIFO Queue<br/>(Max 3 items, Dictate All)"]
        PlayQueue["Sentence Playback Queue<br/>(Blob URL Cache)"]
        Store[("Client Storage<br/>(vsa.conversation, vsa.profile)")]
    end

    subgraph Server ["Server: Node.js + Express + TypeScript (Stateless)"]
        direction TB
        TurnEP["POST /api/turn<br/>(Multipart Audio / JSON)"]
        STT["STT Adapter<br/>(Sarvam Saaras v4)"]
        TransIn["Input Translation<br/>(Sarvam Mayura v1)"]
        Orch["Orchestrator & Prompt Builder<br/>(CURRENT_STATE Injection)"]
        LLM["LLM Loop (Max 6 calls)<br/>(ScaleMax GPT-6.1 / Gemini / Sarvam)"]
        Tools["Tool Registry & Guards<br/>(Catalog, Cart, Budget, Order)"]
        TransOut["Output Translation<br/>(Sarvam Mayura v1)"]
        TTS["TTS Normalizer & Synthesis<br/>(Sarvam Bulbul v3/v4)"]
        SSE["SSE Stream Writer<br/>(transcript, state, sentence, done)"]
    end

    Mic --> VAD --> BargeIn --> Queue
    Queue -->|POST /api/turn| TurnEP
    TurnEP --> STT --> TransIn --> Orch --> LLM
    LLM <--> Tools
    LLM --> TransOut --> TTS --> SSE
    SSE -->|SSE Stream| PlayQueue
    SSE -->|state event| Store
```

---

## 2. Core Architectural Principles

1. **Stateless Server, Client-Held State**: The backend maintains **zero server-side session memory**. The client browser stores conversation history, profile preferences, and cart state in `localStorage` and transmits them with every turn. This ensures horizontal scalability, zero database bottlenecks, and instantaneous recovery across server restarts or cold starts.
2. **Server-Side Safety Invariants**: Business rules (stock availability, pricing from catalog, budget constraints, and order confirmation guards) are strictly enforced in deterministic server code—**never delegated solely to LLM prompt adherence**.
3. **Dual Multilingual Architectures**:
   - **English Pivot (`en_pivot`)**: Customer speech is transcribed and translated directly to English by Sarvam Saaras STT (`mode: 'translate'`) with 0 extra latency. The LLM prompt, history, and tool execution operate entirely in English. The assistant reply is translated back to natural spoken Telugu via Sarvam Mayura (`mayura:v1`) before TTS synthesis.
   - **Direct Codemix (`codemix`)**: Speech is transcribed in codemix mode (Telugu in Telugu script, English in Latin script). A multilingual LLM (Sarvam 105B or Gemini Flash) reasons directly in Telugu and English.
4. **Resilient Streaming Playback**: The server emits a structured `state` event *before* any audio clips. Audio is synthesized per sentence and streamed via Server-Sent Events (SSE) into an ordered client-side playback queue (`SentencePlaybackQueue`).
5. **Deterministic Turn Serialization & Queued Dictation**: A single-turn-in-flight lock holds queued user actions (text, chip clicks, or speech) until the active turn has finished dictating its response out loud, ensuring no spoken answers are skipped or talk over each other.

---

## 3. End-to-End Turn Lifecycle

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Browser as Browser Client
    participant Server as Express Backend
    participant STT as Sarvam STT
    participant LLM as ScaleMax / LLM
    participant Tools as Tool Registry
    participant Trans as Sarvam Mayura
    participant TTS as Sarvam Bulbul

    User->>Browser: Speaks or types query
    Browser->>Browser: VAD detects speech end / buffers WAV
    Browser->>Server: POST /api/turn (WAV / text, state, messages, profile)
    Server->>STT: Transcribe (saaras:v4)
    STT-->>Server: Transcript + language hint
    Server-->>Browser: SSE event: transcript
    alt Telugu Typed Input in en_pivot mode
        Server->>Trans: Translate Telugu to English
        Trans-->>Server: English text
    end
    Server->>Server: Build dynamic prompt with CURRENT_STATE
    Server->>LLM: Stream chat completion with tool definitions
    loop LLM Tool Execution (max 6 steps)
        LLM-->>Server: Tool call (e.g. search_catalog, add_to_cart)
        Server->>Tools: Execute tool against catalog & state
        Tools-->>Server: Tool result
        Server-->>Browser: SSE event: tool / products
        Server->>LLM: Feed tool result back to model
    end
    LLM-->>Server: Final assistant text
    alt en_pivot mode (User spoke/typed Telugu)
        Server->>Trans: Translate English reply to spoken Telugu
        Trans-->>Server: Natural Telugu script
    end
    Server-->>Browser: SSE event: state (cart, total, assistant_text)
    Browser->>Browser: Update UI cart & save state to localStorage
    par Concurrent TTS Synthesis
        Server->>TTS: Synthesize sentence 0
        Server->>TTS: Synthesize sentence 1
    end
    Server-->>Browser: SSE event: sentence 0 (audio_b64)
    Browser->>Browser: Start playing sentence 0
    Server-->>Browser: SSE event: sentence 1 (audio_b64)
    Browser->>Browser: Enqueue sentence 1
    Server-->>Browser: SSE event: done (metrics)
    User->>Browser: Listens to spoken dictation
    Browser->>Browser: Sentence 1 ends -> onQueueEmpty
    Browser->>Browser: Release turn lock & process next queued item
```

---

## 4. Subsystem Architectures

### 4.1 Frontend Coordinator & Audio Pipeline (`static/`)

The frontend is a vanilla ES6 module application served directly by Node.js with zero client-side build steps:

- **Audio Capture (`static/js/audio.js`)**:
  - `navigator.mediaDevices.getUserMedia` with echo cancellation, noise suppression, and auto gain control enabled.
  - Captures 16 kHz, 16-bit mono PCM audio.
  - Energy-based VAD with ambient noise calibration at startup (~1.5 s noise-floor measurement).
  - Pre-speech padding (~400 ms) and silence redemption window (1100 ms) to prevent cutoffs during natural pauses.
  - Misfire rejection: any audio segment with `< 250 ms` of active speech is discarded locally without hitting the server.
- **Two-Stage Barge-in Interruption**:
  1. *Stage 1 (Onset)*: On initial energy detection above threshold, assistant audio ducks to 20% volume. If sound subsides (< 350 ms), volume is seamlessly restored.
  2. *Stage 2 (Sustained Speech)*: Sustained speech $\ge 350\text{ ms}$ immediately stops audio playback, records heard sentence count, truncates stored assistant history to what was actually heard, and starts a new turn.
- **Ordered Playback Queue (`static/js/playback.js`)**:
  - Uses native HTML5 `Audio` elements converted to Blob URLs (`URL.createObjectURL`) to prevent browser URI parser memory leaks and stalls.
  - Sentence audio clips are played back-to-back with zero audible gaps.
- **Turn Locking & Queued Turn Intake (`static/js/main.js`)**:
  - `turnInFlight` lock prevents concurrent SSE stream collisions.
  - If user enters text, clicks a product card, or speaks while a turn is in flight, the action is buffered into a FIFO `turnQueue` (max 3 items).
  - The lock is maintained until **sentence audio playback has finished** (`onQueueEmpty` after `done` event), ensuring every queued turn's LLM response is dictated back completely without being skipped or talked over.

### 4.2 Backend Pipeline & Adapters (`src/`)

- **Stateless Router (`src/api/turn.ts`)**:
  - Accepts `multipart/form-data` (audio blob + JSON metadata) or pure `application/json`.
  - Sets streaming headers (`Content-Type: text/event-stream`, `X-Accel-Buffering: no`, `Cache-Control: no-cache`).
- **Adapter Layer (`src/adapters/`)**:
  - Every external provider is decoupled behind an adapter interface with a mock counterpart for offline testing:
    - `LLMAdapter` (`src/adapters/llm/`): ScaleMax (`ScaleMaxLLMAdapter` for `gpt-6.1-terra` and `gemini-3.8-flash`), Sarvam (`SarvamLLMAdapter` for `sarvam-2-105b-conversations`), Gemini (`GeminiLLMAdapter`), and Mock (`MockLLMAdapter`).
    - `STTAdapter` (`src/adapters/stt/`): Sarvam Saaras v4 (`SarvamSTTAdapter`) supporting `codemix` and `translate` modes, plus `MockSTTAdapter`.
    - `TTSAdapter` (`src/adapters/tts/`): Sarvam Bulbul (`SarvamTTSAdapter`) supporting v3 and v4 conversational voices, plus `MockTTSAdapter`.
    - `TranslationAdapter` (`src/adapters/translation/`): Sarvam Mayura v1 (`SarvamTranslationAdapter`) and `MockTranslationAdapter`.

---

## 5. Catalog, Cart & Business Guardrails

### 5.1 Catalog Search & Telugu Morphological Normalization
- **Catalog Dataset**: Exactly 120 products in `data/catalog.json` spanning Groceries, Personal Care & Household, and Electronics & Accessories.
- **Telugu Linguistic Engine (`src/util/telugu.ts`)**:
  - Strips case endings and morphological inflections (e.g. `కందిపప్పే` $\rightarrow$ `కందిపప్పు`, `నూనెని` $\rightarrow$ `నూనె`).
  - Converts Telugu numerals (`౦-౯` $\rightarrow$ `0-9`).
  - N-gram character dice coefficient for typo tolerance (e.g., matching colloquial spellings).
- **Out-of-Stock Transparency**: If a customer queries an out-of-stock product, the system surfaces it with an out-of-stock badge and automatically presents in-stock sibling alternatives in the same subcategory.

### 5.2 Swap-Proof Quantity & Unit Parsing (`add_items`)
- Parses customer transcript for explicit numbers and words (`"one"`, `"half a"`, `"rendu"`).
- Compares model-extracted quantities against transcript numbers to eliminate model hallucination or swapped numbers between adjacent items.
- Enforces unit constraints (fractional quantities like 1.5 kg allowed only for loose produce/grains, rejected for packaged items).

### 5.3 Deterministic Order & Budget Guards (`src/tools/guards.ts`)
- **Budget Guard**:
  - Compares projected cart total against user's set budget.
  - Adding an item that exceeds budget triggers an over-budget status (`status: 'over_budget'`), requiring explicit customer confirmation (`confirm_over_budget: true`) before modifying the cart.
- **Zero-Unconfirmed-Orders Guard**:
  - Calling `place_order` requires a pre-existing `pending_order` object containing a cryptographic MD5 hash of the cart contents and the turn index when confirmation was requested.
  - Order succeeds **only** if:
    1. Cart is non-empty.
    2. Current cart hash matches `pending_order.cart_hash`.
    3. Turn index is strictly greater than `pending_order.confirmation_turn_index` (enforces two-turn dialogue confirmation).
- **Pending-Order Refresh**:
  - If the customer modifies the cart (adds/removes items) after requesting confirmation, the pending order snapshot is automatically invalidated and refreshed with the new hash, mandating that the assistant request confirmation again.

---

## 6. Architecture Comparison & Benchmarks

| Metric / Dimension | Native Codemix (`codemix`) | English Pivot (`en_pivot`) |
| :--- | :--- | :--- |
| **STT Mode** | `saaras:v4` (`mode: codemix`) | `saaras:v4` (`mode: translate`) |
| **STT Latency** | ~1.2 s | ~1.2 s (0 extra cost/latency) |
| **LLM Model** | Sarvam 105B Conversations | ScaleMax GPT-6.1-terra / Gemini 3.8 |
| **LLM Tool Reasoning** | Modest arithmetic hallucinations on substitutions | Zero math hallucination, 100% accurate substitutions |
| **Output Translation** | None (direct Telugu generation) | Sarvam Mayura v1 (`en-IN` $\rightarrow$ `te-IN`, ~1.8 s) |
| **TTS Model** | Sarvam Bulbul v3/v4 (`kavitha_te_conversation`) | Sarvam Bulbul v3/v4 (`kavitha_te_conversation`) |
| **Total Turn Latency** | ~4.5 s – 6.5 s | ~6.5 s – 12.0 s (depending on model) |
| **Recommended Use** | Real-time low-latency voice turns | Zero-hallucination arithmetic & complex cart actions |

---

## 7. Observability & Telemetry

- **Debug Drawer**: Collapsible client HUD displaying:
  - Live VAD audio energy & thresholds
  - Structured `CURRENT_STATE` snapshot
  - Per-turn tool call telemetry (names, args, return statuses)
  - Latency breakdown per stage (STT ms, LLM iterations, TTS synthesis ms, total turn ms)
- **Session Log Export**: One-click download of the complete conversation history with structured state snapshots, tool results, and timing metrics (with audio strictly excluded for privacy).
