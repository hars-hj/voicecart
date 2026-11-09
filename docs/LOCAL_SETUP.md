# Local Setup & Quickstart Guide

This guide walks you through setting up, configuring, and running the **Voice AI Shopping Assistant** on your local development machine.

---

## 1. Prerequisites

Before getting started, ensure you have the following installed on your system:

- **Node.js**: Version **`20.0.0`** or higher (Node 20 or Node 22 LTS recommended). Verify with:
  ```bash
  node -v
  ```
- **npm** (bundled with Node.js) or **pnpm**:
  ```bash
  npm -v
  ```
- **Git**:
  ```bash
  git --version
  ```
- **Microphone**: A working built-in or external microphone for voice interactions.
- **Web Browser**: Google Chrome, Microsoft Edge, Mozilla Firefox, or Safari with microphone access allowed.

---

## 2. Clone the Repository

Clone the project repository to your local machine and navigate into the project directory:

```bash
git clone https://github.com/your-username/voice-shopping-agent.git
cd "voice shopping agent"
```

If you are working on a specific branch (e.g. `english-only-LLm`):
```bash
git checkout english-only-LLm
```

---

## 3. Configure Environment Variables

Create a local `.env` configuration file by copying the provided example:

### On Windows (PowerShell):
```powershell
Copy-Item .env.example .env
```

### On macOS / Linux:
```bash
cp .env.example .env
```

Open `.env` in your text editor and configure the required API keys and settings:

```dotenv
# Server & Runtime Configuration
PORT=8000
NODE_ENV=development
LOG_LEVEL=INFO

# -------------------------------------------------------------
# 1. Sarvam AI (Speech-to-Text & Text-to-Speech)
# Get your API key from https://dashboard.sarvam.ai/
# -------------------------------------------------------------
SARVAM_API_KEY=your_sarvam_api_key_here

# -------------------------------------------------------------
# 2. ScaleMax / OpenAI-Compatible LLM Gateway
# -------------------------------------------------------------
SCALEMAX_APIKEY=your_scalemax_key_here
SCALEMAX_APIKEY_gptmodels=your_scalemax_gpt_key_here
SCALEMAX_BASE_URL=https://api.scalemax.pro/v1
SCALEMAX_MODEL=gemini-3.8-flash

# -------------------------------------------------------------
# 3. Active Architecture & LLM Profile
# -------------------------------------------------------------
# ARCHITECTURE_MODE options:
#   - en_pivot: English Pivot (Saaras STT translate mode -> English LLM -> Mayura translate -> Telugu TTS)
#   - codemix:  Native Codemix (Saaras STT codemix mode -> Multilingual LLM -> Telugu TTS)
ARCHITECTURE_MODE=en_pivot

# LLM_PROFILE options:
#   - gpt-6.1-terra:      ScaleMax GPT-6.1 Terra (Highest accuracy, zero math hallucination)
#   - gemini-3.8-flash:   ScaleMax Gemini 3.8 Flash (Fast multi-step tool reasoning)
#   - sarvam_105b_conv:   Sarvam 105B Conversations (Native Indic conversational LLM)
#   - mock:               Offline mock mode (runs full test suite with 0 API keys)
LLM_PROFILE=gpt-6.1-terra

LLM_TEMPERATURE=0.0
LLM_MAX_CALLS_PER_TURN=6
LLM_TIMEOUT_S=60

# -------------------------------------------------------------
# 4. Speech & Audio Tuning
# -------------------------------------------------------------
STT_PROVIDER=sarvam
STT_MODE=codemix
STT_TIMEOUT_S=10

TTS_PROVIDER=sarvam
TTS_MODEL=bulbul:v3
TTS_SPEAKER_TE=ishita
TTS_SPEAKER_EN=ishita
TTS_PACE=1.0
TTS_TIMEOUT_S=8

# -------------------------------------------------------------
# 5. Rate Limits & Concurrency
# -------------------------------------------------------------
TURNS_PER_MINUTE_PER_IP=60
OUTBOUND_CONCURRENCY=6
```

> [!TIP]
> **Running 100% Offline without API Keys**:
> You can test the application completely offline without any API keys by setting:
> ```dotenv
> LLM_PROFILE=mock
> STT_PROVIDER=mock
> TTS_PROVIDER=mock
> ```

---

### Using Any OpenAI-Compatible Provider (OpenAI, Groq, OpenRouter, Ollama)

The primary LLM adapter in this project (`ScaleMaxLLMAdapter`) is built directly against the **standard OpenAI Chat Completions streaming specification** (`/chat/completions` with SSE tool calling).

Even though the environment variable names retain the `SCALEMAX_*` prefix, you can treat them as a **general OpenAI-compatible provider adapter**.

> [!NOTE]
> **Fixed Environment Variable Names**:
> The configuration loader in server code explicitly reads from `SCALEMAX_APIKEY`, `SCALEMAX_BASE_URL`, and `SCALEMAX_MODEL`.
> When switching to third-party providers (Official OpenAI, Groq, OpenRouter, etc.), **supply that provider's credentials into these existing `SCALEMAX_*` variable names**.

To use another provider, set `LLM_PROFILE=scalemax` and configure the base URL and API key:

#### 1. Official OpenAI (GPT-4o, GPT-4o-mini)
```dotenv
LLM_PROFILE=scalemax
SCALEMAX_BASE_URL=https://api.openai.com/v1
SCALEMAX_APIKEY=sk-proj-your-openai-api-key-here
SCALEMAX_MODEL=gpt-4o
```

#### 2. Groq (Ultra-fast Llama inference)
```dotenv
LLM_PROFILE=scalemax
SCALEMAX_BASE_URL=https://api.groq.com/openai/v1
SCALEMAX_APIKEY=gsk_your-groq-api-key-here
SCALEMAX_MODEL=llama-3.3-70b-versatile
```

#### 3. OpenRouter (Access to Claude, Llama 3.3, Mistral, etc.)
```dotenv
LLM_PROFILE=scalemax
SCALEMAX_BASE_URL=https://openrouter.ai/api/v1
SCALEMAX_APIKEY=sk-or-v1-your-openrouter-key-here
SCALEMAX_MODEL=meta-llama/llama-3.3-70b-instruct
```

#### 4. Local Ollama or vLLM (Self-hosted models)
```dotenv
LLM_PROFILE=scalemax
SCALEMAX_BASE_URL=http://localhost:11434/v1
SCALEMAX_APIKEY=ollama
SCALEMAX_MODEL=llama3.1
```

---

## 4. Install Dependencies

Install all project dependencies:

```bash
npm install
```

---

## 5. Build the Project

Compile the TypeScript source code into the `dist/` directory:

```bash
npm run build
```

This invokes the TypeScript compiler (`tsc`) using the strict settings in `tsconfig.json`. Ensure compilation finishes with zero errors.

---

## 6. Run the Automated Test Suite

Verify that all subsystems, adapters, guards, catalog tools, and lifecycle coordinators pass their assertions:

```bash
npm test
```

### Expected Output:
```
 Test Files  39 passed (39)
      Tests  205 passed (205)
```

To run a specific test suite (e.g. cart tools, English pivot pipeline, or queued turn dictation):
```bash
# Test English Pivot Pipeline
npx vitest run tests/unit/englishPivotPipeline.test.ts

# Test Queued Message Dictation
npx vitest run tests/unit/queuedTurnDictation.test.ts

# Test Cart & Quantity Rules
npx vitest run tests/unit/cartQuantity.test.ts
```

---

## 7. Start the Local Server

You can run the server in either **Development mode** (with auto-reload) or **Production mode**:

### Development Mode (with hot-reload):
```bash
npm run dev
```

### Production Mode:
```bash
npm run build
npm start
```

Once started, the terminal will show:
```
[Server] Voice Shopping Assistant server running on http://localhost:8000
[Server] Environment: development | Mode: en_pivot | Profile: gpt-6.1-terra
```

---

## 8. Browser Walkthrough & Verification

1. Open your browser and navigate to:
   ```
   http://localhost:8000
   ```
2. **Wake-up & Service Check**:
   - The app automatically performs a `/health` ping.
   - When the server is confirmed online, the green **"Start"** button is enabled.
3. **Initialize Audio & Microphone**:
   - Click **"Start"**.
   - Your browser will display a permission prompt for microphone access. Click **"Allow"**.
   - The assistant performs a ~1.5 s ambient noise calibration and plays the initial spoken greeting:
     *"Welcome to the voice shopping assistant. What would you like to buy today?"* (or Telugu equivalent).
4. **Try a Voice Turn**:
   - Speak naturally into your microphone:
     - *English*: *"Add 1 kg of Nandini milk and 2 packets of bread."*
     - *Telugu*: *"ఒక కిలో నందిని పాలు మరియు రెండు బ్రెడ్ ప్యాకెట్లు కావాలి."*
   - Watch the status indicator change to **"Thinking..."**.
   - The cart updates in real time with line items and total pricing.
   - The assistant speaks back the confirmation.
5. **Try Text Input Fallback**:
   - Type in the text box at the bottom (e.g., *"Show me cooking oil"* or *"నా కార్ట్ చూపించు"*) and press **Enter** or click **"Send"**.
6. **Test Queued Message Dictation**:
   - Speak or type a command: *"Add 1 kg of sugar"*.
   - While the model is processing (or while it begins speaking its response), immediately type or click another item: *"Also add tea powder"*.
   - **Notice**: The assistant finishes dictating the sugar response completely, and then immediately executes and dictates the tea response. No audio is skipped or cut off!
7. **Test Two-Stage Barge-in (Interruption)**:
   - While the assistant is actively speaking, speak into your microphone: *"Wait, cancel that!"*.
   - On your first vocal sound, the assistant's volume ducks to 20%.
   - On sustained speech ($\ge 350\text{ ms}$), the assistant halts speech immediately, listens to your instruction, and updates the state.
8. **Inspect the Debug Drawer**:
   - Click the **"Debug"** toggle at the bottom-right of the screen to open the diagnostic drawer.
   - Inspect live VAD audio levels, active thresholds, `CURRENT_STATE` JSON, tool call durations, and per-stage latency (STT, LLM TTFT, TTS).
   - Click **"Download Session Log"** to export the structured turn history for analysis.

---

## 9. Troubleshooting & FAQ

### Q1: The browser shows "Could not start microphone: Permission denied"
- **Solution**: Click the lock/tune icon on the left side of your browser's address bar (`http://localhost:8000`) and ensure **Microphone** is set to **"Allow"**. Reload the page.

### Q2: Audio does not play after clicking Start ("Autoplay blocked")
- **Solution**: Modern browsers require a user interaction (gesture) before playing media. Always click the large **"Start"** button to activate the HTML5 Web Audio context. If prompted with *"Tap to enable sound"*, click anywhere on the page.

### Q3: Port 8000 is already in use (`EADDRINUSE`)
- **Solution**: Change the port in your `.env` file:
  ```dotenv
  PORT=8080
  ```
  Then restart with `npm start` and open `http://localhost:8080`.

### Q4: Sarvam or ScaleMax API returns HTTP 401 / 403
- **Solution**:
  - Verify your API keys in `.env` without extra quotes or spaces.
  - For ScaleMax GPT models (`gpt-6.1-terra`), ensure `SCALEMAX_APIKEY_gptmodels` is populated with a key that has GPT model access.
  - To test without external APIs, set `LLM_PROFILE=mock` in `.env`.

### Q5: Model responses are taking longer than 20 seconds
- **Solution**: High-reasoning models with 14 tool definitions can take ~10–18 seconds on cold requests. The slow phrase timer is configured for **25 seconds** and the safety timer is set to **75 seconds** to ensure turns complete without timing out.
