import { config } from '../src/config';
import { ScaleMaxLLMAdapter } from '../src/adapters/llm/scalemax';
import { SarvamTranslationAdapter } from '../src/adapters/translation/sarvam';
import { TOOL_DEFINITIONS } from '../src/tools/registry';
import { loadBaseSystemPrompt } from '../src/core/prompt';

async function runBenchmark() {
  console.log(`\n======================================================`);
  console.log(`🚀 Benchmarking ScaleMax gpt-6.1-terra Latency`);
  console.log(`======================================================`);

  const apiKey = config.scalemaxGptApiKey || config.scalemaxApiKey;
  console.log(`Model: gpt-6.1-terra`);
  console.log(`Base URL: ${config.scalemaxBaseUrl}`);
  console.log(`API Key configured: ${apiKey ? `Yes (length: ${apiKey.length})` : 'NO'}`);

  const llm = new ScaleMaxLLMAdapter({
    modelId: 'gpt-6.1-terra',
    apiKey,
    baseUrl: config.scalemaxBaseUrl,
    reasoningEffort: 'none'
  });

  const translation = new SarvamTranslationAdapter({
    apiKey: config.sarvamApiKey
  });

  const systemPrompt = loadBaseSystemPrompt('en') + '\n\nCURRENT_STATE: {"cart":[],"cart_total":0,"budget":null,"remaining_budget":null,"preferences":{},"instructions":[],"last_shown":[],"pending_order":null,"user_language":"en"}';

  // Benchmark 1: Tool Call Latency (User asks to add items)
  console.log(`\n--- Test 1: Tool Call Generation Latency ---`);
  const toolQueries = [
    'add 1 kg potato and 500 g sugar',
    'add 2 packets of toned milk',
    'what is the price of sunpure sunflower oil'
  ];

  const toolLatencies: Array<{ query: string; ttft: number; total: number; tool: string }> = [];

  for (const q of toolQueries) {
    process.stdout.write(`Query: "${q}" ... `);
    const t0 = Date.now();
    let ttft = 0;
    let toolName = 'none';

    try {
      const stream = llm.generateStream(systemPrompt, [{ role: 'user', content: q }], TOOL_DEFINITIONS);
      for await (const ev of stream) {
        if (!ttft && (ev.type === 'text_delta' || ev.type === 'tool_call')) {
          ttft = Date.now() - t0;
        }
        if (ev.type === 'tool_call') {
          toolName = ev.tool_name || 'tool_call';
        }
      }
      const total = Date.now() - t0;
      toolLatencies.push({ query: q, ttft, total, tool: toolName });
      console.log(`TTFT: ${ttft}ms | Total: ${total}ms (tool: ${toolName})`);
    } catch (err: any) {
      console.log(`❌ Error: ${err.message}`);
    }
  }

  // Benchmark 2: Conversational Spoken Text Reply Latency
  console.log(`\n--- Test 2: Conversational Speech Output Latency ---`);
  const convQueries = [
    'What fresh vegetables are available today?',
    'Can you tell me what you have in the dairy section?'
  ];

  const textLatencies: Array<{ query: string; ttft: number; total: number; reply: string }> = [];

  for (const q of convQueries) {
    process.stdout.write(`Query: "${q}" ... `);
    const t0 = Date.now();
    let ttft = 0;
    let reply = '';

    try {
      const stream = llm.generateStream(systemPrompt, [{ role: 'user', content: q }], []);
      for await (const ev of stream) {
        if (!ttft && ev.type === 'text_delta' && ev.text) {
          ttft = Date.now() - t0;
        }
        if (ev.type === 'text_delta' && ev.text) {
          reply += ev.text;
        }
      }
      const total = Date.now() - t0;
      textLatencies.push({ query: q, ttft, total, reply: reply.trim() });
      console.log(`TTFT: ${ttft}ms | Total: ${total}ms`);
      console.log(`   Reply: "${reply.trim()}"`);
    } catch (err: any) {
      console.log(`❌ Error: ${err.message}`);
    }
  }

  // Benchmark 3: Sarvam Mayura Translation Latency (English -> Telugu)
  console.log(`\n--- Test 3: Sarvam Mayura Translation Latency (en-IN -> te-IN) ---`);
  const phrasesToTranslate = [
    'I added one kg potatoes and 500 grams sugar to your cart. Total is 85 rupees.',
    'We have Heritage Toned Milk 500 ml for 27 rupees. Which one would you prefer?'
  ];

  const transLatencies: Array<{ text: string; ms: number; translated: string }> = [];

  for (const p of phrasesToTranslate) {
    process.stdout.write(`Translating "${p.slice(0, 45)}..." ... `);
    try {
      const res = await translation.translate(p, {
        source_language_code: 'en-IN',
        target_language_code: 'te-IN'
      });
      transLatencies.push({ text: p, ms: res.duration_ms, translated: res.translated_text });
      console.log(`${res.duration_ms}ms`);
      console.log(`   Telugu: "${res.translated_text}"`);
    } catch (err: any) {
      console.log(`❌ Error: ${err.message}`);
    }
  }

  // Summary
  console.log(`\n======================================================`);
  console.log(`📊 LATENCY SUMMARY FOR gpt-6.1-terra & English Pivot`);
  console.log(`======================================================`);

  if (toolLatencies.length > 0) {
    const avgToolTtft = Math.round(toolLatencies.reduce((a, b) => a + b.ttft, 0) / toolLatencies.length);
    const avgToolTotal = Math.round(toolLatencies.reduce((a, b) => a + b.total, 0) / toolLatencies.length);
    console.log(`LLM Tool Calling:`);
    console.log(`  • Avg Time to First Token (TTFT): ${avgToolTtft} ms`);
    console.log(`  • Avg Tool Response Time:        ${avgToolTotal} ms`);
  }

  if (textLatencies.length > 0) {
    const avgTextTtft = Math.round(textLatencies.reduce((a, b) => a + b.ttft, 0) / textLatencies.length);
    const avgTextTotal = Math.round(textLatencies.reduce((a, b) => a + b.total, 0) / textLatencies.length);
    console.log(`LLM Conversational Reply:`);
    console.log(`  • Avg Time to First Token (TTFT): ${avgTextTtft} ms`);
    console.log(`  • Avg Total Text Generation:     ${avgTextTotal} ms`);
  }

  if (transLatencies.length > 0) {
    const avgTrans = Math.round(transLatencies.reduce((a, b) => a + b.ms, 0) / transLatencies.length);
    console.log(`Sarvam Mayura Translation:`);
    console.log(`  • Avg Output Translation Time:   ${avgTrans} ms`);
  }
}

runBenchmark().catch(console.error);
