// static/js/api.js
// Client-side API, WebSocket, and SSE stream communication for Voice Shopping Assistant

import { sharedWsClient } from './wsClient.js';

export async function fetchConfig() {
  try {
    const res = await fetch('/api/config', { credentials: 'include' });
    if (!res.ok) {
      throw new Error(`Failed to fetch config: HTTP ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    console.warn('Using default fallback config:', err);
    return {
      vad: {
        speechThreshold: 0.6,
        bargeinThreshold: 0.8,
        bargeinMinMs: 350,
        endSilenceMs: 1100,
        negativeSpeechThreshold: 0.3,
        prerollMs: 400,
        duckVolume: 0.2
      },
      voiceDefaults: {
        enSpeaker: 'meera',
        pace: 1.0
      },
      fixedPhrases: {
        greeting: '/audio/greeting_en.wav',
        didnt_catch: '/audio/didnt_catch_en.wav',
        error: '/audio/error_en.wav',
        slow: '/audio/slow_en.wav'
      }
    };
  }
}

export async function fetchSession() {
  const res = await fetch('/api/session', { credentials: 'include' });
  if (!res.ok) throw new Error(`Session fetch failed: HTTP ${res.status}`);
  return await res.json();
}

export async function resetServerSession() {
  const res = await fetch('/api/session/reset', {
    method: 'POST',
    credentials: 'include'
  });
  if (!res.ok) throw new Error(`Session reset failed: HTTP ${res.status}`);
  return await res.json();
}

export async function fetchOrders() {
  const res = await fetch('/api/orders', { credentials: 'include' });
  if (!res.ok) throw new Error(`Orders fetch failed: HTTP ${res.status}`);
  return await res.json();
}

export async function loginUser(email, password) {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Login failed: HTTP ${res.status}`);
  return data;
}

export async function registerUser(email, name, password) {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Register failed: HTTP ${res.status}`);
  return data;
}

export async function logoutUser() {
  const res = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include'
  });
  if (!res.ok) throw new Error(`Logout failed: HTTP ${res.status}`);
  return await res.json();
}

/**
 * Parses an SSE text chunk into individual events.
 * Preserves trailing incomplete event data.
 * @param {string} buffer - Accumulated text buffer
 * @returns {{ events: Array<{ event: string, data: any }>, remaining: string }}
 */
export function parseSSEBuffer(buffer) {
  const events = [];
  const parts = buffer.split('\n\n');
  const remaining = parts.pop() || '';

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    let eventName = 'message';
    let dataStr = '';

    const lines = part.split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) {
        // Comment or heartbeat
        continue;
      }
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const value = line.slice(5).trim();
        dataStr = dataStr ? `${dataStr}\n${value}` : value;
      }
    }

    if (dataStr) {
      try {
        const parsedData = JSON.parse(dataStr);
        events.push({ event: eventName, data: parsedData });
      } catch (err) {
        console.warn(`Failed to parse SSE JSON for event '${eventName}':`, dataStr, err);
        events.push({ event: eventName, data: dataStr });
      }
    }
  }

  return { events, remaining };
}

/**
 * Sends a turn to POST /api/turn and streams SSE events.
 * @param {object} options
 * @param {function} onEvent - callback(eventName, data)
 * @returns {{ abort: () => void, isStateReceived: () => boolean }}
 */
export async function sendTurn(options, onEvent) {
  if (sharedWsClient.isConnected()) {
    try {
      return await sharedWsClient.sendTurn(options, onEvent);
    } catch (err) {
      const turnId = options?.turnId;
      console.error(`[Browser:API] Turn ${turnId} WebSocket error:`, err);
      if (typeof onEvent === 'function') {
        onEvent('error', { turn_id: turnId, code: 'network_error', message: err.message, recoverable: true, spoken_key: 'error' }, turnId);
      }
      throw err;
    }
  }

  const {
    sessionId,
    turnId,
    audioBlob,
    text,
    state,
    messages = [],
    profile,
    interrupted,
    settings,
    noAudioReply = false,
    signal
  } = options;

  const abortController = new AbortController();
  let stateReceived = false;

  // Handle external abort signal if passed
  if (signal) {
    signal.addEventListener('abort', () => abortController.abort());
  }

  const payload = {
    session_id: sessionId,
    turn_id: turnId,
    ...(text ? { text } : {}),
    no_audio_reply: Boolean(noAudioReply),
    state: state || {},
    messages: (messages || []).slice(-20),
    ...(profile ? { profile } : {}),
    ...(interrupted ? { interrupted, ...(interrupted.heard_text ? { heard_text: interrupted.heard_text } : {}) } : {}),
    ...(settings ? { settings } : {})
  };

  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  if (audioBlob) {
    formData.append('audio', audioBlob, 'turn.wav');
  }

  console.log(`[Browser:API] 📤 POST /api/turn (turnId: ${turnId}, hasAudio: ${Boolean(audioBlob)}, text: "${text || ''}")...`);

  try {
    const response = await fetch('/api/turn', {
      method: 'POST',
      credentials: 'include',
      body: formData,
      signal: abortController.signal,
      headers: {
        'Accept': 'text/event-stream'
      }
    });

    console.log(`[Browser:API] 📥 Connected to SSE stream: HTTP ${response.status} ${response.statusText}`);

    if (!response.ok) {
      let errBody = '';
      try {
        errBody = await response.text();
      } catch (_) {}
      console.error(`[Browser:API] ❌ Server returned error: HTTP ${response.status} - ${errBody}`);
      throw new Error(`Turn request failed: HTTP ${response.status} ${response.statusText} - ${errBody}`);
    }

    if (!response.body) {
      throw new Error('Response body is null, cannot stream SSE.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const { events, remaining } = parseSSEBuffer(buffer);
      buffer = remaining;

      for (const { event, data } of events) {
        if (event === 'state') {
          stateReceived = true;
        }
        if (typeof data === 'object' && data !== null) {
          data.turn_id = data.turn_id || turnId;
        }
        if (typeof onEvent === 'function') {
          onEvent(event, data, turnId);
        }
      }
    }

    // Flush any remaining buffer if any
    if (buffer.trim()) {
      const { events } = parseSSEBuffer(buffer + '\n\n');
      for (const { event, data } of events) {
        if (event === 'state') {
          stateReceived = true;
        }
        if (typeof data === 'object' && data !== null) {
          data.turn_id = data.turn_id || turnId;
        }
        if (typeof onEvent === 'function') {
          onEvent(event, data, turnId);
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      console.log(`[Browser:API] Turn ${turnId} stream aborted by client.`);
    } else {
      console.error(`[Browser:API] Turn ${turnId} SSE error:`, err);
      if (typeof onEvent === 'function') {
        onEvent('error', { turn_id: turnId, code: 'network_error', message: err.message, recoverable: true, spoken_key: 'error' }, turnId);
      }
      throw err;
    }
  }

  return {
    abort: () => {
      // Rule 2: Never abort a turn's stream before its state event has arrived.
      // After state has arrived, aborting the rest of the stream is allowed.
      if (!stateReceived) {
        console.warn(`[Browser:API] Cannot abort turn ${turnId} stream before 'state' event has arrived.`);
        return false;
      }
      abortController.abort();
      return true;
    },
    isStateReceived: () => stateReceived
  };
}
