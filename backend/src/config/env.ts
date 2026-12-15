
import 'dotenv/config';
import process from 'node:process';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  API_PREFIX: z.string().regex(/^\/[a-zA-Z0-9/_-]+$/).default('/api/v1'),
  DATABASE_URL: z.string().url(),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('debug'),
  REDIS_URL: z.string().url(),
  DOCUMENT_STORAGE_DIR: z.string().min(1).default('./var/document-storage'),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  SUPABASE_STORAGE_BUCKET: z.string().min(1),
  AI_SERVICE_URL: z.string().url().default('http://127.0.0.1:8001'),
  AI_SERVICE_API_KEY: z.string().min(32),
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  REDIS_MAX_RETRIES: z.coerce.number().int().min(0).default(3),
  CORS_ORIGINS: z.string()
    .default('http://localhost:5173')
    .transform((value) =>
      value.split(',').map((origin) => origin.trim()).filter(Boolean)
    ),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error(
    'Invalid environment configuration:',
    parsed.error.flatten().fieldErrors
  );
  process.exit(1);
}

export const env = parsed.data;
