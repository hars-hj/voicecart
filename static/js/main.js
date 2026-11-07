// Voice Shopping Assistant - Milestone 0 Frontend
document.addEventListener('DOMContentLoaded', () => {
  const statusBadge = document.getElementById('service-status');
  const statusText = document.getElementById('status-text');
  const btnStart = document.getElementById('btn-start');
  const btnTestSSE = document.getElementById('btn-test-sse');
  const micStatus = document.getElementById('mic-status');
  const micIcon = document.getElementById('mic-icon');
  const micMessage = document.getElementById('mic-message');
  const micDetails = document.getElementById('mic-details');
  const sseOutput = document.getElementById('sse-output');

  let mediaStream = null;

  // 1. Health check & wake-up screen logic
  async function pollHealth(maxAttempts = 20, intervalMs = 3000) {
    statusBadge.className = 'status-badge checking';
    statusText.textContent = 'Waking up server...';
    btnStart.disabled = true;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch('/health');
        if (res.ok) {
          const data = await res.json();
          if (data && data.ok) {
            statusBadge.className = 'status-badge online';
            statusText.textContent = 'Server Online';
            btnStart.disabled = false;
            return true;
          }
        }
      } catch (err) {
        // Retry on network/wake-up errors
      }
      statusText.textContent = `Waking up server (${attempt}/${maxAttempts})...`;
      await new Promise(r => setTimeout(r, intervalMs));
    }

    statusBadge.className = 'status-badge error';
    statusText.textContent = 'Server Unreachable';
    return false;
  }

  // 2. Microphone setup
  btnStart.addEventListener('click', async () => {
    micStatus.classList.remove('hidden');
    micIcon.textContent = '🟡';
    micMessage.textContent = 'Requesting microphone permission...';
    micDetails.textContent = '';

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('getUserMedia is not supported by your browser or environment (requires HTTPS).');
      }

      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });

      const audioTrack = mediaStream.getAudioTracks()[0];
      const trackSettings = audioTrack.getSettings ? audioTrack.getSettings() : {};

      micIcon.textContent = '🟢';
      micMessage.textContent = 'Microphone Active';
      micDetails.textContent = `Label: ${audioTrack.label || 'Default'} | Echo Cancellation: ${trackSettings.echoCancellation ?? 'true'}`;
      btnStart.disabled = true;
      btnStart.querySelector('.btn-text').textContent = 'Microphone Ready';
    } catch (err) {
      micIcon.textContent = '🔴';
      micMessage.textContent = 'Microphone Access Failed';
      micDetails.textContent = err.message || String(err);
      console.error('Microphone access error:', err);
    }
  });

  // 3. Test SSE streaming using fetch + ReadableStream
  btnTestSSE.addEventListener('click', async () => {
    btnTestSSE.disabled = true;
    sseOutput.innerHTML = '';

    const appendLog = (text, cls = '') => {
      const line = document.createElement('div');
      line.className = `log-line ${cls}`;
      line.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
      sseOutput.appendChild(line);
      sseOutput.scrollTop = sseOutput.scrollHeight;
    };

    appendLog('Connecting to /api/test-sse ...');

    try {
      const response = await fetch('/api/test-sse', {
        headers: { 'Accept': 'text/event-stream' }
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() || '';

        for (const eventBlock of events) {
          if (!eventBlock.trim() || eventBlock.startsWith(':')) {
            continue; // Heartbeat comment
          }

          let eventName = 'message';
          let eventData = '';

          const lines = eventBlock.split('\n');
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              eventData = line.slice(5).trim();
            }
          }

          appendLog(`event: ${eventName} -> ${eventData}`, `event-${eventName}`);
        }
      }

      appendLog('Stream ended successfully.', 'event-done');
    } catch (err) {
      appendLog(`Error: ${err.message}`, 'error');
    } finally {
      btnTestSSE.disabled = false;
    }
  });

  // Start initial health check
  pollHealth();
});

