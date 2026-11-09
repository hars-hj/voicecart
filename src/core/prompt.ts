import fs from 'fs';
import path from 'path';
import { ShoppingState } from '../types';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { getCartTotal, getCartLines, getRemainingBudget } from '../tools/guards';

export interface InterruptionInfo {
  heard_sentences: number;
  total_sentences: number;
}

export interface PromptOptions {
  mode?: 'codemix' | 'en';
  userLanguage?: 'te' | 'en' | 'mixed';
  profile?: {
    name?: string;
    diet?: string;
    language_pref?: string;
    liked_brands?: string[];
    disliked_brands?: string[];
    past_orders?: Array<{ id: string; ts?: string; items: any[]; total: number }>;
  };
  interrupted?: InterruptionInfo;
  customBasePrompt?: string;
}

let cachedCodemixPrompt: string | null = null;
let cachedEnPrompt: string | null = null;

export function loadBaseSystemPrompt(mode: 'codemix' | 'en' = 'codemix'): string {
  const configDir = path.resolve(process.cwd(), 'config');
  if (mode === 'en') {
    if (!cachedEnPrompt) {
      const p = path.join(configDir, 'system_prompt_en.txt');
      cachedEnPrompt = fs.existsSync(p) ? fs.readFileSync(p, 'utf-8').trim() : '';
    }
    return cachedEnPrompt;
  } else {
    if (!cachedCodemixPrompt) {
      const p = path.join(configDir, 'system_prompt_codemix.txt');
      cachedCodemixPrompt = fs.existsSync(p) ? fs.readFileSync(p, 'utf-8').trim() : '';
    }
    return cachedCodemixPrompt;
  }
}

/**
 * Builds the compact CURRENT_STATE dictionary for the turn (Section 13).
 */
export function buildCurrentStateDict(
  state: ShoppingState,
  catalog: Catalog = defaultCatalog,
  options: PromptOptions = {}
): Record<string, any> {
  const isEn = (options.userLanguage || state.last_user_language || options.mode) === 'en';
  const cartTotal = getCartTotal(state.cart, catalog);
  const remainingBudget = getRemainingBudget(state.budget, cartTotal);
  let cartLines = getCartLines(state.cart, catalog);

  if (isEn) {
    cartLines = cartLines.map((line) => {
      const { name_te, ...rest } = line;
      return rest as any;
    });
  }

  let lastShown = state.last_shown || [];
  if (isEn) {
    lastShown = lastShown.map((item) => {
      const { name_te, ...rest } = item;
      return rest as any;
    });
  }

  const stateDict: Record<string, any> = {
    cart: cartLines,
    cart_total: cartTotal,
    budget: state.budget,
    remaining_budget: remainingBudget,
    preferences: state.preferences || {},
    instructions: state.instructions || [],
    last_shown: lastShown,
    pending_order: state.pending_order,
    user_language: options.userLanguage || state.last_user_language || 'en'
  };

  if (state.last_cart_action) {
    stateDict.last_cart_action = state.last_cart_action;
  }

  // Compact profile inclusion (Section 7.3)
  if (options.profile) {
    const compactProfile: Record<string, any> = {};
    if (options.profile.name) compactProfile.name = options.profile.name;
    if (options.profile.diet) compactProfile.diet = options.profile.diet;
    if (options.profile.language_pref) compactProfile.language_pref = options.profile.language_pref;
    if (options.profile.liked_brands?.length) compactProfile.liked_brands = options.profile.liked_brands;
    if (options.profile.disliked_brands?.length) compactProfile.disliked_brands = options.profile.disliked_brands;
    if (options.profile.past_orders?.length) {
      compactProfile.past_orders = options.profile.past_orders.slice(-3).map((po: any) => {
        if (!isEn || !Array.isArray(po.items)) return po;
        return {
          ...po,
          items: po.items.map((it: any) => {
            if (typeof it === 'object' && it !== null) {
              const { name_te, aliases, aliases_te, ...rest } = it;
              return rest;
            }
            return it;
          })
        };
      });
    }
    if (Object.keys(compactProfile).length > 0) {
      stateDict.profile = compactProfile;
    }
  }

  // Interruption note (Section 7.4)
  if (options.interrupted) {
    stateDict.interruption_note = `The customer interrupted; only the first ${options.interrupted.heard_sentences} of ${options.interrupted.total_sentences} sentences of your previous reply were heard.`;
  }

  return stateDict;
}

/**
 * Builds the complete turn system prompt appending CURRENT_STATE JSON block.
 */
export function buildTurnSystemPrompt(
  state: ShoppingState,
  catalog: Catalog = defaultCatalog,
  options: PromptOptions = {}
): string {
  const isEn = (options.userLanguage || state.last_user_language || options.mode) === 'en';
  const mode = options.mode || (isEn ? 'en' : 'codemix');
  const basePrompt = options.customBasePrompt || loadBaseSystemPrompt(mode);
  const stateDict = buildCurrentStateDict(state, catalog, { ...options, mode, userLanguage: options.userLanguage || (isEn ? 'en' : undefined) });
  const compactJson = JSON.stringify(stateDict);

  return `${basePrompt}\n\nCURRENT_STATE: ${compactJson}`;
}
