# Voice AI Shopping Assistant - Demo Video & Evaluation Guide

This guide provides a step-by-step walkthrough and spoken script for testing, evaluating, and recording the official demo video of the **Voice AI Shopping Assistant** in accordance with `ARCHITECTURE_AND_PLAN.md` (Sections 21.4, 21.5, and 23).

---

## 1. Preparation Checklist

Before recording or presenting:
1. **Server Running**: Ensure the server is running locally on `http://localhost:8000` or deployed on your Render URL.
2. **Audio Setup**: Test microphone input and ensure speaker audio is audible.
3. **Display**: Open Chrome or Safari (desktop or mobile). Fullscreen or clean mobile-viewport layout.
4. **Clean Session**: Click **"New conversation"** or **"Clear my data"** in the UI to ensure a fresh session.
5. **Debug Drawer Ready**: Notice the **`🛠️ Debug`** button at the top right to show real-time telemetry (stage latencies, tool execution log, VAD energy levels).

---

## 2. Turn-by-Turn Spoken Demonstration Script

| Turn | Spoken User Input | Feature Highlighted | Assistant Expected Behavior |
|:---:|:---|:---|:---|
| **0** | *(Click "Start Assistant")* | Mic Permission & Wake-up | Acquires audio stream, calibrates ambient noise floor, and plays pre-rendered greeting clip (`greeting_en.wav`). |
| **1** | *"Looking for rice, what do you have?"* | Discovery & Catalog Search | Calls `search_products(query="rice")`. Shows product cards for Sona Masoori 5kg (₹295) and 10kg (₹585). |
| **2** | *"What is the difference between 5 kg and 10 kg?"* | Product Comparison & Unit Pricing | Calls `compare_products(product_ids=["P001", "P002"])`. Explains ₹59/kg vs ₹58.50/kg unit rates. |
| **3** | *"Add 5 kg rice, and 0.5 kg loose onions."* | Multi-action Cart Add & Fractional produce rule | Calls `add_to_cart(P001, 1)` and `add_to_cart(P025, 0.5)`. Updates cart UI. |
| **4** | *"Do you have Sunrise Sunflower Oil?"* | Out-of-Stock Handling & Intelligent Substitution | Searches and identifies out-of-stock status. Recommends in-stock sibling Sunflower Oil option. |
| **5** | *"Okay, add one packet of sunflower oil."* | Substitution Acceptance | Adds available sunflower oil packet to cart. |
| **6** | *"My budget is 500 rupees."* | Budget Setting & Real-time Progress Bar | Calls `set_budget(amount_inr=500)`. Budget bar updates with remaining budget. |
| **7** | *"Add 1 kg of ghee as well."* | Server-side Budget Guard Enforcement | Ghee (P016) exceeds the ₹500 budget. Assistant warns and asks for confirmation; item is NOT added yet. |
| **8** | *"Increase budget to 900, and add ghee."* | Budget Adjustment & Guard Override | Calls `set_budget(amount_inr=900)` and `add_to_cart(P016, 1)`. |
| **9** | *(Interrupt Assistant mid-sentence)*:<br>*"Wait! Never mind the ghee, remove it."* | Two-Stage Interruption & Barge-in Handling | Audio ducks instantly to 20%, halts within 350 ms. Assistant message history truncates to heard text. Removes ghee (`remove_from_cart(P016)`). |
| **10** | *"Okay, place the order."* | Order Confirmation Request | Calls `request_order_confirmation`. Reads back summary and explicitly asks to confirm. |
| **11** | *"Wait, change the rice to 10 kg instead."* | Mid-Confirmation Cart Change & Pending-Order Refresh | Switches P001 to P002. Cart hash updates, pending order is refreshed (`refreshed_by_cart_change: true`), and order is NOT placed. Assistant reads back new total and asks for confirmation again. |
| **12** | *"Yes, confirm it."* | Explicit Confirmation & Safe Order Placement | Calls `place_order()`. Order guard validates turn index and hash. Emits `order_event`. Order confirmed. |

---

## 3. Key UI & Technical Highlights to Point Out

1. **Natural Spoken English Voice Interaction**: Voice turns are transcribed directly in `en-IN` and answered in concise spoken English.
2. **Deterministic Speech Normalization**: Spoken output expands currency (`₹457.50` -> `457.50 rupees`), strips markdown formatting, and preserves conversational warmth.
3. **Two-Stage Interruption**: Volume ducks to 20% on initial voice activity and cuts immediately when speech is sustained. The history is truncated to only what was heard so the bot doesn't assume you heard the full sentence.
4. **Zero-Unconfirmed-Orders Safety**: Orders cannot be placed by single-turn "yes", hallucinated tool calls, or without prior explicit confirmation. Modifying the cart mid-confirmation immediately invalidates previous confirmation.
5. **Debug Drawer**: Click **`🛠️ Debug`** to display live latency breakdowns (STT, LLM, TTS first-sentence), executed tool calls with ok/fail status, and download the full conversation telemetry JSON via **"Download session log"**.
