import { describe, it, expect, beforeEach } from 'vitest';
import {
  getDeviceId,
  getInitialState,
  getConversation,
  saveConversation,
  clearConversation,
  getProfile,
  saveProfile,
  clearProfile,
  updateProfileFromState,
  getSettings,
  saveSettings,
  clearAllData
} from '../../static/js/store.js';

describe('Store & LocalStorage Persistence (static/js/store.js)', () => {
  // Simple in-memory localStorage polyfill for Node test environment
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, val: string) => storageMap.set(key, String(val)),
    removeItem: (key: string) => storageMap.delete(key),
    clear: () => storageMap.clear()
  };

  beforeEach(() => {
    storageMap.clear();
    // @ts-expect-error polyfill global localStorage
    globalThis.localStorage = mockLocalStorage;
  });

  it('generates a stable device ID and stores it in vsa.deviceId', () => {
    const id1 = getDeviceId();
    expect(id1).toBeDefined();
    expect(typeof id1).toBe('string');
    expect(mockLocalStorage.getItem('vsa.deviceId')).toBe(id1);

    const id2 = getDeviceId();
    expect(id2).toBe(id1);
  });

  it('saves, retrieves, and clears conversation state', () => {
    expect(getConversation()).toBeNull();

    const conv = {
      id: 'conv-123',
      startedAt: '2026-11-07T12:00:00Z',
      messages: [{ role: 'user', text: 'hello', ts: '2026-11-07T12:00:01Z' }],
      state: getInitialState()
    };

    saveConversation(conv);
    const loaded = getConversation();
    expect(loaded).toEqual(conv);

    clearConversation();
    expect(getConversation()).toBeNull();
  });

  it('saves, retrieves, and clears customer profile', () => {
    const profile = getProfile();
    expect(profile.past_orders).toEqual([]);
    expect(profile.liked_brands).toEqual([]);

    saveProfile({
      name: 'Ravi',
      diet: 'vegetarian',
      language_pref: 'te',
      liked_brands: ['Heritage'],
      disliked_brands: ['BrandX'],
      past_orders: []
    });

    const loaded = getProfile();
    expect(loaded.name).toBe('Ravi');
    expect(loaded.diet).toBe('vegetarian');
    expect(loaded.language_pref).toBe('te');
    expect(loaded.liked_brands).toContain('Heritage');

    clearProfile();
    expect(getProfile().name).toBeUndefined();
  });

  it('updates profile from state preferences and order_event', () => {
    const state: any = {
      ...getInitialState(),
      cart: { P001: 2, P005: 1 },
      order_total: 350.00,
      preferences: {
        name: 'Anita',
        diet: 'vegan',
        language: 'te',
        liked_brands: ['Fortune'],
        disliked_brands: []
      },
      order_event: {
        order_id: 'ord-999',
        total: 350.00
      }
    };

    const updated = updateProfileFromState(state);
    expect(updated.name).toBe('Anita');
    expect(updated.diet).toBe('vegan');
    expect(updated.language_pref).toBe('te');
    expect(updated.liked_brands).toContain('Fortune');
    expect(updated.past_orders.length).toBe(1);
    expect(updated.past_orders[0].id).toBe('ord-999');
    expect(updated.past_orders[0].total).toBe(350.00);
    expect(updated.past_orders[0].items.length).toBe(2);

    // Standing instructions must NOT be in profile
    expect((updated as any).instructions).toBeUndefined();
  });

  it('handles getSettings and saveSettings with defaults', () => {
    const defaults = getSettings();
    expect(defaults.tts_pace).toBe(1.0);
    expect(defaults.tts_speaker_te).toBe('ananya');

    saveSettings({ tts_pace: 1.2, speechThreshold: 0.03 });
    const loaded = getSettings();
    expect(loaded.tts_pace).toBe(1.2);
    expect(loaded.speechThreshold).toBe(0.03);
  });

  it('clearAllData wipes all vsa.* keys', () => {
    getDeviceId();
    saveConversation({ id: '1', messages: [], state: getInitialState() });
    saveProfile({ name: 'Bob', liked_brands: [], disliked_brands: [], past_orders: [] });
    saveSettings({ tts_pace: 0.9 });

    expect(storageMap.size).toBe(4);
    clearAllData();
    expect(storageMap.size).toBe(0);
  });
});
