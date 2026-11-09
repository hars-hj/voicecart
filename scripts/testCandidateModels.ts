import fs from 'fs';
import { TOOL_DEFINITIONS } from '../src/tools/registry';
import { loadBaseSystemPrompt } from '../src/core/prompt';

const dotenv = fs.readFileSync('.env', 'utf-8');
let keyV1 = '', keyToken = '';
for (const line of dotenv.split('\n')) {
  if (line.startsWith('SCALEMAX_APIKEY_gptmodels=')) keyV1 = line.split('=')[1].trim();
  if (line.startsWith('SCALEMAX_APIKEY=')) keyToken = line.split('=')[1].trim();
}

const systemPrompt = loadBaseSystemPrompt('en') + '\n\nCURRENT_STATE: {"cart":[],"cart_total":0,"budget":null,"remaining_budget":null,"preferences":{},"instructions":[],"last_shown":[],"pending_order":null,"user_language":"en"}';
const userMessage = "add 1 kg potato and 500 g sugar";

const toolsPayload = TOOL_DEFINITIONS.map(t => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description || '',
    parameters: t.parameters || {}
  }
}));

async function testModel(name: string, endpoint: string, key: string, modelId: string) {
  process.stdout.write(`Testing [${name}] (${modelId})... `);
  const t0 = Date.now();

  const payload = {
    model: modelId,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userMessage }
    ],
    tools: toolsPayload,
    tool_choice: 'auto',
    temperature: 0.2,
    max_tokens: 300
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const err = await res.text();
      console.log(`HTTP ${res.status}: ${err.slice(0, 100)}`);
      return;
    }

    const data: any = await res.json();
    const duration = Date.now() - t0;
    const choice = data.choices?.[0]?.message;
    const toolCalls = choice?.tool_calls || [];
    const text = choice?.content || '';

    if (toolCalls.length > 0) {
      const tc = toolCalls[0].function;
      console.log(`✓ ${duration}ms | Tool: ${tc.name}(${tc.arguments.slice(0, 60)}...)`);
    } else {
      console.log(`✓ ${duration}ms | Spoke text: "${text.slice(0, 50)}..."`);
    }
  } catch (err: any) {
    console.log(`Error: ${err.message}`);
  }
}

async function run() {
  console.log(`--- Testing Candidates on SCALEMAX_APIKEY_gptmodels (/v1) ---`);
  await testModel('Claude Haiku 4.5', 'https://api.scalemax.pro/v1/chat/completions', keyV1, 'claude-haiku-4-5-20251001[1m]');
  await testModel('Claude Sonnet 4.6', 'https://api.scalemax.pro/v1/chat/completions', keyV1, 'claude-sonnet-4-6[1m]');
  await testModel('GPT-6 Luna', 'https://api.scalemax.pro/v1/chat/completions', keyV1, 'gpt-6-luna');
  await testModel('GPT-5.6 Luna', 'https://api.scalemax.pro/v1/chat/completions', keyV1, 'gpt-5.6-luna');
  await testModel('GPT-6 Sol', 'https://api.scalemax.pro/v1/chat/completions', keyV1, 'gpt-6-sol');

  console.log(`\n--- Testing Candidates on SCALEMAX_APIKEY (/token/v1) ---`);
  await testModel('DeepSeek V4 Flash', 'https://api.scalemax.pro/token/v1/chat/completions', keyToken, 'deepseek-v4-flash');
  await testModel('Gemini 3.5 Flash Lite', 'https://api.scalemax.pro/token/v1/chat/completions', keyToken, 'gemini-3.5-flash-lite');
  await testModel('Qwen 3.8 Flash', 'https://api.scalemax.pro/token/v1/chat/completions', keyToken, 'qwen3.8-flash');
}

run();
