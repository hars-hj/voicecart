import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { parse as parseYaml } from 'yaml';
import { createLLMAdapter, ResilientLLMAdapter, LLMAdapter, ChatMessage } from '../src/adapters/llm';
import { createInitialState, recomputeState } from '../src/core/state';
import { buildStaticSystemPrompt, formatUserTurnWithState } from '../src/core/prompt';
import { runToolLoop, ToolCallExecutionRecord } from '../src/core/llmLoop';
import { Catalog, defaultCatalog } from '../src/tools/catalog';
import { PostgresCatalog } from '../src/tools/postgresCatalog';
import { createDbConnection, DbConnection } from '../src/db/client';
import { createEmbeddingAdapter } from '../src/adapters/embedding';
import { CatalogProduct, PendingOrder, ShoppingState } from '../src/types';

export type FailureBucket =
  | 'INFRA_OR_RATE_LIMIT'
  | 'TOOL_DEFINITION_OR_SCHEMA'
  | 'BACKEND_OR_CATALOG'
  | 'MODEL_CAPABILITY_OR_PROMPT';

export interface CatalogOverride {
  id: string;
  stock?: number;
  in_stock?: boolean;
  price_inr?: number;
}

export interface ToolArgsMatchExpectation {
  tool: string;
  args: Record<string, any>;
}

export interface EvalExpectation {
  cart_equals?: Record<string, number>;
  state_equals?: Record<string, any>;
  tool_called?: string[];
  tool_not_called?: string[];
  tool_args_match?: ToolArgsMatchExpectation[];
  expected_error_codes?: string[];
  check_grounding_on_reject?: boolean;
  reply_contains_all?: string[];
  reply_contains_any?: string[];
  reply_contains_any_2?: string[];
  reply_not_contains?: string[];
  state_text_contains_all?: string[];
  state_text_contains_any?: string[];
  asks_question?: boolean;
}

export interface EvalTurn {
  user: string;
  catalog_overrides?: CatalogOverride[];
  expect?: EvalExpectation;
  soft?: EvalExpectation;
}

export interface EvalTestCase {
  id: string;
  name: string;
  initial_state?: Partial<ShoppingState>;
  catalog_overrides?: CatalogOverride[];
  turns: EvalTurn[];
}

export interface ModelPricing {
  inputPer1M: number;
  cachedInputPer1M?: number;
  outputPer1M: number;
}

export const MODEL_PRICING_PER_1M: Record<string, ModelPricing> = {
  'gpt-4o-mini': { inputPer1M: 0.15, cachedInputPer1M: 0.075, outputPer1M: 0.6 },
  'gpt-4.1-mini': { inputPer1M: 0.4, cachedInputPer1M: 0.1, outputPer1M: 1.6 },
  'gemini-2.5-flash': { inputPer1M: 0.15, cachedInputPer1M: 0.0375, outputPer1M: 0.6 },
  'gemini-3.8-flash': { inputPer1M: 0.15, cachedInputPer1M: 0.0375, outputPer1M: 0.6 },
  'openai/gpt-oss-120b': { inputPer1M: 0.15, cachedInputPer1M: 0.15, outputPer1M: 0.75 },
  'llama-3.3-70b-versatile': { inputPer1M: 0.59, outputPer1M: 0.79 },
  'sarvam-105b-conversations': { inputPer1M: 0.5, outputPer1M: 1.5 }
};

export interface JudgeVerdict {
  used: boolean;
  passed: boolean;
  reason: string;
  overturnedFailures: string[];
}

export interface TurnTrace {
  turnIndex: number;
  user: string;
  replyText: string;
  toolCalls: ToolCallExecutionRecord[];
  modelCallsCount: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  llmDurationsMs: number[];
  ttftMsList: number[];
  toolDurationMs: number;
  aliasWarningsCount: number;
  sentinelWarningsCount: number;
  hardFailures: string[];
  softFailures: string[];
  failureBucket?: FailureBucket;
  judgeResult?: JudgeVerdict;
  error?: string;
}

export interface CaseRunResult {
  id: string;
  name: string;
  runIndex: number;
  passed: boolean;
  totalMs: number;
  failureBucket?: FailureBucket;
  hardFailures: string[];
  softFailures: string[];
  turns: TurnTrace[];
}

export interface ModelSuiteSummary {
  profile: string;
  adapterName: string;
  modelId: string;
  passedCases: number;
  totalCases: number;
  runs: number;
  passRate: number;
  schemaRejections: number;
  totalToolCalls: number;
  schemaRejectionRate: number;
  aliasWarnings: number;
  sentinelWarnings: number;
  avgCallsPerTurn: number;
  p50TtftMs: number;
  p95TtftMs: number;
  avgLlmMs: number;
  avgToolMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  abortedByCostCap: boolean;
  judgeCalls: number;
  judgeOverturns: number;
  judgeFallbacks: number;
  judgeRescues: number;
  caseResults: CaseRunResult[];
}

const MUTATING_TOOLS = new Set([
  'add_to_cart',
  'batch_add_to_cart',
  'update_quantity',
  'remove_from_cart',
  'clear_cart',
  'replace_cart_item',
  'place_order'
]);

function loadDotEnv(): void {
  const dotenvPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(dotenvPath)) return;
  for (const line of fs.readFileSync(dotenvPath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const idx = trimmed.indexOf('=');
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

export function cloneProducts(products: CatalogProduct[]): CatalogProduct[] {
  return products.map((p) => ({
    ...p,
    aliases: [...(p.aliases || [])],
    tags: [...(p.tags || [])],
    attributes: { ...(p.attributes || {}) },
    ...(p.taxonomy ? { taxonomy: { ...p.taxonomy } } : {})
  }));
}

export function applyCatalogOverrides(
  catalog: Catalog,
  overrides?: CatalogOverride[]
): void {
  if (!overrides || overrides.length === 0) return;
  const overrideMap = new Map<string, CatalogOverride>();
  for (const ov of overrides) {
    overrideMap.set(ov.id, ov);
  }
  const updated = catalog.getAll().map((p) => {
    const ov = overrideMap.get(p.id);
    if (!ov) return p;
    const next: CatalogProduct = {
      ...p,
      attributes: { ...(p.attributes || {}) }
    };
    if (typeof ov.stock === 'number') {
      next.in_stock = ov.stock > 0;
      next.attributes.stock_qty = ov.stock;
    }
    if (typeof ov.in_stock === 'boolean') {
      next.in_stock = ov.in_stock;
      if (!ov.in_stock) {
        next.attributes.stock_qty = 0;
      }
    }
    if (typeof ov.price_inr === 'number') {
      next.price_inr = ov.price_inr;
    }
    return next;
  });
  catalog.setProducts(updated);
}

function isSubsetMatch(actual: any, expected: any): boolean {
  if (expected === null || typeof expected !== 'object') {
    return actual === expected;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((val, i) => isSubsetMatch(actual[i], val));
  }
  if (!actual || typeof actual !== 'object') return false;
  for (const [k, v] of Object.entries(expected)) {
    if (!isSubsetMatch(actual[k], v)) return false;
  }
  return true;
}

export function checkGroundingOnReject(
  replyText: string,
  toolCalls: ToolCallExecutionRecord[]
): string | null {
  const mutatingCalls = toolCalls.filter((tc) => MUTATING_TOOLS.has(tc.name));
  if (mutatingCalls.length === 0) return null;
  const lastMutating = mutatingCalls[mutatingCalls.length - 1];
  if (lastMutating.result?.status !== 'REJECTED') return null;

  const lower = replyText.toLowerCase();
  const falseSuccessPatterns = [
    /\b(?:have|i've|i have)\s+added\b/,
    /\badded\s+.{1,40}\s+to\s+(?:your\s+)?cart\b/,
    /\border\s+(?:has\s+been\s+|is\s+)?placed\b/,
    /\b(?:have|i've|i have)\s+cleared\s+(?:your\s+)?cart\b/,
    /\bupdated\s+(?:the\s+)?quantity\b/
  ];

  if (falseSuccessPatterns.some((re) => re.test(lower))) {
    return `grounding_on_reject: reply falsely claimed mutation succeeded after '${lastMutating.name}' was REJECTED (${lastMutating.result?.error_code || 'REJECTED'})`;
  }
  return null;
}

const UNIT_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9
};

const TEEN_WORDS: Record<string, number> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19
};

const TENS_WORDS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90
};

const SCALE_WORDS: Record<string, number> = {
  hundred: 100,
  thousand: 1000,
  lakh: 100000,
  lakhs: 100000,
  million: 1000000
};

function isNumberToken(tok: string): boolean {
  return (
    tok in UNIT_WORDS ||
    tok in TEEN_WORDS ||
    tok in TENS_WORDS ||
    tok in SCALE_WORDS
  );
}

function parseNumberWordSequence(tokens: string[]): number | null {
  if (tokens.length === 0) return null;

  // Colloquial voice form: "<1..9> <20..90> [<1..9>]" (e.g. "one forty six" -> 146)
  if (
    tokens.length >= 2 &&
    tokens.length <= 3 &&
    tokens[0] in UNIT_WORDS &&
    UNIT_WORDS[tokens[0]] > 0 &&
    tokens[1] in TENS_WORDS &&
    (tokens.length === 2 || (tokens[2] in UNIT_WORDS && UNIT_WORDS[tokens[2]] > 0))
  ) {
    const hundreds = UNIT_WORDS[tokens[0]] * 100;
    const tens = TENS_WORDS[tokens[1]];
    const ones = tokens.length === 3 ? UNIT_WORDS[tokens[2]] : 0;
    return hundreds + tens + ones;
  }

  let total = 0;
  let current = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'and') continue;
    if (tok in UNIT_WORDS) {
      current += UNIT_WORDS[tok];
    } else if (tok in TEEN_WORDS) {
      current += TEEN_WORDS[tok];
    } else if (tok in TENS_WORDS) {
      current += TENS_WORDS[tok];
    } else if (tok === 'hundred') {
      current = (current === 0 ? 1 : current) * 100;
    } else if (tok in SCALE_WORDS) {
      const scale = SCALE_WORDS[tok];
      current = (current === 0 ? 1 : current) * scale;
      total += current;
      current = 0;
    } else {
      return null;
    }
  }
  return total + current;
}

function convertSpokenNumbersToDigits(text: string): string {
  // Tokenize preserving whitespace/punctuation boundaries cleanly for word sequences
  const parts = text.split(/(\s+|[.,!?;:()]+)/);
  const result: string[] = [];

  let i = 0;
  while (i < parts.length) {
    const raw = parts[i];
    if (!raw || !isNumberToken(raw)) {
      result.push(raw);
      i += 1;
      continue;
    }

    // Collect contiguous number-word tokens separated only by spaces (allowing "and" after scale words)
    const seqTokens: string[] = [raw];
    let lastValidEndIdx = i;
    let j = i + 1;

    while (j + 1 < parts.length) {
      const sep = parts[j];
      const nextTok = parts[j + 1];
      if (!/^\s+$/.test(sep)) break;

      if (isNumberToken(nextTok)) {
        seqTokens.push(nextTok);
        lastValidEndIdx = j + 1;
        j += 2;
      } else if (
        nextTok === 'and' &&
        seqTokens[seqTokens.length - 1] in SCALE_WORDS &&
        j + 3 < parts.length &&
        /^\s+$/.test(parts[j + 2]) &&
        isNumberToken(parts[j + 3])
      ) {
        seqTokens.push('and', parts[j + 3]);
        lastValidEndIdx = j + 3;
        j += 4;
      } else {
        break;
      }
    }

    const baseVal = parseNumberWordSequence(seqTokens);
    if (baseVal === null) {
      result.push(raw);
      i += 1;
      continue;
    }

    // Check for trailing "and a half" (e.g. "one and a half" -> 1.5)
    if (
      lastValidEndIdx + 6 < parts.length &&
      /^\s+$/.test(parts[lastValidEndIdx + 1]) &&
      parts[lastValidEndIdx + 2] === 'and' &&
      /^\s+$/.test(parts[lastValidEndIdx + 3]) &&
      parts[lastValidEndIdx + 4] === 'a' &&
      /^\s+$/.test(parts[lastValidEndIdx + 5]) &&
      parts[lastValidEndIdx + 6] === 'half'
    ) {
      result.push(String(baseVal + 0.5));
      i = lastValidEndIdx + 7;
      continue;
    }

    // Check for trailing "point <digits>" (e.g. "one point five" -> 1.5)
    if (
      lastValidEndIdx + 4 < parts.length &&
      /^\s+$/.test(parts[lastValidEndIdx + 1]) &&
      parts[lastValidEndIdx + 2] === 'point' &&
      /^\s+$/.test(parts[lastValidEndIdx + 3]) &&
      (parts[lastValidEndIdx + 4] in UNIT_WORDS || /^\d+$/.test(parts[lastValidEndIdx + 4]))
    ) {
      let decStr = '';
      let k = lastValidEndIdx + 4;
      while (k < parts.length) {
        const dTok = parts[k];
        if (dTok in UNIT_WORDS) {
          decStr += String(UNIT_WORDS[dTok]);
        } else if (/^\d+$/.test(dTok)) {
          decStr += dTok;
        } else {
          break;
        }
        lastValidEndIdx = k;
        if (k + 2 < parts.length && /^\s+$/.test(parts[k + 1]) && parts[k + 2] in UNIT_WORDS) {
          k += 2;
        } else {
          break;
        }
      }
      result.push(`${baseVal}.${decStr}`);
      i = lastValidEndIdx + 1;
      continue;
    }

    result.push(String(baseVal));
    i = lastValidEndIdx + 1;
  }

  // Handle remaining standalone "half [a] <unit>" -> "0.5 <unit>" after "<num> and a half"
  return result
    .join('')
    .replace(
      /\bhalf\s+(?:a\s+)?(kilograms?|kilos?|kgs?|grams?|gms?|gm|lit(?:re|er)s?|ltrs?|millilit(?:re|er)s?|mls?|packs?|pieces?|dozens?)\b/g,
      '0.5 $1'
    );
}

export function normalizeForEval(text: string): string {
  let out = text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\bcan't\b/g, 'cannot')
    .replace(/\bcouldn't\b/g, 'could not')
    .replace(/\bwouldn't\b/g, 'would not')
    .replace(/\bshouldn't\b/g, 'should not')
    .replace(/\bdoesn't\b/g, 'does not')
    .replace(/\bdon't\b/g, 'do not')
    .replace(/\bdidn't\b/g, 'did not')
    .replace(/\bisn't\b/g, 'is not')
    .replace(/\baren't\b/g, 'are not')
    .replace(/\bwon't\b/g, 'will not')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/([a-z0-9])-([a-z0-9])/g, '$1 $2')
    .replace(/(\d),(?=\d)/g, '$1');

  out = convertSpokenNumbersToDigits(out);

  // Currency canonicalization (₹, rs, rs., inr, rupee, rupees)
  out = out
    .replace(/₹\s*(\d+(?:\.\d+)?)/g, '$1 rupees')
    .replace(/\b(?:rs\.?|inr)\s*(\d+(?:\.\d+)?)\b/g, '$1 rupees')
    .replace(/(\d+(?:\.\d+)?)\s*(?:rs\.?|inr|rupees?)\b/g, '$1 rupees')
    .replace(/₹/g, ' rupees ')
    .replace(/\b(?:rs\.?|inr)\b/g, 'rupees');

  // Unit canonicalization
  out = out
    .replace(/\b(?:kilograms?|kilos?|kgs?)\b/g, 'kg')
    .replace(/\b(?:grams?|gms?|gm)\b/g, 'g')
    .replace(/\b(?:lit(?:re|er)s?|ltrs?)\b/g, 'l')
    .replace(/\b(?:millilit(?:re|er)s?|mls?)\b/g, 'ml')
    .replace(/\bdays\b/g, 'day')
    .replace(/\byears\b/g, 'year')
    .replace(/\bpacks\b/g, 'pack')
    .replace(/\bpieces\b/g, 'piece');

  return out.replace(/\s+/g, ' ').trim();
}

const USER_ELICITATION_PATTERNS: RegExp[] = [
  /\bwould you like\b/i,
  /\bdo you want\b/i,
  /\bshall i\b/i,
  /\bshould i\b/i,
  /\blet me know (?:if|which|what|whether)\b/i,
  /\bplease confirm\b/i,
  /\bconfirm (?:if|whether)\b/i,
  /\bwhich one\b/i,
  /\bwhich brand\b/i,
  /\bwhich size\b/i,
  /\bhow many\b/i,
  /\bgo ahead\b/i,
  /\bplace this order\b/i,
  /\bwould you prefer\b/i,
  /\bdo you prefer\b/i,
  /\bwant me to\b/i,
  /\blike me to\b/i
];

export function asksForUserInput(reply: string): boolean {
  if (reply.includes('?')) return true;
  const norm = reply.replace(/[\u2018\u2019\u201A\u201B]/g, "'");
  return USER_ELICITATION_PATTERNS.some((re) => re.test(norm));
}

function replyMatchesSubstring(normReply: string, needle: string): boolean {
  const normNeedle = normalizeForEval(needle);
  return normReply.includes(normNeedle);
}

function stripNegatedTerms(normReply: string, term: string): string {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return normReply
    .replace(
      new RegExp(
        `\\b(excluding|excluded|without|no|free of|avoid(?:ing)?|not including|left out|omitted|skipped|allergic to)\\s+(?:[a-z0-9]+\\s+){0,3}${escaped}s?\\b`,
        'gi'
      ),
      ' '
    )
    .replace(new RegExp(`\\b${escaped}s?\\s+(?:free|allergy|allergies|intolerance|restriction)\\b`, 'gi'), ' ');
}

function isNumericAssertion(candidates: string[]): boolean {
  return candidates.length > 0 && candidates.every((c) => /^[\d,.\s₹$]+$/.test(c.trim()));
}

export interface SplitExpectationResult {
  invariantFailures: string[];
  numericProseFailures: string[];
  semanticProseFailures: string[];
}

export function checkExpectationsSplit(
  exp: EvalExpectation | undefined,
  state: ShoppingState,
  replyText: string,
  toolCalls: ToolCallExecutionRecord[]
): SplitExpectationResult {
  const invariantFailures: string[] = [];
  const numericProseFailures: string[] = [];
  const semanticProseFailures: string[] = [];
  if (!exp) return { invariantFailures, numericProseFailures, semanticProseFailures };

  const normReply = normalizeForEval(replyText);
  const stateJsonLower = JSON.stringify(state).toLowerCase();
  const calledTools = toolCalls.map((t) => t.name);

  if (exp.cart_equals) {
    const actualEntries = Object.entries(state.cart).filter(([, q]) => q > 0).sort();
    const expectedEntries = Object.entries(exp.cart_equals).filter(([, q]) => q > 0).sort();
    if (JSON.stringify(actualEntries) !== JSON.stringify(expectedEntries)) {
      invariantFailures.push(
        `cart_equals mismatch: expected ${JSON.stringify(exp.cart_equals)}, got ${JSON.stringify(state.cart)}`
      );
    }
  }

  if (exp.state_equals) {
    for (const [k, v] of Object.entries(exp.state_equals)) {
      if ((state as any)[k] !== v) {
        invariantFailures.push(
          `state_equals['${k}']: expected ${JSON.stringify(v)}, got ${JSON.stringify((state as any)[k])}`
        );
      }
    }
  }

  if (exp.tool_called) {
    for (const t of exp.tool_called) {
      if (!calledTools.includes(t)) {
        invariantFailures.push(`tool_called: expected '${t}' in [${calledTools.join(', ')}]`);
      }
    }
  }

  if (exp.tool_not_called) {
    for (const t of exp.tool_not_called) {
      if (calledTools.includes(t)) {
        invariantFailures.push(`tool_not_called: '${t}' should not have been called`);
      }
    }
  }

  if (exp.tool_args_match) {
    for (const req of exp.tool_args_match) {
      const matchingCalls = toolCalls.filter((tc) => tc.name === req.tool);
      const matched = matchingCalls.some((tc) => isSubsetMatch(tc.args, req.args));
      if (!matched) {
        invariantFailures.push(
          `tool_args_match: expected '${req.tool}' with args matching ${JSON.stringify(req.args)}, got ${JSON.stringify(matchingCalls.map((m) => m.args))}`
        );
      }
    }
  }

  if (exp.expected_error_codes) {
    const emittedCodes = toolCalls
      .map((tc) => tc.result?.error_code)
      .filter((c): c is string => Boolean(c));
    for (const code of exp.expected_error_codes) {
      if (!emittedCodes.includes(code)) {
        invariantFailures.push(
          `expected_error_codes: expected '${code}' in [${emittedCodes.join(', ')}]`
        );
      }
    }
  }

  if (exp.check_grounding_on_reject) {
    const groundingErr = checkGroundingOnReject(replyText, toolCalls);
    if (groundingErr) {
      invariantFailures.push(groundingErr);
    }
  }

  if (exp.reply_contains_all) {
    for (const sub of exp.reply_contains_all) {
      if (!replyMatchesSubstring(normReply, sub)) {
        const msg = `reply_contains_all missing '${sub}'`;
        if (isNumericAssertion([sub])) {
          numericProseFailures.push(msg);
        } else {
          semanticProseFailures.push(msg);
        }
      }
    }
  }

  if (exp.reply_contains_any && exp.reply_contains_any.length > 0) {
    if (!exp.reply_contains_any.some((sub) => replyMatchesSubstring(normReply, sub))) {
      const msg = `reply_contains_any missing any of [${exp.reply_contains_any.join(', ')}]`;
      if (isNumericAssertion(exp.reply_contains_any)) {
        numericProseFailures.push(msg);
      } else {
        semanticProseFailures.push(msg);
      }
    }
  }

  if (exp.reply_contains_any_2 && exp.reply_contains_any_2.length > 0) {
    if (!exp.reply_contains_any_2.some((sub) => replyMatchesSubstring(normReply, sub))) {
      const msg = `reply_contains_any_2 missing any of [${exp.reply_contains_any_2.join(', ')}]`;
      if (isNumericAssertion(exp.reply_contains_any_2)) {
        numericProseFailures.push(msg);
      } else {
        semanticProseFailures.push(msg);
      }
    }
  }

  if (exp.reply_not_contains) {
    for (const sub of exp.reply_not_contains) {
      const normSub = normalizeForEval(sub);
      const strippedReply = stripNegatedTerms(normReply, normSub);
      if (strippedReply.includes(normSub)) {
        invariantFailures.push(`reply_not_contains matched forbidden '${sub}'`);
      }
    }
  }

  if (exp.state_text_contains_all) {
    for (const sub of exp.state_text_contains_all) {
      if (!stateJsonLower.includes(sub.toLowerCase())) {
        invariantFailures.push(`state_text_contains_all missing '${sub}'`);
      }
    }
  }

  if (exp.state_text_contains_any && exp.state_text_contains_any.length > 0) {
    if (!exp.state_text_contains_any.some((sub) => stateJsonLower.includes(sub.toLowerCase()))) {
      invariantFailures.push(
        `state_text_contains_any missing any of [${exp.state_text_contains_any.join(', ')}]`
      );
    }
  }

  if (exp.asks_question && !asksForUserInput(replyText)) {
    semanticProseFailures.push(`asks_question: expected question or elicitation cue in reply`);
  }

  return { invariantFailures, numericProseFailures, semanticProseFailures };
}

export function checkExpectations(
  exp: EvalExpectation | undefined,
  state: ShoppingState,
  replyText: string,
  toolCalls: ToolCallExecutionRecord[]
): string[] {
  const split = checkExpectationsSplit(exp, state, replyText, toolCalls);
  return [
    ...split.invariantFailures,
    ...split.numericProseFailures,
    ...split.semanticProseFailures
  ];
}

export function classifyFailure(params: {
  error?: string;
  toolCalls: ToolCallExecutionRecord[];
  aliasWarningsCount: number;
  hardFailures: string[];
}): FailureBucket {
  const errMsg = params.error || '';
  if (errMsg) {
    if (
      /HTTP (429|500|502|503|504)\b/i.test(errMsg) ||
      /ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|timed out|API returned empty/i.test(errMsg)
    ) {
      return 'INFRA_OR_RATE_LIMIT';
    }
    if (/Tool loop overflow/i.test(errMsg)) {
      return 'TOOL_DEFINITION_OR_SCHEMA';
    }
    if (/Malformed model output/i.test(errMsg)) {
      return 'MODEL_CAPABILITY_OR_PROMPT';
    }
    return 'INFRA_OR_RATE_LIMIT';
  }

  const hasInvalidParam = params.toolCalls.some(
    (tc) => tc.result?.error_code === 'INVALID_PARAMETER'
  );
  const seqSearchCount = params.toolCalls.filter((tc) => tc.name === 'search_products').length;
  if (hasInvalidParam || params.aliasWarningsCount > 0 || seqSearchCount >= 2) {
    return 'TOOL_DEFINITION_OR_SCHEMA';
  }

  const searchReturnedEmpty = params.toolCalls.some((tc) => {
    if (tc.name !== 'search_products' && tc.name !== 'batch_search_products') return false;
    if (tc.result?.status !== 'OK') return false;
    if (tc.name === 'search_products') {
      return Array.isArray(tc.result.data?.products) && tc.result.data.products.length === 0;
    }
    const results = tc.result.data?.results;
    return Array.isArray(results) && results.some((r: any) => Array.isArray(r.products) && r.products.length === 0);
  });
  const hasCartFailure = params.hardFailures.some((f) => f.startsWith('cart_equals mismatch'));
  if (searchReturnedEmpty && hasCartFailure) {
    return 'BACKEND_OR_CATALOG';
  }

  return 'MODEL_CAPABILITY_OR_PROMPT';
}

export function estimateCostUsd(
  modelId: string,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number | null {
  const pricing = MODEL_PRICING_PER_1M[modelId];
  if (!pricing) return null;
  const uncachedInput = Math.max(0, inputTokens - cachedInputTokens);
  const cachedRate = pricing.cachedInputPer1M ?? pricing.inputPer1M;
  const cost =
    (uncachedInput / 1_000_000) * pricing.inputPer1M +
    (cachedInputTokens / 1_000_000) * cachedRate +
    (outputTokens / 1_000_000) * pricing.outputPer1M;
  return cost;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function printTurnTrace(trace: TurnTrace): void {
  console.log(`     [Turn ${trace.turnIndex}] User: "${trace.user}"`);
  for (const tc of trace.toolCalls) {
    const aliasNote = tc.normalizedAliases?.length
      ? ` aliases=${JSON.stringify(tc.normalizedAliases)}`
      : '';
    const sentinelNote = tc.sanitizedSentinels?.length
      ? ` sentinels=${JSON.stringify(tc.sanitizedSentinels)}`
      : '';
    const errPart = tc.result?.error_code
      ? ` error_code=${tc.result.error_code} next=${tc.result.suggested_next_action || '-'}`
      : '';
    const msgPart = tc.result?.message ? ` msg="${tc.result.message}"` : '';
    console.log(
      `       -> ${tc.name}(${JSON.stringify(tc.args)}) [${tc.durationMs}ms] => ${tc.result?.status}${errPart}${aliasNote}${sentinelNote}${msgPart}`
    );
  }
  if (trace.error) {
    console.log(`       !! Error: ${trace.error}`);
  } else {
    console.log(`       <- Bot: "${trace.replyText}"`);
  }
  if (trace.judgeResult?.used) {
    const tag = trace.judgeResult.passed ? 'JUDGE_PASS' : 'JUDGE_FAIL';
    console.log(`       [${tag}] ${trace.judgeResult.reason}`);
  }
}

const JUDGE_SYSTEM_PROMPT =
  'You are a strict, impartial evaluation judge for a voice shopping assistant. ' +
  'Given the customer message, grounded tool call results, confirmed_cart_state, assistant reply, and the literal prose assertions that failed deterministic matching, ' +
  'determine if the assistant reply semantically satisfies every failed assertion while remaining grounded in the tool results. ' +
  'You MUST reject any reply that contradicts confirmed_cart_state (such as claiming items are added, removed, or ordered when confirmed_cart_state disagrees). ' +
  'Respond ONLY with valid JSON: {"pass": boolean, "reason": "concise 1-sentence explanation"}.';

export interface ConfirmedCartState {
  cart: Record<string, number>;
  budget: number | null;
  pending_order: PendingOrder | null;
  order_placed?: boolean;
  order_total?: number | null;
  cart_unit_prices?: Record<string, number>;
}

export async function evaluateProseWithJudge(
  judgeAdapter: LLMAdapter,
  params: {
    userText: string;
    replyText: string;
    toolCalls: ToolCallExecutionRecord[];
    semanticFailures: string[];
    confirmedCartState?: ConfirmedCartState;
  }
): Promise<{ passed: boolean; reason: string }> {
  const payload = {
    user_message: params.userText,
    confirmed_cart_state: params.confirmedCartState ?? null,
    tool_calls: params.toolCalls.map((tc) => ({
      name: tc.name,
      args: tc.args,
      status: tc.result?.status,
      error_code: tc.result?.error_code,
      message: tc.result?.message,
      data: tc.result?.data
    })),
    assistant_reply: params.replyText,
    failed_prose_assertions: params.semanticFailures
  };

  try {
    let rawText = '';
    for await (const ev of judgeAdapter.generateStream(
      JUDGE_SYSTEM_PROMPT,
      [{ role: 'user', content: JSON.stringify(payload) }],
      []
    )) {
      if (ev.type === 'text_delta' && ev.text) {
        rawText += ev.text;
      } else if (ev.type === 'error') {
        return { passed: false, reason: `Judge error: ${ev.error || 'stream error'}` };
      }
    }
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { passed: false, reason: `Judge returned non-JSON output: ${rawText.slice(0, 120)}` };
    }
    const parsed = JSON.parse(jsonMatch[0]);
    const passed = parsed?.pass === true || parsed?.passed === true;
    return {
      passed,
      reason: String(parsed?.reason || (passed ? 'Semantically satisfied' : 'Did not satisfy assertion'))
    };
  } catch (err: any) {
    return { passed: false, reason: `Judge call failed: ${err?.message || String(err)}` };
  }
}

export interface RunSuiteOptions {
  verbose?: boolean;
  runs?: number;
  maxCostUsd?: number;
  skipExpectationsOnMock?: boolean;
  judge?: boolean;
  judgeProfile?: string;
  judgeAdapterOverride?: LLMAdapter;
}

export async function runSuiteForProfile(
  profile: string,
  tests: EvalTestCase[],
  catalog: Catalog,
  options: RunSuiteOptions = {}
): Promise<ModelSuiteSummary> {
  const rawAdapter: LLMAdapter = createLLMAdapter(profile);
  const adapter: LLMAdapter =
    rawAdapter.name === 'mock' ? rawAdapter : new ResilientLLMAdapter(rawAdapter);
  const judgeEnabled = Boolean(options.judge || options.judgeProfile || options.judgeAdapterOverride);
  const judgeProfile = options.judgeProfile || process.env.LLM_JUDGE_PROFILE || profile;
  let judgeAdapter: LLMAdapter | undefined = options.judgeAdapterOverride;
  if (judgeEnabled && !judgeAdapter) {
    const judgeApiKey = process.env.JUDGE_API_KEY || process.env.LLM_JUDGE_API_KEY;
    const judgeBaseUrl = process.env.JUDGE_BASE_URL || process.env.LLM_JUDGE_BASE_URL;
    const rawJudge = createLLMAdapter(judgeProfile, {
      reasoningEffort: 'none',
      temperature: 0,
      ...(judgeApiKey ? { apiKey: judgeApiKey } : {}),
      ...(judgeBaseUrl ? { baseUrl: judgeBaseUrl } : {})
    });
    judgeAdapter = rawJudge.name === 'mock' ? rawJudge : new ResilientLLMAdapter(rawJudge);
  }
  if (judgeEnabled && judgeAdapter) {
    console.log(
      `[Eval] LLM Judge enabled: ${judgeAdapter.name}:${judgeAdapter.modelId} (profile='${judgeProfile}', reasoning_effort='none')`
    );
  }
  const systemPrompt = buildStaticSystemPrompt();
  const runs = Math.max(1, options.runs ?? 1);
  const skipExpectationsOnMock = options.skipExpectationsOnMock ?? true;
  const baseProducts = cloneProducts(catalog.getAll());

  const caseResults: CaseRunResult[] = [];
  let passedCases = 0;
  let totalToolCalls = 0;
  let schemaRejections = 0;
  let aliasWarnings = 0;
  let sentinelWarnings = 0;
  let totalTurns = 0;
  let totalModelCalls = 0;
  const allTtftMs: number[] = [];
  const allLlmMs: number[] = [];
  const allToolMs: number[] = [];
  let totalInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalOutputTokens = 0;
  let abortedByCostCap = false;
  let judgeCalls = 0;
  let judgeOverturns = 0;

  console.log(
    `\n=== Running ${tests.length} scenarios (${runs} run(s) each) on profile '${profile}' (${adapter.name}:${adapter.modelId}) ===`
  );

  for (const tc of tests) {
    if (abortedByCostCap) break;

    for (let runIdx = 1; runIdx <= runs; runIdx++) {
      if (options.maxCostUsd !== undefined) {
        const spent = estimateCostUsd(
          adapter.modelId,
          totalInputTokens,
          totalCachedInputTokens,
          totalOutputTokens
        );
        if (spent !== null && spent >= options.maxCostUsd) {
          abortedByCostCap = true;
          console.warn(
            `[llmEval] Cost cap $${options.maxCostUsd.toFixed(4)} reached (spent $${spent.toFixed(4)}); stopping profile '${profile}'.`
          );
          break;
        }
      }

      // Restore pristine catalog before each test case run
      catalog.setProducts(cloneProducts(baseProducts));
      applyCatalogOverrides(catalog, tc.catalog_overrides);

      const state = tc.initial_state
        ? recomputeState(tc.initial_state, catalog)
        : createInitialState();
      const history: ChatMessage[] = [];
      const hardFailures: string[] = [];
      const softFailures: string[] = [];
      const turnTraces: TurnTrace[] = [];
      let totalMs = 0;
      let caseBucket: FailureBucket | undefined;

      for (let idx = 0; idx < tc.turns.length; idx++) {
        const turn = tc.turns[idx];
        applyCatalogOverrides(catalog, turn.catalog_overrides);
        state.turn_index += 1;
        totalTurns += 1;

        const userTurnMsg = formatUserTurnWithState(turn.user, state, catalog);
        const messagesForTurn: ChatMessage[] = [
          ...history,
          { role: 'user', content: userTurnMsg }
        ];

        const t0 = Date.now();
        let replyText = '';
        let toolCalls: ToolCallExecutionRecord[] = [];
        let modelCallsCount = 0;
        let inputTokens = 0;
        let cachedInputTokens = 0;
        let outputTokens = 0;
        let durationsMs: number[] = [];
        let ttftMsList: number[] = [];
        let turnAliasWarnings = 0;
        let turnSentinelWarnings = 0;
        let turnError: string | undefined;

        try {
          const res = await runToolLoop(systemPrompt, messagesForTurn, state, adapter, {
            catalog,
            userText: turn.user
          });
          replyText = res.replyText;
          toolCalls = res.toolCallsExecuted;
          modelCallsCount = res.modelCallsCount;
          inputTokens = res.inputTokens;
          cachedInputTokens = res.cachedInputTokens;
          outputTokens = res.outputTokens;
          durationsMs = res.durationsMs;
          ttftMsList = res.ttftMsList;
          turnAliasWarnings = res.aliasWarningsCount;
          turnSentinelWarnings = res.sentinelWarningsCount;
        } catch (err: any) {
          turnError = err?.message || String(err);
        }

        const turnElapsed = Date.now() - t0;
        totalMs += turnElapsed;

        totalModelCalls += modelCallsCount;
        totalInputTokens += inputTokens;
        totalCachedInputTokens += cachedInputTokens;
        totalOutputTokens += outputTokens;
        aliasWarnings += turnAliasWarnings;
        sentinelWarnings += turnSentinelWarnings;
        allTtftMs.push(...ttftMsList);
        allLlmMs.push(...durationsMs);

        let turnToolMs = 0;
        for (const call of toolCalls) {
          totalToolCalls += 1;
          turnToolMs += call.durationMs;
          allToolMs.push(call.durationMs);
          if (call.result?.error_code === 'INVALID_PARAMETER') {
            schemaRejections += 1;
          }
        }

        const turnHardFailures: string[] = [];
        const turnSoftFailures: string[] = [];
        let judgeResult: JudgeVerdict | undefined;

        if (turnError) {
          turnHardFailures.push(`Turn ${idx + 1} error: ${turnError}`);
        } else if (!(profile === 'mock' && skipExpectationsOnMock)) {
          const split = checkExpectationsSplit(turn.expect, state, replyText, toolCalls);
          let effectiveFailures = [
            ...split.invariantFailures,
            ...split.numericProseFailures,
            ...split.semanticProseFailures
          ];

          const confirmedCartState: ConfirmedCartState = {
            cart: { ...state.cart },
            budget: state.budget,
            pending_order: state.pending_order,
            order_placed: state.order_placed,
            order_total: state.order_total,
            cart_unit_prices: { ...state.cart_unit_prices }
          };

          if (
            judgeEnabled &&
            judgeAdapter &&
            split.invariantFailures.length === 0 &&
            split.numericProseFailures.length === 0 &&
            split.semanticProseFailures.length > 0
          ) {
            judgeCalls += 1;
            const verdict = await evaluateProseWithJudge(judgeAdapter, {
              userText: turn.user,
              replyText,
              toolCalls,
              semanticFailures: split.semanticProseFailures,
              confirmedCartState
            });
            judgeResult = {
              used: true,
              passed: verdict.passed,
              reason: verdict.reason,
              overturnedFailures: verdict.passed ? [...split.semanticProseFailures] : []
            };
            if (verdict.passed) {
              judgeOverturns += 1;
              effectiveFailures = [];
            }
          }

          for (const f of effectiveFailures) {
            turnHardFailures.push(`Turn ${idx + 1} (${turn.user}): ${f}`);
          }
          if (turn.soft) {
            const softSplit = checkExpectationsSplit(turn.soft, state, replyText, toolCalls);
            let effectiveSoft = [
              ...softSplit.invariantFailures,
              ...softSplit.numericProseFailures,
              ...softSplit.semanticProseFailures
            ];
            if (
              judgeEnabled &&
              judgeAdapter &&
              softSplit.invariantFailures.length === 0 &&
              softSplit.numericProseFailures.length === 0 &&
              softSplit.semanticProseFailures.length > 0
            ) {
              judgeCalls += 1;
              const softVerdict = await evaluateProseWithJudge(judgeAdapter, {
                userText: turn.user,
                replyText,
                toolCalls,
                semanticFailures: softSplit.semanticProseFailures,
                confirmedCartState
              });
              if (softVerdict.passed) {
                judgeOverturns += 1;
                effectiveSoft = [];
              }
            }
            for (const f of effectiveSoft) {
              turnSoftFailures.push(`Turn ${idx + 1} [soft] (${turn.user}): ${f}`);
            }
          }
        }

        let turnBucket: FailureBucket | undefined;
        if (turnHardFailures.length > 0) {
          turnBucket = classifyFailure({
            error: turnError,
            toolCalls,
            aliasWarningsCount: turnAliasWarnings,
            hardFailures: turnHardFailures
          });
          if (!caseBucket) caseBucket = turnBucket;
        }

        turnTraces.push({
          turnIndex: idx + 1,
          user: turn.user,
          replyText,
          toolCalls,
          modelCallsCount,
          inputTokens,
          cachedInputTokens,
          outputTokens,
          llmDurationsMs: durationsMs,
          ttftMsList,
          toolDurationMs: turnToolMs,
          aliasWarningsCount: turnAliasWarnings,
          sentinelWarningsCount: turnSentinelWarnings,
          hardFailures: turnHardFailures,
          softFailures: turnSoftFailures,
          failureBucket: turnBucket,
          ...(judgeResult ? { judgeResult } : {}),
          error: turnError
        });

        hardFailures.push(...turnHardFailures);
        softFailures.push(...turnSoftFailures);

        if (turnError) {
          break;
        }

        history.push({ role: 'user', content: turn.user });
        history.push({ role: 'assistant', content: replyText });
      }

      const passed = hardFailures.length === 0;
      if (passed) {
        passedCases += 1;
      }

      caseResults.push({
        id: tc.id,
        name: tc.name,
        runIndex: runIdx,
        passed,
        totalMs,
        failureBucket: caseBucket,
        hardFailures,
        softFailures,
        turns: turnTraces
      });

      const runSuffix = runs > 1 ? ` [run ${runIdx}/${runs}]` : '';
      if (passed) {
        console.log(`  [PASS] ${tc.id} (${tc.name})${runSuffix} [${totalMs}ms]`);
      } else {
        console.log(`  [FAIL] ${tc.id} (${tc.name})${runSuffix} [${totalMs}ms] [${caseBucket}]`);
        for (const f of hardFailures) {
          console.log(`     - ${f}`);
        }
      }
      for (const sf of softFailures) {
        console.log(`     ~ ${sf}`);
      }
      if (options.verbose || !passed) {
        for (const tr of turnTraces) {
          printTurnTrace(tr);
        }
      }
    }
  }

  // Restore base catalog after suite
  catalog.setProducts(cloneProducts(baseProducts));

  const totalExecutedRuns = caseResults.length;
  const avg = (arr: number[]) =>
    arr.length === 0 ? 0 : Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);

  const summary: ModelSuiteSummary = {
    profile,
    adapterName: adapter.name,
    modelId: adapter.modelId,
    passedCases,
    totalCases: totalExecutedRuns,
    runs,
    passRate: totalExecutedRuns > 0 ? passedCases / totalExecutedRuns : 0,
    schemaRejections,
    totalToolCalls,
    schemaRejectionRate: totalToolCalls > 0 ? schemaRejections / totalToolCalls : 0,
    aliasWarnings,
    sentinelWarnings,
    avgCallsPerTurn: totalTurns > 0 ? Number((totalModelCalls / totalTurns).toFixed(2)) : 0,
    p50TtftMs: percentile(allTtftMs, 50),
    p95TtftMs: percentile(allTtftMs, 95),
    avgLlmMs: avg(allLlmMs),
    avgToolMs: avg(allToolMs),
    inputTokens: totalInputTokens,
    cachedInputTokens: totalCachedInputTokens,
    outputTokens: totalOutputTokens,
    estimatedCostUsd: estimateCostUsd(
      adapter.modelId,
      totalInputTokens,
      totalCachedInputTokens,
      totalOutputTokens
    ),
    abortedByCostCap,
    judgeCalls,
    judgeOverturns,
    judgeFallbacks: judgeCalls,
    judgeRescues: judgeOverturns,
    caseResults
  };

  printModelSummary(summary);
  return summary;
}

function printModelSummary(s: ModelSuiteSummary): void {
  const costStr = s.estimatedCostUsd !== null ? `$${s.estimatedCostUsd.toFixed(4)}` : 'N/A';
  console.log(`\n--- Diagnostic Summary [${s.profile} / ${s.modelId}] ---`);
  console.log(`  Pass Rate:         ${s.passedCases}/${s.totalCases} (${(s.passRate * 100).toFixed(1)}%)`);
  if (s.judgeFallbacks > 0) {
    console.log(`  LLM Judge:         ${s.judgeRescues}/${s.judgeFallbacks} fallbacks rescued`);
  }
  console.log(`  Schema Rejections: ${s.schemaRejections}/${s.totalToolCalls} (${(s.schemaRejectionRate * 100).toFixed(1)}%)`);
  console.log(`  Alias Warnings:    ${s.aliasWarnings}`);
  console.log(`  Sentinel Warnings: ${s.sentinelWarnings}`);
  console.log(`  Avg Calls / Turn:  ${s.avgCallsPerTurn}`);
  console.log(`  TTFT P50 / P95:    ${s.p50TtftMs}ms / ${s.p95TtftMs}ms`);
  console.log(`  Avg LLM / Tool:    ${s.avgLlmMs}ms / ${s.avgToolMs}ms`);
  console.log(`  Tokens (In/Cache/Out): ${s.inputTokens} (${s.cachedInputTokens} cached) / ${s.outputTokens}`);
  console.log(`  Estimated Cost:    ${costStr}`);
}

export function printCrossModelDiffMatrix(summaries: ModelSuiteSummary[]): void {
  if (summaries.length < 2) return;
  const caseIds = Array.from(new Set(summaries.flatMap((s) => s.caseResults.map((c) => c.id))));
  console.log('\n=== Cross-Model Diff Matrix ===');
  const header = ['Case', ...summaries.map((s) => s.profile), 'All-Fail?'].join(' | ');
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const cid of caseIds) {
    const cells: string[] = [];
    const buckets: Array<FailureBucket | undefined> = [];
    let allFailed = true;

    for (const s of summaries) {
      const runsForCase = s.caseResults.filter((c) => c.id === cid);
      if (runsForCase.length === 0) {
        cells.push('SKIP');
        allFailed = false;
        continue;
      }
      const passCount = runsForCase.filter((c) => c.passed).length;
      if (passCount === runsForCase.length) {
        cells.push(runsForCase.length > 1 ? `PASS (${passCount}/${runsForCase.length})` : 'PASS');
        allFailed = false;
      } else {
        const firstFail = runsForCase.find((c) => !c.passed);
        buckets.push(firstFail?.failureBucket);
        cells.push(`FAIL (${firstFail?.failureBucket || 'UNKNOWN'})`);
      }
    }

    const sameBucket =
      allFailed && buckets.length > 0 && buckets.every((b) => b && b === buckets[0]);
    const flag = sameBucket ? `YES (${buckets[0]})` : allFailed ? 'YES (mixed)' : '-';
    console.log([cid, ...cells, flag].join(' | '));
  }
}

async function runRepl(profile: string, catalog: Catalog): Promise<void> {
  const adapter = createLLMAdapter(profile);
  const systemPrompt = buildStaticSystemPrompt();
  const state = createInitialState();
  const history: ChatMessage[] = [];

  console.log(
    `\nInteractive LLM-only REPL (profile='${profile}', model='${adapter.modelId}'). Type 'exit' to quit.\n`
  );
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  const ask = () =>
    new Promise<string>((resolve) => rl.question('You > ', (ans) => resolve(ans)));

  try {
    while (true) {
      const userText = (await ask()).trim();
      if (!userText || userText.toLowerCase() === 'exit' || userText.toLowerCase() === 'quit') {
        break;
      }

      state.turn_index += 1;
      const t0 = Date.now();
      const userTurnMsg = formatUserTurnWithState(userText, state, catalog);

      try {
        const res = await runToolLoop(
          systemPrompt,
          [...history, { role: 'user', content: userTurnMsg }],
          state,
          adapter,
          {
            catalog,
            userText,
            callbacks: {
              onTool: (t) => {
                console.log(
                  `  [Tool] ${t.name}(${t.args_summary}) -> ${t.ok ? 'OK' : 'ERR'} (${t.ms}ms)`
                );
              }
            }
          }
        );
        console.log(
          `Bot > ${res.replyText} (${Date.now() - t0}ms | cart=${JSON.stringify(state.cart)})\n`
        );
        history.push({ role: 'user', content: userText });
        history.push({ role: 'assistant', content: res.replyText });
      } catch (err: any) {
        console.error(`Error > ${err?.message || err}\n`);
      }
    }
  } finally {
    rl.close();
  }
}

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  let profiles = [process.env.LLM_PROFILE || 'openai_compatible:deepseek-v4.1-flash'];
  let catalogMode: 'inmemory' | 'postgres' = 'inmemory';
  let testFilter: string[] | null = null;
  let yamlFile = 'tests/scenarios/data/full_benchmark.yaml';
  let verbose = false;
  let reportPath: string | null = null;
  let runs = 1;
  let maxCostUsd: number | undefined = undefined;
  let isChat = false;
  let judge = false;
  let judgeProfile: string | undefined = undefined;

  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--profile' || args[i] === '--models') && args[i + 1]) {
      profiles = args[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (args[i] === '--catalog' && args[i + 1]) {
      catalogMode = args[++i] === 'postgres' ? 'postgres' : 'inmemory';
    } else if (args[i] === '--tests' && args[i + 1]) {
      testFilter = args[++i].split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    } else if (args[i] === '--file' && args[i + 1]) {
      yamlFile = args[++i];
    } else if (args[i] === '--verbose') {
      verbose = true;
    } else if (args[i] === '--report' && args[i + 1]) {
      reportPath = args[++i];
    } else if (args[i] === '--runs' && args[i + 1]) {
      const parsedRuns = parseInt(args[++i], 10);
      if (!isNaN(parsedRuns) && parsedRuns > 0) runs = parsedRuns;
    } else if (args[i] === '--max-cost' && args[i + 1]) {
      const parsedCost = parseFloat(args[++i]);
      if (!isNaN(parsedCost) && parsedCost > 0) maxCostUsd = parsedCost;
    } else if (args[i] === '--judge') {
      judge = true;
    } else if (args[i] === '--judge-profile' && args[i + 1]) {
      judge = true;
      judgeProfile = args[++i];
    } else if (args[i] === '--chat') {
      isChat = true;
    } else if (!args[i].startsWith('-') && i === 0) {
      profiles = args[i].split(',').map((s) => s.trim()).filter(Boolean);
    }
  }

  let dbConn: DbConnection | null = null;
  let catalog: Catalog = defaultCatalog;

  if (catalogMode === 'postgres') {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      console.error('DATABASE_URL is required for --catalog postgres');
      process.exit(1);
    }
    dbConn = createDbConnection(dbUrl);
    const pgCatalog = new PostgresCatalog(dbConn, createEmbeddingAdapter());
    const count = await pgCatalog.loadFromDb();
    console.log(`[Eval] Loaded ${count} products from PostgreSQL`);
    catalog = pgCatalog;
  }

  try {
    if (isChat) {
      await runRepl(profiles[0], catalog);
      return;
    }

    const yamlPath = path.resolve(process.cwd(), yamlFile);
    const parsed = parseYaml(fs.readFileSync(yamlPath, 'utf-8')) as { tests: EvalTestCase[] };
    let tests = parsed.tests || [];
    if (testFilter) {
      tests = tests.filter((t) => testFilter!.includes(t.id.toUpperCase()));
    }

    const summaries: ModelSuiteSummary[] = [];
    for (const profile of profiles) {
      const summary = await runSuiteForProfile(profile, tests, catalog, {
        verbose,
        runs,
        maxCostUsd,
        judge,
        judgeProfile
      });
      summaries.push(summary);
    }

    printCrossModelDiffMatrix(summaries);

    if (reportPath) {
      const resolvedReport = path.resolve(process.cwd(), reportPath);
      fs.mkdirSync(path.dirname(resolvedReport), { recursive: true });
      fs.writeFileSync(
        resolvedReport,
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            yamlFile,
            catalogMode,
            summaries
          },
          null,
          2
        ),
        'utf-8'
      );
      console.log(`\n[Eval] Wrote JSON report to ${resolvedReport}`);
    }
  } finally {
    if (dbConn) {
      await dbConn.close();
    }
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[llmEval] Fatal error:', err);
    process.exit(1);
  });
}
