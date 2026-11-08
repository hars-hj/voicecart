// static/js/store.js
// Client-side localStorage persistence for Voice Shopping Assistant (Section 5.6)

const STORAGE_KEYS = {
  DEVICE_ID: 'vsa.deviceId',
  CONVERSATION: 'vsa.conversation',
  PROFILE: 'vsa.profile',
  SETTINGS: 'vsa.settings'
};

function getStorage() {
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

function generateUUID() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getDeviceId() {
  const storage = getStorage();
  if (!storage) return generateUUID();

  let id = storage.getItem(STORAGE_KEYS.DEVICE_ID);
  if (!id) {
    id = generateUUID();
    storage.setItem(STORAGE_KEYS.DEVICE_ID, id);
  }
  return id;
}

export function getInitialState() {
  return {
    cart: {},
    budget: null,
    preferences: {
      liked_brands: [],
      disliked_brands: []
    },
    instructions: [],
    last_shown: [],
    pending_order: null,
    order_placed: false,
    order_total: null,
    turn_index: 0,
    last_user_language: 'en'
  };
}

export function getConversation() {
  const storage = getStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(STORAGE_KEYS.CONVERSATION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed;
    }
  } catch (err) {
    console.warn('Failed to parse stored conversation:', err);
  }
  return null;
}

export function saveConversation(conversation) {
  const storage = getStorage();
  if (!storage) return;

  try {
    storage.setItem(STORAGE_KEYS.CONVERSATION, JSON.stringify(conversation));
  } catch (err) {
    console.warn('Failed to save conversation:', err);
  }
}

export function clearConversation() {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(STORAGE_KEYS.CONVERSATION);
}

export function getProfile() {
  const storage = getStorage();
  const defaultProfile = {
    liked_brands: [],
    disliked_brands: [],
    past_orders: []
  };

  if (!storage) return defaultProfile;

  try {
    const raw = storage.getItem(STORAGE_KEYS.PROFILE);
    if (!raw) return defaultProfile;
    const parsed = JSON.parse(raw);
    return {
      liked_brands: Array.isArray(parsed?.liked_brands) ? parsed.liked_brands : [],
      disliked_brands: Array.isArray(parsed?.disliked_brands) ? parsed.disliked_brands : [],
      past_orders: Array.isArray(parsed?.past_orders) ? parsed.past_orders : [],
      ...(parsed?.name ? { name: parsed.name } : {}),
      ...(parsed?.diet ? { diet: parsed.diet } : {}),
      ...(parsed?.language_pref ? { language_pref: parsed.language_pref } : {})
    };
  } catch (err) {
    console.warn('Failed to parse stored profile:', err);
    return defaultProfile;
  }
}

export function saveProfile(profile) {
  const storage = getStorage();
  if (!storage) return;

  try {
    storage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(profile));
  } catch (err) {
    console.warn('Failed to save profile:', err);
  }
}

export function clearProfile() {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(STORAGE_KEYS.PROFILE);
}

export function updateProfileFromState(state) {
  if (!state) return getProfile();

  const profile = getProfile();

  // 1. Copy preferences if present in state
  if (state.preferences && typeof state.preferences === 'object') {
    if (state.preferences.name) profile.name = state.preferences.name;
    if (state.preferences.diet) profile.diet = state.preferences.diet;
    if (state.preferences.language) profile.language_pref = state.preferences.language;
    if (Array.isArray(state.preferences.liked_brands)) {
      profile.liked_brands = Array.from(new Set([...profile.liked_brands, ...state.preferences.liked_brands]));
    }
    if (Array.isArray(state.preferences.disliked_brands)) {
      profile.disliked_brands = Array.from(new Set([...profile.disliked_brands, ...state.preferences.disliked_brands]));
    }
  }

  // 2. When an order was placed, append it to past_orders
  if (state.order_event && typeof state.order_event === 'object') {
    const orderItems = [];
    if (state.cart && typeof state.cart === 'object') {
      for (const [productId, qty] of Object.entries(state.cart)) {
        orderItems.push({ product_id: productId, qty });
      }
    }
    const newOrder = {
      id: state.order_event.order_id || generateUUID(),
      ts: new Date().toISOString(),
      items: orderItems,
      total: Number(state.order_total || state.order_event.total || 0)
    };
    // Avoid duplicate past_orders if already appended
    const exists = profile.past_orders.some(o => o.id === newOrder.id);
    if (!exists) {
      profile.past_orders.unshift(newOrder);
      // Keep last 10 past orders
      if (profile.past_orders.length > 10) {
        profile.past_orders = profile.past_orders.slice(0, 10);
      }
    }
  }

  saveProfile(profile);
  return profile;
}

export function getSettings(defaults = {}) {
  const storage = getStorage();
  const defaultSettings = {
    tts_pace: 1.0,
    tts_speaker_te: 'ananya',
    tts_speaker_en: 'meera',
    speechThreshold: 0.6,
    bargeinThreshold: 0.8,
    bargeinMinMs: 350,
    endSilenceMs: 700,
    negativeSpeechThreshold: 0.3,
    prerollMs: 300,
    duckVolume: 0.2,
    ...defaults
  };

  if (!storage) return defaultSettings;

  try {
    const raw = storage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) return defaultSettings;
    const parsed = JSON.parse(raw);
    return { ...defaultSettings, ...parsed };
  } catch (err) {
    console.warn('Failed to parse stored settings:', err);
    return defaultSettings;
  }
}

export function saveSettings(settings) {
  const storage = getStorage();
  if (!storage) return;

  try {
    storage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
  } catch (err) {
    console.warn('Failed to save settings:', err);
  }
}

export function clearAllData() {
  const storage = getStorage();
  if (!storage) return;

  for (const key of Object.values(STORAGE_KEYS)) {
    storage.removeItem(key);
  }
}
