// static/js/debug.js
// Debug Drawer, Real-Time Observability & Session Log Exporter for Voice Shopping Assistant (Section 5.8, 17)

export class DebugManager {
  constructor(options = {}) {
    const getEl = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

    this.drawerEl = getEl('debug-drawer');
    this.btnToggle = getEl('btn-toggle-debug');
    this.btnClose = getEl('btn-close-debug');
    this.btnExport = getEl('btn-export-log');

    // Drawer display containers
    this.stateViewerEl = getEl('debug-state-viewer');
    this.toolsViewerEl = getEl('debug-tools-viewer');
    this.latencyViewerEl = getEl('debug-latency-viewer');
    this.languageViewerEl = getEl('debug-language-viewer');
    this.vadViewerEl = getEl('debug-vad-viewer');
    this.ttsViewerEl = getEl('debug-tts-viewer');

    this.isOpen = false;
    this.sessionTurns = [];
    this.currentTurnLog = null;
    this.vadData = {
      liveRms: 0,
      activeThreshold: 0.02,
      speechThreshold: 0.02,
      bargeinThreshold: 0.04,
      ambientNoise: 0.01,
      bargeinMinMs: 350,
      minSpeechMs: 250,
      endSilenceMs: 1100,
      negativeSpeechThreshold: 0.3,
      prerollMs: 400
    };

    if (typeof window !== 'undefined') {
      this._bindEvents();
    }
  }

  _bindEvents() {
    if (this.btnToggle) {
      this.btnToggle.addEventListener('click', () => this.toggle());
    }
    if (this.btnClose) {
      this.btnClose.addEventListener('click', () => this.close());
    }
    if (this.btnExport) {
      this.btnExport.addEventListener('click', () => this.downloadSessionLog());
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        this.close();
      }
    });
  }

  toggle() {
    this.isOpen ? this.close() : this.open();
  }

  open() {
    this.isOpen = true;
    if (this.drawerEl) {
      this.drawerEl.classList.remove('hidden');
      this.render();
    }
  }

  close() {
    this.isOpen = false;
    if (this.drawerEl) {
      this.drawerEl.classList.add('hidden');
    }
  }

  startTurn(turnId, userText = '') {
    this.currentTurnLog = {
      turn_id: turnId,
      timestamp: new Date().toISOString(),
      user_text: userText,
      assistant_text: '',
      user_language: 'en',
      tools: [],
      state_snapshot: null,
      metrics: {},
      sentences: []
    };
  }

  recordTranscript(text, userLanguage) {
    if (this.currentTurnLog) {
      if (!this.currentTurnLog.user_text) {
        this.currentTurnLog.user_text = text;
      }
      this.currentTurnLog.user_language = userLanguage || 'en';
      if (this.isOpen) this.render();
    }
  }

  recordTool(toolEvent) {
    if (this.currentTurnLog && toolEvent) {
      this.currentTurnLog.tools.push({
        name: toolEvent.name,
        args_summary: toolEvent.args_summary,
        ok: toolEvent.ok,
        ms: toolEvent.ms
      });
      if (this.isOpen) this.render();
    }
  }

  recordState(state) {
    if (this.currentTurnLog && state) {
      this.currentTurnLog.state_snapshot = JSON.parse(JSON.stringify(state));
      if (this.isOpen) this.render();
    }
  }

  recordSentence(sentenceEvent) {
    if (this.currentTurnLog && sentenceEvent) {
      this.currentTurnLog.sentences.push({
        index: sentenceEvent.index,
        text: sentenceEvent.text,
        normalized_text: sentenceEvent.normalized_text || sentenceEvent.text,
        language: sentenceEvent.language,
        ms_tts: sentenceEvent.ms_tts
      });
      if (this.isOpen) this.render();
    }
  }

  finishTurn(doneEvent) {
    if (this.currentTurnLog) {
      if (doneEvent) {
        this.currentTurnLog.assistant_text = doneEvent.assistant_text || '';
        this.currentTurnLog.metrics = doneEvent.metrics || {};
      }
      this.sessionTurns.push(this.currentTurnLog);
      if (this.isOpen) this.render();
    }
  }

  updateVAD(liveRms, activeThreshold) {
    this.vadData.liveRms = liveRms;
    this.vadData.activeThreshold = activeThreshold;
    if (this.isOpen && this.vadViewerEl) {
      this._renderVAD();
    }
  }

  setCalibration(cal) {
    if (!cal) return;
    this.vadData.ambientNoise = cal.ambientNoise ?? this.vadData.ambientNoise;
    this.vadData.speechThreshold = cal.speechThreshold ?? this.vadData.speechThreshold;
    this.vadData.bargeinThreshold = cal.bargeinThreshold ?? this.vadData.bargeinThreshold;
    this.vadData.bargeinMinMs = cal.bargeinMinMs ?? this.vadData.bargeinMinMs;
    this.vadData.minSpeechMs = cal.minSpeechMs ?? (cal.minUtteranceMs ?? this.vadData.minSpeechMs);
    this.vadData.endSilenceMs = cal.endSilenceMs ?? this.vadData.endSilenceMs;
    this.vadData.negativeSpeechThreshold = cal.negativeSpeechThreshold ?? this.vadData.negativeSpeechThreshold;
    this.vadData.prerollMs = cal.prerollMs ?? this.vadData.prerollMs;
    if (this.isOpen) this.render();
  }

  render() {
    const active = this.currentTurnLog || (this.sessionTurns.length > 0 ? this.sessionTurns[this.sessionTurns.length - 1] : null);

    // 1. Language Viewer
    if (this.languageViewerEl) {
      const lang = active?.user_language || 'en';
      const langNames = { te: 'Telugu (తెలుగు)', en: 'English', mixed: 'Codemix (Telugu + English)' };
      this.languageViewerEl.textContent = `${lang.toUpperCase()} - ${langNames[lang] || lang}`;
    }

    // 2. Latency Viewer
    if (this.latencyViewerEl) {
      if (!active?.metrics?.total_ms) {
        this.latencyViewerEl.innerHTML = '<span class="debug-dim">No turn metrics available yet.</span>';
      } else {
        const m = active.metrics;
        const llmCallsStr = Array.isArray(m.llm_calls)
          ? m.llm_calls.map((c, i) => `#${i + 1}: ${c.ms}ms (${c.tool_calls} tools)`).join(', ')
          : 'None';

        this.latencyViewerEl.innerHTML = `
          <div class="metrics-grid">
            <div class="metric-item"><span class="metric-label">STT:</span> <span class="metric-val">${m.stt_ms ?? 0}ms</span></div>
            <div class="metric-item"><span class="metric-label">First Sentence TTS:</span> <span class="metric-val">${m.tts_first_ms ?? 0}ms</span></div>
            <div class="metric-item"><span class="metric-label">Total Turn:</span> <span class="metric-val highlight">${m.total_ms ?? 0}ms</span></div>
          </div>
          <div class="metric-sub"><span class="metric-label">LLM Calls:</span> ${llmCallsStr}</div>
        `;
      }
    }

    // 3. Tools Viewer
    if (this.toolsViewerEl) {
      if (!active?.tools || active.tools.length === 0) {
        this.toolsViewerEl.innerHTML = '<span class="debug-dim">No tools executed in last turn.</span>';
      } else {
        this.toolsViewerEl.innerHTML = active.tools.map(t => `
          <div class="debug-tool-row ${t.ok ? 'ok' : 'err'}">
            <span class="tool-badge ${t.ok ? 'badge-ok' : 'badge-err'}">${t.ok ? '✓ OK' : '✗ FAIL'}</span>
            <strong class="tool-name">${t.name}</strong>
            <span class="tool-args">${t.args_summary || ''}</span>
            <span class="tool-ms">${t.ms}ms</span>
          </div>
        `).join('');
      }
    }

    // 4. TTS Normalization Viewer
    if (this.ttsViewerEl) {
      if (!active?.sentences || active.sentences.length === 0) {
        this.ttsViewerEl.innerHTML = '<span class="debug-dim">No sentences synthesized in last turn.</span>';
      } else {
        this.ttsViewerEl.innerHTML = active.sentences.map(s => `
          <div class="debug-tts-row">
            <div class="tts-label">Sentence #${s.index} [${s.language.toUpperCase()} | ${s.ms_tts || 0}ms]</div>
            <div class="tts-box displayed"><strong>Displayed Text:</strong> ${s.text}</div>
            <div class="tts-box normalized"><strong>Normalized for TTS:</strong> ${s.normalized_text || s.text}</div>
          </div>
        `).join('');
      }
    }

    // 5. State Viewer
    if (this.stateViewerEl) {
      const stateObj = active?.state_snapshot || null;
      if (!stateObj) {
        this.stateViewerEl.textContent = 'No state snapshot available.';
      } else {
        this.stateViewerEl.textContent = JSON.stringify(stateObj, null, 2);
      }
    }

    // 6. VAD Viewer
    this._renderVAD();
  }

  _renderVAD() {
    if (!this.vadViewerEl) return;
    const { liveRms, activeThreshold, speechThreshold, bargeinThreshold, ambientNoise, bargeinMinMs, minSpeechMs, endSilenceMs, negativeSpeechThreshold, prerollMs } = this.vadData;
    const pct = Math.min(100, Math.round((liveRms / (bargeinThreshold * 2 || 0.1)) * 100));

    this.vadViewerEl.innerHTML = `
      <div class="vad-metrics">
        <div class="vad-row"><span>Live RMS Energy:</span> <strong>${(liveRms || 0).toFixed(4)}</strong></div>
        <div class="vad-level-bar"><div class="vad-level-fill" style="width: ${pct}%"></div></div>
        <div class="vad-grid">
          <div>Ambient Noise: <strong>${(ambientNoise || 0).toFixed(4)}</strong></div>
          <div>Speech Gate: <strong>${(speechThreshold || 0).toFixed(4)}</strong></div>
          <div>Barge-In Gate: <strong>${(bargeinThreshold || 0).toFixed(4)}</strong></div>
          <div>Barge-In Min: <strong>${bargeinMinMs}ms</strong></div>
          <div>Min Speech: <strong>${minSpeechMs || 250}ms</strong></div>
          <div>Silence Timeout: <strong>${endSilenceMs}ms</strong></div>
          <div>Pre-Roll Pad: <strong>${prerollMs || 400}ms</strong></div>
          <div>Neg Threshold: <strong>${negativeSpeechThreshold ?? 0.3}</strong></div>
          <div>Active Gate: <strong>${(activeThreshold || 0).toFixed(4)}</strong></div>
        </div>
      </div>
    `;
  }

  /**
   * Generates sanitized session log export without any audio bytes or API secrets.
   * @returns {object}
   */
  getSessionLogExport() {
    return {
      exported_at: new Date().toISOString(),
      turns_count: this.sessionTurns.length,
      turns: this.sessionTurns.map(t => ({
        turn_id: t.turn_id,
        timestamp: t.timestamp,
        user_text: t.user_text,
        assistant_text: t.assistant_text,
        user_language: t.user_language,
        tools: t.tools,
        metrics: t.metrics,
        state_snapshot: t.state_snapshot,
        sentences: (t.sentences || []).map(s => ({
          index: s.index,
          text: s.text,
          normalized_text: s.normalized_text,
          language: s.language,
          ms_tts: s.ms_tts
        }))
      }))
    };
  }

  downloadSessionLog() {
    const exportData = this.getSessionLogExport();
    const jsonStr = JSON.stringify(exportData, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `voice-shopping-session-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}
