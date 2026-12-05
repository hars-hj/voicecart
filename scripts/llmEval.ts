import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { parse as parseYaml } from 'yaml';
import { createLLMAdapter, ResilientLLMAdapter, LLMAdapter, ChatMessage } from '../src/adapters/llm';
import { createInitialState, recomputeState } from '../src/core/state';
import { buildStaticSystemPrompt, formatUserTurnWithState } from '../src/core/prompt';
import { runToolLoop } from '../src/core/llmLoop';
import { Catalog, defaultCatalog } from '../src/tools/catalog';
import { PostgresCatalog } from '../src/tools/postgresCatalog';
import { createDbConnection, DbConnection } from '../src/db/client';
import { createEmbeddingAdapter } from '../src/adapters/embedding';
import { ShoppingState } from '../src/types';

interface EvalExpectation {
  cart_equals?: Record<string, number>;
  state_equals?: Record<string, any>;
  tool_called?: string[];
  tool_not_called?: string[];
  reply_contains_all?: string[];
  reply_contains_any?: string[];
  reply_contains_any_2?: string[];
  reply_not_contains?: string[];
  state_text_contains_all?: string[];
  state_text_contains_any?: string[];
  asks_question?: boolean;
}

interface EvalTurn {
  user: string;
  expect?: EvalExpectation;
}

interface EvalTestCase {
  id: string;
  name: string;
  initial_state?: Partial<ShoppingState>;
  turns: EvalTurn[];
}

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

function checkExpectations(
  exp: EvalExpectation | undefined,
  state: ShoppingState,
  replyText: string,
  calledTools: string[]
): string[] {
  if (!exp) return [];
  const failures: string[] = [];
  const lowerReply = replyText.toLowerCase();
  const stateJsonLower = JSON.stringify(state).toLowerCase();

  if (exp.cart_equals) {
    const actualEntries = Object.entries(state.cart).filter(([, q]) => q > 0).sort();
    const expectedEntries = Object.entries(exp.cart_equals).filter(([, q]) => q > 0).sort();
    if (JSON.stringify(actualEntries) !== JSON.stringify(expectedEntries)) {
      failures.push(
        `cart_equals mismatch: expected ${JSON.stringify(exp.cart_equals)}, got ${JSON.stringify(state.cart)}`
      );
    }
  }

  if (exp.state_equals) {
    for (const [k, v] of Object.entries(exp.state_equals)) {
      if ((state as any)[k] !== v) {
        failures.push(`state_equals['${k}']: expected ${JSON.stringify(v)}, got ${JSON.stringify((state as any)[k])}`);
      }
    }
  }

  if (exp.tool_called) {
    for (const t of exp.tool_called) {
      if (!calledTools.includes(t)) {
        failures.push(`tool_called: expected '${t}' in [${calledTools.join(', ')}]`);
      }
    }
  }

  if (exp.tool_not_called) {
    for (const t of exp.tool_not_called) {
      if (calledTools.includes(t)) {
        failures.push(`tool_not_called: '${t}' should not have been called`);
      }
    }
  }

  if (exp.reply_contains_all) {
    for (const sub of exp.reply_contains_all) {
      if (!lowerReply.includes(sub.toLowerCase())) {
        failures.push(`reply_contains_all missing '${sub}'`);
      }
    }
  }

  if (exp.reply_contains_any && exp.reply_contains_any.length > 0) {
    if (!exp.reply_contains_any.some((sub) => lowerReply.includes(sub.toLowerCase()))) {
      failures.push(`reply_contains_any missing any of [${exp.reply_contains_any.join(', ')}]`);
    }
  }

  if (exp.reply_contains_any_2 && exp.reply_contains_any_2.length > 0) {
    if (!exp.reply_contains_any_2.some((sub) => lowerReply.includes(sub.toLowerCase()))) {
      failures.push(`reply_contains_any_2 missing any of [${exp.reply_contains_any_2.join(', ')}]`);
    }
  }

  if (exp.reply_not_contains) {
    for (const sub of exp.reply_not_contains) {
      if (lowerReply.includes(sub.toLowerCase())) {
        failures.push(`reply_not_contains matched forbidden '${sub}'`);
      }
    }
  }

  if (exp.state_text_contains_all) {
    for (const sub of exp.state_text_contains_all) {
      if (!stateJsonLower.includes(sub.toLowerCase())) {
        failures.push(`state_text_contains_all missing '${sub}'`);
      }
    }
  }

  if (exp.state_text_contains_any && exp.state_text_contains_any.length > 0) {
    if (!exp.state_text_contains_any.some((sub) => stateJsonLower.includes(sub.toLowerCase()))) {
      failures.push(`state_text_contains_any missing any of [${exp.state_text_contains_any.join(', ')}]`);
    }
  }

  if (exp.asks_question && !replyText.includes('?')) {
    failures.push(`asks_question: expected '?' in reply`);
  }

  return failures;
}

async function runSuiteForProfile(
  profile: string,
  tests: EvalTestCase[],
  catalog: Catalog
): Promise<{ passed: number; total: number }> {
  const rawAdapter: LLMAdapter = createLLMAdapter(profile);
  const adapter: LLMAdapter = rawAdapter.name === 'mock' ? rawAdapter : new ResilientLLMAdapter(rawAdapter);
  const systemPrompt = buildStaticSystemPrompt();
  let passed = 0;

  console.log(`\n=== Running ${tests.length} scenarios on profile '${profile}' (${adapter.name}:${adapter.modelId}) ===`);

  for (const tc of tests) {
    const state = tc.initial_state
      ? recomputeState(tc.initial_state, catalog)
      : createInitialState();
    const history: ChatMessage[] = [];
    const testFailures: string[] = [];
    let totalMs = 0;

    for (let idx = 0; idx < tc.turns.length; idx++) {
      const turn = tc.turns[idx];
      state.turn_index += 1;

      const userTurnMsg = formatUserTurnWithState(turn.user, state, catalog);
      const messagesForTurn: ChatMessage[] = [
        ...history,
        { role: 'user', content: userTurnMsg }
      ];

      const t0 = Date.now();
      let replyText = '';
      let calledTools: string[] = [];

      try {
        const res = await runToolLoop(systemPrompt, messagesForTurn, state, adapter, {
          catalog,
          userText: turn.user
        });
        replyText = res.replyText;
        calledTools = res.toolCallsExecuted.map((t) => t.name);
      } catch (err: any) {
        testFailures.push(`Turn ${idx + 1} error: ${err?.message || err}`);
        break;
      }

      totalMs += Date.now() - t0;
      history.push({ role: 'user', content: turn.user });
      history.push({ role: 'assistant', content: replyText });

      if (profile !== 'mock') {
        const turnFailures = checkExpectations(turn.expect, state, replyText, calledTools);
        for (const f of turnFailures) {
          testFailures.push(`Turn ${idx + 1} (${turn.user}): ${f}`);
        }
      }
    }

    if (testFailures.length === 0) {
      passed++;
      console.log(`  ✓ ${tc.id} (${tc.name}) [${totalMs}ms]`);
    } else {
      console.log(`  ✗ ${tc.id} (${tc.name}) [${totalMs}ms]`);
      for (const f of testFailures) {
        console.log(`     - ${f}`);
      }
    }
  }

  console.log(`Summary [${profile}]: ${passed}/${tests.length} passed`);
  return { passed, total: tests.length };
}

async function runRepl(profile: string, catalog: Catalog): Promise<void> {
  const adapter = createLLMAdapter(profile);
  const systemPrompt = buildStaticSystemPrompt();
  const state = createInitialState();
  const history: ChatMessage[] = [];

  console.log(`\nInteractive LLM-only REPL (profile='${profile}', model='${adapter.modelId}'). Type 'exit' to quit.\n`);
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
                console.log(`  [Tool] ${t.name}(${t.args_summary}) -> ${t.ok ? 'OK' : 'ERR'} (${t.ms}ms)`);
              }
            }
          }
        );
        console.log(`Bot > ${res.replyText} (${Date.now() - t0}ms | cart=${JSON.stringify(state.cart)})\n`);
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
  let profiles = [process.env.LLM_PROFILE || 'sarvam_105b_conv'];
  let catalogMode: 'inmemory' | 'postgres' = 'inmemory';
  let testFilter: string[] | null = null;
  let isChat = false;

  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--profile' || args[i] === '--models') && args[i + 1]) {
      profiles = args[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (args[i] === '--catalog' && args[i + 1]) {
      catalogMode = args[++i] === 'postgres' ? 'postgres' : 'inmemory';
    } else if (args[i] === '--tests' && args[i + 1]) {
      testFilter = args[++i].split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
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

    const yamlPath = path.resolve(process.cwd(), 'eval/data/tests.yaml');
    const parsed = parseYaml(fs.readFileSync(yamlPath, 'utf-8')) as { tests: EvalTestCase[] };
    let tests = parsed.tests || [];
    if (testFilter) {
      tests = tests.filter((t) => testFilter!.includes(t.id.toUpperCase()));
    }

    for (const profile of profiles) {
      await runSuiteForProfile(profile, tests, catalog);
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
