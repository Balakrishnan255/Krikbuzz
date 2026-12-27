import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const toInt = (val, fallback) => {
  const n = Number.parseInt(val ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

export const config = {
  port: toInt(process.env.PORT, 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  databaseUrl:
    process.env.DATABASE_URL || 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.local').trim().toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || 'admin-change-me',
  adminName: process.env.ADMIN_NAME || 'Match Admin',
  simulatorEnabled: (process.env.SIMULATOR_ENABLED ?? 'true') !== 'false',
  simulatorIntervalMs: toInt(process.env.SIMULATOR_INTERVAL_MS, 2500),
  simulatorOversPerInnings: toInt(process.env.SIMULATOR_OVERS_PER_INNINGS, 5),
  llmProvider: (process.env.LLM_PROVIDER || 'none').trim().toLowerCase(),
  llmApiKey: (process.env.LLM_API_KEY || '').trim(),
  llmModel: (process.env.LLM_MODEL || '').trim(),
  llmTimeoutMs: toInt(process.env.LLM_TIMEOUT_MS, 6000),
};
