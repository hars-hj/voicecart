import path from 'path';

export interface AppConfig {
  port: number;
  env: string;
  logLevel: string;
  staticDir: string;
}

export function loadConfig(): AppConfig {
  const port = parseInt(process.env.PORT || '8000', 10);
  const env = process.env.NODE_ENV || 'development';
  const logLevel = process.env.LOG_LEVEL || 'INFO';
  
  // When compiled to dist/src/ or dist/, static is at the repo root
  // We resolve relative to process.cwd() or repo root
  const staticDir = path.resolve(process.cwd(), 'static');

  return {
    port,
    env,
    logLevel,
    staticDir
  };
}

export const config = loadConfig();

