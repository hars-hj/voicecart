import fs from 'fs';
import path from 'path';

export interface LlmConfig {
  profile: string;
  temperature: number;
  maxCallsPerTurn: number;
  timeoutS: number;
}

export interface SttConfig {
  provider: string;
  mode: string;
  timeoutS: number;
  minUtteranceMs: number;
  maxUtteranceS: number;
}

export interface TtsConfig {
  provider: string;
  model: string;
  speakerTe: string;
  speakerEn: string;
  pace: number;
  timeoutS: number;
}

export interface LanguageConfig {
  teluguRatioTe: number;
  teluguRatioEn: number;
  ttsSentenceTe: number;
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

export interface TranslationConfig {
  provider: string;
  model: string;
  mode: string;
  speakerGender: 'Male' | 'Female';
  timeoutS: number;
}

export interface AppConfig {
  port: number;
  env: string;
  logLevel: string;
  staticDir: string;
  configDir: string;
  sarvamApiKey?: string;
  geminiApiKey?: string;
  scalemaxApiKey?: string;
  scalemaxGptApiKey?: string;
  scalemaxBaseUrl?: string;
  geminiReasoningEffort?: string;
  architecture: 'en_pivot' | 'codemix';
  llm: LlmConfig;
  stt: SttConfig;
  tts: TtsConfig;
  translation: TranslationConfig;
  language: LanguageConfig;
  vad: VadConfig;
  history: HistoryConfig;
  limits: LimitsConfig;
}

const DEFAULT_CONFIG_JSON = {
  architecture: 'codemix' as const,
  llm: {
    profile: 'sarvam_105b_conv',
    temperature: 0.3,
    maxCallsPerTurn: 6,
    timeoutS: 20
  },
  stt: {
    provider: 'sarvam',
    mode: 'codemix',
    timeoutS: 10,
    minUtteranceMs: 250,
    maxUtteranceS: 25
  },
  tts: {
    provider: 'sarvam',
    model: 'bulbul:v3',
    speakerTe: 'ishita',
    speakerEn: 'ishita',
    pace: 1.0,
    timeoutS: 8
  },
  translation: {
    provider: 'sarvam',
    model: 'mayura:v1',
    mode: 'modern-colloquial',
    speakerGender: 'Female' as const,
    timeoutS: 10
  },
  language: {
    teluguRatioTe: 0.35,
    teluguRatioEn: 0.05,
    ttsSentenceTe: 0.30
  },
  vad: {
    speechThreshold: 0.6,
    bargeinThreshold: 0.8,
    bargeinMinMs: 350,
    endSilenceMs: 700,
    prerollMs: 300,
    duckVolume: 0.2
  },
  history: {
    maxMessages: 20
  },
  limits: {
    maxRequestMb: 3,
    turnsPerMinutePerIp: 60,
    outboundConcurrency: 6
  }
};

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
  const staticDir = path.resolve(process.cwd(), 'static');
  const configDir = path.resolve(process.cwd(), 'config');

  const configPath = path.join(configDir, 'config.json');
  let fileConfig = DEFAULT_CONFIG_JSON;
  if (fs.existsSync(configPath)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch (e) {
      // fallback to default
    }
  }

  const sarvamApiKey = process.env.SARVAM_API_KEY || '';
  const geminiApiKey = process.env.GEMINI_API_KEY || '';
  const scalemaxGptApiKey = process.env.SCALEMAX_APIKEY_gptmodels || process.env.SCALEMAX_APIKEY_GPT || process.env.SCALEMAX_APIKEY || process.env.SCALEMAX_API_KEY || '';
  const scalemaxApiKey = process.env.SCALEMAX_APIKEY || process.env.SCALEMAX_API_KEY || scalemaxGptApiKey || '';
  const scalemaxBaseUrl = process.env.SCALEMAX_BASE_URL || 'https://api.scalemax.pro/v1';
  const geminiReasoningEffort = process.env.GEMINI_REASONING_EFFORT || process.env.SCALEMAX_THINKING_LEVEL || 'low';

  return {
    port,
    env,
    logLevel,
    staticDir,
    configDir,
    sarvamApiKey,
    geminiApiKey,
    scalemaxApiKey,
    scalemaxGptApiKey,
    scalemaxBaseUrl,
    geminiReasoningEffort,
    architecture: (process.env.ARCHITECTURE_MODE as any) || fileConfig.architecture || 'codemix',
    llm: {
      profile: process.env.LLM_PROFILE || fileConfig.llm?.profile || 'sarvam_105b_conv',
      temperature: process.env.LLM_TEMPERATURE
        ? parseFloat(process.env.LLM_TEMPERATURE)
        : fileConfig.llm?.temperature ?? 0.3,
      maxCallsPerTurn: process.env.LLM_MAX_CALLS_PER_TURN
        ? parseInt(process.env.LLM_MAX_CALLS_PER_TURN, 10)
        : fileConfig.llm?.maxCallsPerTurn ?? 6,
      timeoutS: process.env.LLM_TIMEOUT_S
        ? parseInt(process.env.LLM_TIMEOUT_S, 10)
        : fileConfig.llm?.timeoutS ?? 60
    },
    stt: {
      provider: process.env.STT_PROVIDER || fileConfig.stt?.provider || 'sarvam',
      mode: process.env.STT_MODE || fileConfig.stt?.mode || 'codemix',
      timeoutS: process.env.STT_TIMEOUT_S
        ? parseInt(process.env.STT_TIMEOUT_S, 10)
        : fileConfig.stt?.timeoutS ?? 10,
      minUtteranceMs: fileConfig.stt?.minUtteranceMs ?? 250,
      maxUtteranceS: fileConfig.stt?.maxUtteranceS ?? 25
    },
    tts: {
      provider: process.env.TTS_PROVIDER || fileConfig.tts?.provider || 'sarvam',
      model: process.env.TTS_MODEL || fileConfig.tts?.model || 'bulbul:v3',
      speakerTe: process.env.TTS_SPEAKER_TE || fileConfig.tts?.speakerTe || 'ishita',
      speakerEn: process.env.TTS_SPEAKER_EN || fileConfig.tts?.speakerEn || 'ishita',
      pace: process.env.TTS_PACE
        ? parseFloat(process.env.TTS_PACE)
        : fileConfig.tts?.pace ?? 1.0,
      timeoutS: process.env.TTS_TIMEOUT_S
        ? parseInt(process.env.TTS_TIMEOUT_S, 10)
        : fileConfig.tts?.timeoutS ?? 8
    },
    translation: {
      provider: process.env.TRANSLATION_PROVIDER || fileConfig.translation?.provider || 'sarvam',
      model: process.env.TRANSLATION_MODEL || fileConfig.translation?.model || 'mayura:v1',
      mode: process.env.TRANSLATION_MODE || fileConfig.translation?.mode || 'modern-colloquial',
      speakerGender: (process.env.TRANSLATION_SPEAKER_GENDER as any) || fileConfig.translation?.speakerGender || 'Female',
      timeoutS: process.env.TRANSLATION_TIMEOUT_S
        ? parseInt(process.env.TRANSLATION_TIMEOUT_S, 10)
        : fileConfig.translation?.timeoutS ?? 10
    },
    language: fileConfig.language || DEFAULT_CONFIG_JSON.language,
    vad: fileConfig.vad || DEFAULT_CONFIG_JSON.vad,
    history: {
      maxMessages: fileConfig.history?.maxMessages ?? 20
    },
    limits: {
      maxRequestMb: fileConfig.limits?.maxRequestMb ?? 3,
      turnsPerMinutePerIp: process.env.TURNS_PER_MINUTE_PER_IP
        ? parseInt(process.env.TURNS_PER_MINUTE_PER_IP, 10)
        : fileConfig.limits?.turnsPerMinutePerIp ?? 60,
      outboundConcurrency: process.env.OUTBOUND_CONCURRENCY
        ? parseInt(process.env.OUTBOUND_CONCURRENCY, 10)
        : fileConfig.limits?.outboundConcurrency ?? 6
    }
  };
}

export const config = loadConfig();
