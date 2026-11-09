import fs from 'fs';
import { TOOL_DEFINITIONS } from '../src/tools/registry';
import { loadBaseSystemPrompt } from '../src/core/prompt';

const dotenv = fs.readFileSync('.env', 'utf-8');
let keyV1 = '', keyToken = '';
for (const line of dotenv.split('\n')) {
  if (line.startsWith('SCALEMAX_APIKEY_gptmodels=')) keyV1 = line.split('=')[1].trim();
  if (line.startsWith('SCALEMAX_APIKEY=')) keyToken = line.split('=')[1].trim();
}

const systemPrompt = loadBaseSystemPrompt('en') + '\n\nCURRENT_STATE: {"cart":[{"product_id":"P013","name":"Heritage Toned Milk 500 ml","quantity":2,"unit_price":27,"line_total":54}],"cart_total":54,"budget":null,"remaining_budget":null,"preferences":{},"instructions":[],"last_shown":[],"pending_order":null,"user_language":"en"}';
const userMessage = "replace the 2 packets of 500ml milk with 1 1 liter pack";

const toolsPayload = TOOL_DEFINITIONS.map(t => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description || '',
    parameters: t.parameters || {}
  }
}));

async function testScenario(name: string, endpoint: string, key: string, modelId: string) {
  process.stdout.write(`Testing substitution on [${name}]... `);
  const t0 = Date.now();

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`
      },
      body: JSON.stringify({
        model: modelId,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMessage }
        ],
        tools: toolsPayload,
        tool_choice: 'auto',
        temperature: 0.1,
        max_tokens: 300
      })
    });

    const data: any = await res.json();
    const duration = Date.now() - t0;
    const choice = data.choices?.[0]?.message;
    const toolCalls = choice?.tool_calls || [];
    const text = choice?.content || '';

    if (toolCalls.length > 0) {
      console.log(`✓ ${duration}ms`);
      for (const tc of toolCalls) {
        console.log(`   Tool: ${tc.function.name} -> ${tc.function.arguments}`);
      }
    } else {
      console.log(`✓ ${duration}ms | Spoke text: "${text}"`);
    }
  } catch (err: any) {
    console.log(`Error: ${err.message}`);
  }
}

async function run() {
  await testScenario('DeepSeek V4 Flash', 'https://api.scalemax.pro/token/v1/chat/completions', keyToken, 'deepseek-v4-flash');
  await testScenario('Claude Sonnet 4.6', 'https://api.scalemax.pro/v1/chat/completions', keyV1, 'claude-sonnet-4-6[1m]');
  await testScenario('GPT-5.6 Luna', 'https://api.scalemax.pro/v1/chat/completions', keyV1, 'gpt-5.6-luna');
}

run();
