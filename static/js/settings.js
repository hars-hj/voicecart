// static/js/settings.js
// Voice & VAD Settings Modal Controller for Voice Shopping Assistant (Section 19)

import { getSettings, saveSettings } from './store.js';

export class SettingsController {
  constructor(options = {}) {
    this.modalEl = document.getElementById('settings-modal');
    this.btnOpen = document.getElementById('btn-open-settings');
    this.btnClose = document.getElementById('btn-close-settings');
    this.btnSave = document.getElementById('btn-save-settings');
    this.btnCalibrate = document.getElementById('btn-recalibrate-noise');

    // Input elements
    this.paceInput = document.getElementById('setting-tts-pace');
    this.paceValEl = document.getElementById('val-tts-pace');
    this.speakerTeSelect = document.getElementById('setting-speaker-te');
    this.speakerEnSelect = document.getElementById('setting-speaker-en');
    this.speechThresholdInput = document.getElementById('setting-speech-thresh');
    this.speechThresholdValEl = document.getElementById('val-speech-thresh');
    this.bargeinThresholdInput = document.getElementById('setting-bargein-thresh');
    this.bargeinThresholdValEl = document.getElementById('val-bargein-thresh');

    this.onSettingsChanged = options.onSettingsChanged || null;
    this.onRecalibrate = options.onRecalibrate || null;

    this._bindEvents();
  }

  _bindEvents() {
    if (this.btnOpen) {
      this.btnOpen.addEventListener('click', () => this.open());
    }
    if (this.btnClose) {
      this.btnClose.addEventListener('click', () => this.close());
    }
    if (this.btnSave) {
      this.btnSave.addEventListener('click', () => this.save());
    }
    if (this.btnCalibrate) {
      this.btnCalibrate.addEventListener('click', async () => {
        if (typeof this.onRecalibrate === 'function') {
          this.btnCalibrate.disabled = true;
          this.btnCalibrate.textContent = 'Calibrating...';
          try {
            await this.onRecalibrate();
            this.load();
          } finally {
            this.btnCalibrate.disabled = false;
            this.btnCalibrate.textContent = 'Re-calibrate Noise Floor';
          }
        }
      });
    }

    // Dynamic slider label updates
    if (this.paceInput && this.paceValEl) {
      this.paceInput.addEventListener('input', () => {
        this.paceValEl.textContent = `${Number(this.paceInput.value).toFixed(2)}x`;
      });
    }
    if (this.speechThresholdInput && this.speechThresholdValEl) {
      this.speechThresholdInput.addEventListener('input', () => {
        this.speechThresholdValEl.textContent = Number(this.speechThresholdInput.value).toFixed(3);
      });
    }
    if (this.bargeinThresholdInput && this.bargeinThresholdValEl) {
      this.bargeinThresholdInput.addEventListener('input', () => {
        this.bargeinThresholdValEl.textContent = Number(this.bargeinThresholdInput.value).toFixed(3);
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.modalEl && !this.modalEl.classList.contains('hidden')) {
        this.close();
      }
    });
  }

  open() {
    this.load();
    if (this.modalEl) {
      this.modalEl.classList.remove('hidden');
    }
  }

  close() {
    if (this.modalEl) {
      this.modalEl.classList.add('hidden');
    }
  }

  load() {
    const s = getSettings();
    if (this.paceInput) {
      this.paceInput.value = s.tts_pace || 1.0;
      if (this.paceValEl) this.paceValEl.textContent = `${Number(this.paceInput.value).toFixed(2)}x`;
    }
    if (this.speakerTeSelect) {
      this.speakerTeSelect.value = s.tts_speaker_te || 'ananya';
    }
    if (this.speakerEnSelect) {
      this.speakerEnSelect.value = s.tts_speaker_en || 'meera';
    }
    if (this.speechThresholdInput) {
      this.speechThresholdInput.value = s.speechThreshold || 0.02;
      if (this.speechThresholdValEl) this.speechThresholdValEl.textContent = Number(this.speechThresholdInput.value).toFixed(3);
    }
    if (this.bargeinThresholdInput) {
      this.bargeinThresholdInput.value = s.bargeinThreshold || 0.04;
      if (this.bargeinThresholdValEl) this.bargeinThresholdValEl.textContent = Number(this.bargeinThresholdInput.value).toFixed(3);
    }
  }

  save() {
    const current = getSettings();
    const updated = {
      ...current,
      tts_pace: this.paceInput ? Math.max(0.75, Math.min(1.5, Number(this.paceInput.value))) : current.tts_pace,
      tts_speaker_te: this.speakerTeSelect ? this.speakerTeSelect.value : current.tts_speaker_te,
      tts_speaker_en: this.speakerEnSelect ? this.speakerEnSelect.value : current.tts_speaker_en,
      speechThreshold: this.speechThresholdInput ? Number(this.speechThresholdInput.value) : current.speechThreshold,
      bargeinThreshold: this.bargeinThresholdInput ? Number(this.bargeinThresholdInput.value) : current.bargeinThreshold
    };

    saveSettings(updated);
    this.close();

    if (typeof this.onSettingsChanged === 'function') {
      this.onSettingsChanged(updated);
    }
  }
}
