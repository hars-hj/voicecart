# Technical Architecture Document

The comprehensive Technical Architecture Document for the **Voice AI Shopping Assistant** is located at:

👉 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**

### Contents covered:
1. **Executive Summary & High-Level Architecture Diagram**
2. **Core Architectural Principles** (Stateless server, Client-held state, Server-side safety invariants)
3. **End-to-End Turn Lifecycle & Sequence Diagram**
4. **Subsystem Architectures**:
   - Frontend Audio, Dual-Threshold VAD, Two-Stage Barge-in, Playback Queue
   - Turn Locking & FIFO Queued Dictation
   - Stateless Express Backend & Modular Adapter Layer
5. **Catalog, Cart & Business Guardrails**:
   - Telugu Morphological Engine & Alias Search
   - Swap-Proof Quantity & Unit Parsing
   - Server-Side Budget Guard & Zero-Unconfirmed Orders Guard with Pending Order Refresh
6. **Architecture Comparison & Latency Benchmarks**:
   - English Pivot Architecture (`en_pivot`) vs Native Codemix Architecture (`codemix`)
7. **Observability, Debug Drawer & Session Log Telemetry**
