# Local Setup & Quickstart Guide

The complete step-by-step Local Setup & Quickstart Guide for the **Voice AI Shopping Assistant** is located at:

👉 **[docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md)**

### Quick Reference:
```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env and supply your SARVAM_API_KEY and SCALEMAX_APIKEY

# 3. Compile TypeScript
npm run build

# 4. Run automated test suite (39 test files, 205 tests)
npm test

# 5. Start the local server
npm run dev
# Server will be live at http://localhost:8000
```

Refer to **[docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md)** for detailed environment variable definitions, offline mock mode instructions, browser permission setup, queued dictation testing, and troubleshooting.
