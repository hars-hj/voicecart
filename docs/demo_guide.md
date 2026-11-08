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
| **0** | *(Click "Start Shopping")* | Mic Permission & Wake-up | Acquires audio stream, calibrates ambient noise floor, and plays pre-rendered greeting clip (`greeting_te.wav` / `greeting_en.wav`). |
| **1** | *"బియ్యం కావాలి, ఏమేమి ఉన్నాయి?"*<br>*(Looking for rice, what do you have?)* | Telugu Discovery & Catalog Search | Calls `search_products(query="బియ్యం")`. Shows product cards for Sona Masoori 5kg (₹295) and 10kg (₹585) with Telugu titles. |
| **2** | *"5kg కి 10kg కి తేడా ఏమిటి?"*<br>*(What is the difference between 5kg and 10kg?)* | Product Comparison & Unit Pricing | Calls `compare_products(product_ids=["P001", "P002"])`. Explains ₹59/kg vs ₹58.50/kg unit rates. |
| **3** | *"సరే, 5kg బియ్యం వేయండి, ఇంకా అర కిలో ఉల్లిపాయలు కావాలి."*<br>*(Add 5kg rice, and 0.5kg loose onions.)* | Multi-action Cart Add & Fractional produce rule | Calls `add_to_cart(P001, 1)` and `add_to_cart(P023, 0.5)`. Updates cart UI: 5kg rice (₹295) + 0.5kg onions (₹17.50) = ₹312.50. |
| **4** | *"సన్ రైజ్ సన్‌ఫ్లవర్ ఆయిల్ ఉందా?"*<br>*(Do you have Sunrise Sunflower Oil?)* | Out-of-Stock Handling & Intelligent Substitution | Searches and identifies P010 is out of stock. Recommends in-stock sibling P009 (Fortune Sunlite Sunflower Oil 1L at ₹145). |
| **5** | *"సరే, ఫార్చూన్ ఆయిల్ ఒక ప్యాకెట్ వేయండి."*<br>*(Okay, add one packet of Fortune oil.)* | Substitution Acceptance | Adds P009 to cart. Cart total becomes ₹457.50. |
| **6** | *"నా బడ్జెట్ 500 రూపాయలు."*<br>*(My budget is 500 rupees.)* | Budget Setting & Real-time Progress Bar | Calls `set_budget(amount_inr=500)`. Budget bar illuminates at 91.5% with ₹42.50 remaining. |
| **7** | *"ఒక కిలో నెయ్యి కూడా వేయండి."*<br>*(Add 1 kg of ghee as well.)* | Server-side Budget Guard Enforcement | Ghee (P016) costs ₹330. Total would be ₹787.50 > ₹500. Assistant warns that adding it exceeds the ₹500 budget and asks for confirmation. Item is NOT added yet. |
| **8** | *"బడ్జెట్ తొమ్మిది వందలకు పెంచండి, నెయ్యి వేయండి."*<br>*(Increase budget to 900, and add ghee.)* | Budget Adjustment & Guard Override | Calls `set_budget(amount_inr=900)` and `add_to_cart(P016, 1)`. Total updates to ₹787.50. |
| **9** | *(Interrupt Assistant mid-sentence)*:<br>*"ఆగండి! నెయ్యి వద్దు, తీసేయండి."*<br>*(Wait! Never mind the ghee, remove it.)* | Two-Stage Interruption & Barge-in Handling | Audio ducks instantly to 20%, halts within 350 ms. Assistant message history truncates to heard text. Removes ghee (`remove_from_cart(P016)`). |
| **10** | *"సరే, ఆర్డర్ చేయండి."*<br>*(Okay, place the order.)* | Order Confirmation Request | Calls `request_order_confirmation`. Reads back summary (rice, onions, sunflower oil = ₹457.50) and explicitly asks: *"కన్ఫర్మ్ చేయమంటారా?"*. |
| **11** | *"ఆగండి, బియ్యం పది కిలోలది మార్చండి."*<br>*(Wait, change the rice to 10kg instead.)* | Mid-Confirmation Cart Change & Pending-Order Refresh | Switches P001 to P002. Total changes to ₹747.50. Cart hash updates, pending order is refreshed (`refreshed_by_cart_change: true`), and order is NOT placed. Assistant reads back new total and asks for confirmation again. |
| **12** | *"అవును, కన్ఫర్మ్ చేయండి."*<br>*(Yes, confirm it.)* | Explicit Confirmation & Safe Order Placement | Calls `place_order()`. Order guard validates turn index and hash. Emits `order_event`. Order confirmed with unique order ID and congratulatory message. |

---

## 3. Key UI & Technical Highlights to Point Out

1. **Telugu & English Codemixing**: Notice how natural Telugu phrases mixed with English terms (e.g., *"budget"*, *"sunflower oil"*, *"packet"*, *"confirm"*) are transcribed accurately in Telugu and English scripts without awkward phonetic transliteration.
2. **Deterministic Speech Normalization**: Spoken output expands currency (`₹457.50` -> `457.50 రూపాయలు`), strips markdown formatting, and preserves conversational warmth.
3. **Two-Stage Interruption**: Volume ducks to 20% on initial voice activity and cuts immediately when speech is sustained. The history is truncated to only what was heard so the bot doesn't assume you heard the full sentence.
4. **Zero-Unconfirmed-Orders Safety**: Orders cannot be placed by single-turn "yes", hallucinated tool calls, or without prior explicit confirmation. Modifying the cart mid-confirmation immediately invalidates previous confirmation.
5. **Debug Drawer**: Click **`🛠️ Debug`** to display live latency breakdowns (STT, LLM, TTS first-sentence), executed tool calls with ok/fail status, and download the full conversation telemetry JSON via **"Download session log"**.
