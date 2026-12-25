import fs from 'fs';
import path from 'path';
import { z } from 'zod';

export interface LlmConfig {
  profile: string;
  temperature: number;
  maxCallsPerTurn: number;
  timeoutS: number;
  dynamicToolBinding: boolean;
}

export interface SttConfig {
  provider: string;
  timeoutS: number;
  minUtteranceMs: number;
  maxUtteranceS: number;
}

export interface TtsConfig {
  provider: string;
  model: string;
  speakerEn: string;
  pace: number;
  timeoutS: number;
}

export interface VadConfig {
  speechThreshold: number;
  bargeinThreshold: number;
  bargeinMinMs: number;
  endSilenceMs: number;
  prerollMs: number;
  duckVolume: number;
}

export interface HistoryConfig {
  maxMessages: number;
}

export interface LimitsConfig {
  maxRequestMb: number;
  turnsPerMinutePerIp: number;
  outboundConcurrency: number;
}

export interface EmbeddingConfig {
  provider: string;
  model: string;
  dtype: 'q4' | 'q8' | 'fp32';
  dimensions: number;
}

export interface AppConfig {
  port: number;
  env: string;
  logLevel: string;
  staticDir: string;
  configDir: string;
  databaseUrl: string;
  sessionSecret: string;
  sessionTtlDays: number;
  allowedOrigins: string[];
  rateLimitEnabled: boolean;
  embedding: EmbeddingConfig;
  sarvamApiKey?: string;
  geminiApiKey?: string;
  openaiCompatApiKey?: string;
  openaiCompatBaseUrl?: string;
  openaiCompatModel?: string;
  openaiCompatReasoningEffort?: string;
  llm: LlmConfig;
  stt: SttConfig;
  tts: TtsConfig;
  vad: VadConfig;
  history: HistoryConfig;
  limits: LimitsConfig;
}

const ConfigJsonSchema = z.object({
  llm: z
    .object({
      profile: z.string().default('openai_compatible:deepseek-v4.1-flash'),
      temperature: z.number().min(0).max(2).default(0),
      maxCallsPerTurn: z.number().int().positive().default(6),
      timeoutS: z.number().positive().default(60)
    })
    .default({}),
  stt: z
    .object({
      provider: z.string().default('sarvam'),
      timeoutS: z.number().positive().default(10),
      minUtteranceMs: z.number().nonnegative().default(250),
      maxUtteranceS: z.number().positive().default(25)
    })
    .default({}),
  tts: z
    .object({
      provider: z.string().default('sarvam'),
      model: z.string().default('bulbul:v3'),
      speakerEn: z.string().default('ishita'),
      pace: z.number().positive().default(1.0),
      timeoutS: z.number().positive().default(8)
    })
    .default({}),
  vad: z
    .object({
      speechThreshold: z.number().default(0.6),
      bargeinThreshold: z.number().default(0.8),
      bargeinMinMs: z.number().default(350),
      endSilenceMs: z.number().default(700),
      prerollMs: z.number().default(300),
      duckVolume: z.number().default(0.2)
    })
    .default({}),
  history: z
    .object({
      maxMessages: z.number().int().positive().default(20)
    })
    .default({}),
  limits: z
    .object({
      maxRequestMb: z.number().positive().default(3),
      turnsPerMinutePerIp: z.number().int().positive().default(60),
      outboundConcurrency: z.number().int().positive().default(6)
    })
    .default({})
});

const DEFAULT_CONFIG_JSON = ConfigJsonSchema.parse({});

export function loadConfig(): AppConfig {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    try {
      const envLines = fs.readFileSync(envPath, 'utf-8').split('\n');
      for (const line of envLines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
          const idx = trimmed.indexOf('=');
          const k = trimmed.slice(0, idx).trim();
          const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
          if (!process.env[k]) {
            process.env[k] = v;
          }
        }
      }
    } catch {
      // ignore .env parse failure
    }
  }

  const port = parseInt(process.env.PORT || '8000', 10);
  const env = process.env.NODE_ENV || 'development';
  const logLevel = process.env.LOG_LEVEL || 'INFO';
  const staticDir = path.resolve(process.cwd(), 'dist', 'public');
  const configDir = path.resolve(process.cwd(), 'config');

  const configPath = path.join(configDir, 'config.json');
  let fileConfig = DEFAULT_CONFIG_JSON;
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      fileConfig = ConfigJsonSchema.parse(parsed);
    } catch {
      fileConfig = DEFAULT_CONFIG_JSON;
    }
  }

  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  const sessionSecret = (
    process.env.SESSION_SECRET ||
    'dev-only-insecure-session-secret-change-in-prod-32chars'
  ).trim();
  const sessionTtlDays = parseInt(process.env.SESSION_TTL_DAYS || '30', 10) || 30;
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const rateLimitEnabled = process.env.RATE_LIMIT_ENABLED !== 'false';

  const rawDtype = (process.env.EMBEDDING_DTYPE || 'q4').toLowerCase();
  const embeddingDtype: 'q4' | 'q8' | 'fp32' =
    rawDtype === 'q8' || rawDtype === 'fp32' ? rawDtype : 'q4';

  const sarvamApiKey = process.env.SARVAM_API_KEY || '';
  const geminiApiKey = process.env.GEMINI_API_KEY || '';
  const openaiCompatApiKey =
    process.env.OPENAI_COMPATIBLE_API_KEY ||
    process.env.OPENAI_COMPAT_API_KEY ||
    process.env.OPENAI_API_KEY ||
    '';
  const openaiCompatBaseUrl =
    process.env.OPENAI_COMPATIBLE_BASE_URL ||
    process.env.OPENAI_COMPAT_BASE_URL ||
    'https://api.openai.com/v1';
  const openaiCompatModel =
    process.env.OPENAI_COMPATIBLE_MODEL ||
    process.env.OPENAI_COMPAT_MODEL ||
    'gpt-4o-mini';
  const openaiCompatReasoningEffort =
    process.env.OPENAI_COMPATIBLE_REASONING_EFFORT ||
    process.env.OPENAI_COMPATIBLE_THINKING_LEVEL ||
    process.env.OPENAI_COMPAT_REASONING_EFFORT ||
    'off';

  return {
    port,
    env,
    logLevel,
    staticDir,
    configDir,
    databaseUrl,
    sessionSecret,
    sessionTtlDays,
    allowedOrigins,
    rateLimitEnabled,
    embedding: {
      provider: process.env.EMBEDDING_PROVIDER || 'onnx_gemma2',
      model: process.env.EMBEDDING_MODEL || 'onnx-community/embeddinggemma-2-ONNX',
      dtype: embeddingDtype,
      dimensions: parseInt(process.env.EMBEDDING_DIM || '256', 10) || 256
    },
    sarvamApiKey,
    geminiApiKey,
    openaiCompatApiKey,
    openaiCompatBaseUrl,
    openaiCompatModel,
    openaiCompatReasoningEffort,
    llm: {
      profile: process.env.LLM_PROFILE || fileConfig.llm.profile,
      temperature: process.env.LLM_TEMPERATURE
        ? parseFloat(process.env.LLM_TEMPERATURE)
        : fileConfig.llm.temperature,
      maxCallsPerTurn: process.env.LLM_MAX_CALLS_PER_TURN
        ? parseInt(process.env.LLM_MAX_CALLS_PER_TURN, 10)
        : fileConfig.llm.maxCallsPerTurn,
      timeoutS: process.env.LLM_TIMEOUT_S
        ? parseInt(process.env.LLM_TIMEOUT_S, 10)
        : fileConfig.llm.timeoutS,
      dynamicToolBinding: ['true', '1'].includes(
        (process.env.DYNAMIC_TOOL_BINDING || '').trim().toLowerCase()
      )
    },
    stt: {
      provider: process.env.STT_PROVIDER || fileConfig.stt.provider,
      timeoutS: process.env.STT_TIMEOUT_S
        ? parseInt(process.env.STT_TIMEOUT_S, 10)
        : fileConfig.stt.timeoutS,
      minUtteranceMs: fileConfig.stt.minUtteranceMs,
      maxUtteranceS: fileConfig.stt.maxUtteranceS
    },
    tts: {
      provider: process.env.TTS_PROVIDER || fileConfig.tts.provider,
      model: process.env.TTS_MODEL || fileConfig.tts.model,
      speakerEn: process.env.TTS_SPEAKER_EN || fileConfig.tts.speakerEn,
      pace: process.env.TTS_PACE
        ? parseFloat(process.env.TTS_PACE)
        : fileConfig.tts.pace,
      timeoutS: process.env.TTS_TIMEOUT_S
        ? parseInt(process.env.TTS_TIMEOUT_S, 10)
        : fileConfig.tts.timeoutS
    },
    vad: fileConfig.vad,
    history: fileConfig.history,
    limits: {
      maxRequestMb: fileConfig.limits.maxRequestMb,
      turnsPerMinutePerIp: process.env.TURNS_PER_MINUTE_PER_IP
        ? parseInt(process.env.TURNS_PER_MINUTE_PER_IP, 10)
        : fileConfig.limits.turnsPerMinutePerIp,
      outboundConcurrency: process.env.OUTBOUND_CONCURRENCY
        ? parseInt(process.env.OUTBOUND_CONCURRENCY, 10)
        : fileConfig.limits.outboundConcurrency
    }
  };
}

export const config = loadConfig();
