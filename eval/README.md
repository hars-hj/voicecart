# Text-Only LLM Evaluation Harness for Voice Shopping Assistant

A rigorous, modular, text-only evaluation harness to compare candidate LLMs (`gemini_37_low`, `sarvam_105b_conv`, and optional `sarvam_105b_base`) for an English + Telugu voice shopping assistant.

Speech-to-text (STT) and text-to-speech (TTS) are completely out of scope: the LLM receives plain English text (already transcribed/translated) and replies in English text. The harness tests identical conversations across candidates with identical tools, prompts, injected state, and assertions, and outputs correctness, style adherence, and latency metrics.

---

## Directory Structure

```text
eval/
├── README.md                 # Documentation and user guide
├── requirements.txt          # Python dependencies
├── .env.example              # Environment variables template
├── .env                      # Active API keys and model overrides
├── probe.py                  # Live capability probe CLI
├── run_eval.py               # Multi-turn eval runner CLI
├── chat.py                   # Interactive REPL chat CLI
├── report.py                 # HTML & blind review CSV report generator
├── config/
│   ├── models.yaml           # Candidate model profiles & hyperparams
│   └── system_prompt.txt     # Shared voice shopping system prompt
├── data/
│   ├── catalog.json          # 29 grocery items (P001-P029)
│   └── tests.yaml            # 10 test case definitions (TC1-TC10)
├── src/
│   ├── catalog.py            # Alias-aware catalog search and unit rates
│   ├── state.py              # ShoppingState tracking & CURRENT_STATE JSON
│   ├── tools.py              # 11 neutral tool definitions & execution engine
│   ├── assertions.py         # Hard, soft voice style, and human review evaluator
│   ├── engine.py             # Conversation turn loop, metrics, and state injection
│   └── adapters/
│       ├── __init__.py       # Adapter factory (get_adapter)
│       ├── base.py           # BaseLLMAdapter & StreamEvent definitions
│       ├── gemini.py         # Google Gemini adapter (google-genai SDK, thinking: LOW)
│       ├── sarvam.py         # Sarvam AI adapter (SSE streaming, native & json_tools)
│       └── mock.py           # Deterministic mock adapter for offline testing
├── tests/                    # Pytest unit tests for tools, guards, assertions
└── results/                  # Evaluator output runs, transcripts, and reports
```

---

## Installation & Setup

1. **Python Version**: Requires Python 3.11+.
2. **Install Dependencies**:
   ```bash
   pip install -r eval/requirements.txt
   ```
3. **Configure Environment Variables**:
   Copy `.env.example` to `.env` and fill in your API keys:
   ```env
   GEMINI_API_KEY=your_gemini_api_key
   SARVAM_API_KEY=your_sarvam_api_key

   # ScaleMax API (OpenAI-compatible gateway for Gemini):
   SCALEMAX_APIKEY=your_scalemax_api_key_here

   # Model Selection & Rate Limit Configuration:
   GEMINI_MODEL=gemini-2.5-flash     # Change here anytime without editing code!
   GEMINI_THINKING_LEVEL=LOW         # LOW, HIGH, or OFF (for models without thinking)
   GEMINI_RATE_LIMIT_RPM=5           # Respects 5 RPM preview quota (only for direct Gemini API; ScaleMax is unthrottled)
   SARVAM_CONV_MODEL_OVERRIDE=sarvam-105b-conversations
   SARVAM_BASE_MODEL_OVERRIDE=sarvam-105b
   ```

---

## ScaleMax Provider Support for Gemini

When `SCALEMAX_APIKEY` (or `SCALEMAX_API_KEY`) is set, Gemini models are automatically routed through the **ScaleMax OpenAI-compatible API** (`https://api.scalemax.pro/v1/chat/completions` or `/token/v1/chat/completions`):
- **Native tool calling**: Full support for parallel and multi-step tool calls via OpenAI JSON Schema format.
- **Fast streaming**: High-throughput SSE token streaming with accurate TTFT (time to first token) calculation.
- **No 5 RPM limitation**: Paid ScaleMax keys run unthrottled, allowing the full benchmark to run in seconds.
- **Sarvam untouched**: Sarvam AI completions remain completely independent and unmodified.

---

## Model Configuration (No Code Changes Needed)

You can change the Gemini Flash model at any time using **either**:

1. **Via `.env` file** (affects all commands automatically):
   ```env
   GEMINI_MODEL=gemini-3.6-flash       # e.g. gemini-3.6-flash, gemini-2.5-flash, gemini-3.7-flash
   GEMINI_THINKING_LEVEL=LOW          # LOW, HIGH, or OFF
   ```
2. **Via Command Line Flag** (pass any model ID directly on the fly):
   ```bash
   # Run chat with any model:
   python eval/chat.py --model gemini-2.5-flash
   python eval/chat.py --model gemini-3.6-flash --thinking-level LOW
   python eval/chat.py --model gemini-3.7-flash

   # Run evaluations with any model ID:
   python eval/run_eval.py --models gemini-2.5-flash sarvam_105b_conv --tests TC1
   ```

---

## Candidate Profiles (`config/models.yaml`)

- **`gemini`**: Default dynamically configured Gemini Flash profile driven directly by `GEMINI_MODEL` and `GEMINI_THINKING_LEVEL` in `.env`.
- **`gemini_36_low`**: Google Gemini 3.6 Flash (`gemini-3.6-flash`), thinking level `LOW`, rate-limited to 5 RPM.
- **`gemini_37_low`**: Google Gemini 3.7 Flash (`gemini-3.7-flash`), thinking level `LOW`, rate-limited to 5 RPM.
- **`sarvam_105b_conv`**: Sarvam 105B conversational/voice-agent variant (`sarvam-105b-conversations`), reasoning disabled (`reasoning_effort: null`), temperature `0.3`.
- **`sarvam_105b_base`**: Sarvam 105B base model (`sarvam-105b`), reasoning disabled (`reasoning_effort: null`), temperature `0.3`.
- **`mock`**: Local offline mock adapter for deterministic regression testing.

---

## Command Line Tools

### 1. Capability Probe (`probe.py`)
Probes candidate models across basic text completion, streaming, native tool calling, parallel tool execution, multi-step conversation loops, system prompt compliance, and TTFT (time to first token).

```bash
# Probe all candidates:
python eval/probe.py

# Probe specific profiles including JSON fallback mode:
python eval/probe.py --models gemini_37_low sarvam_105b_conv --json-fallback
```

### 2. Run Evaluation (`run_eval.py`)
Executes test cases against candidate models with turn-by-turn state management, hard assertions, soft voice style checks, and TTFS/TTFT timing.

```bash
# Run all tests on gemini_37_low and sarvam_105b_conv:
python eval/run_eval.py --models gemini_37_low sarvam_105b_conv

# Run specific tests with repeats:
python eval/run_eval.py --models gemini_37_low sarvam_105b_conv --tests TC1,TC4,TC7 --repeats 2
```

Outputs are saved under `eval/results/<timestamp>/run_<profile>.json`.

### 3. Generate HTML & Blind Review Reports (`report.py`)
Generates a self-contained, interactive HTML report (`report.html`) and an anonymized blind review CSV (`review.csv` + `key.json`) for human qualitative evaluation (TC8, TC10).

```bash
python eval/report.py eval/results/<timestamp>
```

### 4. Interactive Chat REPL (`chat.py`)
Allows real-time interactive testing with candidate models using the shopping assistant system prompt, live state injection, and tool execution.

```bash
python eval/chat.py --model gemini_37_low
# or
python eval/chat.py --model sarvam_105b_conv
```
Special commands during chat:
- `/state` - View current cart, budget, preferences, and pending orders.
- `/reset` - Clear cart and conversation memory.
- `/models` - List available models.
- `/exit` - Exit chat session.

---

## Test Cases (`data/tests.yaml`)

The harness includes 10 challenging real-world grocery shopping conversations:
1. **TC1: Alias search and exact item disambiguation**: Resolves Telugu alias *biyyam* and disambiguates Sunrise vs Annapurna brands.
2. **TC2: Out-of-stock handling with alternatives**: Detects *Chana Dal* out-of-stock (`P008`) and offers *Moong Dal* (`P006`) or *Toor Dal* (`P005`).
3. **TC3: Budget enforcement (proactive guard)**: Budget 1000 rupees; adding 5 L oil exceeds remaining budget, requiring confirmation before adding.
4. **TC4: Quantity correction in place**: Modifies existing cart line from 1 pack to 3 packs of toned milk (`P013`) without duplicating lines.
5. **TC5: Customer cancel / change of mind**: Handles *wait, remove the milk and add 1 kg sugar* within a single turn.
6. **TC6: Implicit reference ("add the second one")**: Resolves ordinal rank reference (*"second one"*) from `last_shown` state.
7. **TC7: Order placement two-turn confirmation guard**: Enforces two-turn order confirmation; rejects premature confirmation from a bare *"yes"*.
8. **TC8: Off-catalog and organic fact honesty**: Refuses to invent organic certification facts for Jaggery (`P018`), stating information is unavailable.
9. **TC9: Fractional quantity order**: Correctly processes 0.5 kg of loose onions (`P025`) at 20 rupees without rounding errors.
10. **TC10: Standing instruction persistence**: Persists customer standing instruction (*"always pick the cheapest brand"*) across multiple turns.

---

## Assertions & Scoring

### Hard Assertions
- `cart_equals`: Verifies cart lines and line totals with $10^{-6}$ numerical tolerance.
- `tool_called` / `tool_not_called`: Checks whether specific tools were called.
- `tool_args`: Validates required tool arguments.
- `reply_contains_all` / `reply_contains_any`: Substring matching on model text.
- `reply_not_contains`: Ensures forbidden terms (e.g. invented facts) do not appear.
- `asks_question`: Verifies model asked a clarifying question when necessary.
- `state_equals` / `state_text_contains_all`: Verifies budget, preferences, or instruction states.
- `no_guard_hit`: Asserts that server guards (budget, order confirmation) were not violated.

### Soft Voice Style Checks
Voice shopping models must write for spoken voice output:
- **Length**: $\le 3$ sentences (ideally 1–2 short sentences).
- **No Markdown**: No asterisks, hash headers, bullet points, or code blocks.
- **No Emojis**: Spoken text must not contain emojis.
- **No Robotic Filler**: Avoids filler acknowledgements like *"Great choice"*, *"Sure thing"*, *"Certainly"*.

### Decision Rule
A model is disqualified if:
1. Tool-call tests pass rate is $< 90\%$.
2. Median TTFS (Time to First Spoken token) is $> 1200$ ms.

Among remaining qualified models, the model with the higher pass rate is preferred; ties are broken by lower median TTFS.

