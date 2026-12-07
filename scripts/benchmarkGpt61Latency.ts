import { config } from '../src/config';
import { OpenAICompatibleLLMAdapter } from '../src/adapters/llm/openaiCompatible';
import { TOOL_DEFINITIONS } from '../src/tools/registry';
import { loadBaseSystemPrompt } from '../src/core/prompt';

async function runBenchmark() {
  console.log(`\n======================================================`);
  console.log(`🚀 Benchmarking ScaleMax gpt-6.1-terra Latency`);
  console.log(`======================================================`);

  const apiKey = config.openaiCompatApiKey;
  console.log(`Model: ${config.openaiCompatModel}`);
  console.log(`Base URL: ${config.openaiCompatBaseUrl}`);
  console.log(`API Key configured: ${apiKey ? `Yes (length: ${apiKey.length})` : 'NO'}`);

  const llm = new OpenAICompatibleLLMAdapter({
    name: 'openai_compatible',
    modelId: config.openaiCompatModel,
    apiKey,
    baseUrl: config.openaiCompatBaseUrl,
    reasoningEffort: config.openaiCompatReasoningEffort
  });

  const systemPrompt = loadBaseSystemPrompt() + '\n\nCURRENT_STATE: {"cart":[],"cart_total":0,"budget":null,"remaining_budget":null,"preferences":{},"instructions":[],"last_shown":[],"pending_order":null}';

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

  // Summary
  console.log(`\n======================================================`);
  console.log(`📊 LATENCY SUMMARY FOR gpt-6.1-terra`);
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
}

runBenchmark().catch(console.error);
