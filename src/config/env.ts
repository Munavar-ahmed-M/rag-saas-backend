import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';

const schema = z.object({
  AUTH_PROVIDER: z.enum(['local','firebase']).default('local'),
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_SERVICE_ACCOUNT_JSON: z.string().optional(),
  MAX_EMBEDDING_CHUNKS_PER_DOCUMENT: z.coerce.number().int().min(1).default(200),
  GLOBAL_EMBEDDING_VECTORS_DAILY_LIMIT: z.coerce.number().int().min(1).default(5000),
  USER_CHAT_DAILY_LIMIT: z.coerce.number().int().min(1).default(20),
  USER_UPLOAD_DAILY_LIMIT: z.coerce.number().int().min(1).default(5),
  GLOBAL_CHAT_DAILY_LIMIT: z.coerce.number().int().min(1).default(200),
  GLOBAL_UPLOAD_DAILY_LIMIT: z.coerce.number().int().min(1).default(50),
  USER_CHAT_PER_MINUTE: z.coerce.number().int().min(1).default(5),
  USER_UPLOAD_PER_MINUTE: z.coerce.number().int().min(1).default(2),
  DATABASE_MODE: z.enum(['embedded', 'postgres']).default('embedded'),
  DATABASE_URL: z.string().default('postgresql://rag:rag_local_only@localhost:5432/rag'),
  DATA_DIR: z.string().default('./data'),
  DOCUMENT_STORAGE: z.enum(['local', 'supabase']).default('local'),
  SUPABASE_URL: z.string().trim().optional(),
  SUPABASE_SECRET_KEY: z.string().trim().optional(),
  SUPABASE_DOCUMENT_BUCKET: z.string().regex(/^[a-zA-Z0-9_-]+$/).default('groundwork-documents'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4310),
  OLLAMA_BASE_URL: z.url().default('http://127.0.0.1:11434'),
  CHAT_PROVIDER: z.enum(['ollama', 'groq']).default('ollama'),
  EMBEDDING_PROVIDER: z.enum(['ollama', 'gemini']).default('ollama'),
  GROQ_API_KEY: z.string().trim().optional(),
  GEMINI_API_KEY: z.string().trim().optional(),
  CHAT_MODEL: z.string().min(1).default('qwen3.5:4b'),
  EMBEDDING_MODEL: z.string().min(1).default('all-minilm:22m'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(1).max(2000).default(384),
  CHUNK_SIZE: z.coerce.number().int().min(100).max(4000).default(600),
  CHUNK_OVERLAP: z.coerce.number().int().min(0).default(80),
  TOP_K: z.coerce.number().int().min(1).max(12).default(5),
  MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.35),
  MODEL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600000).default(180000),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(25).default(10),
  MAX_EXTRACTED_CHARS: z.coerce.number().int().min(1000).default(2000000),
  SESSION_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  WORKER_ENABLED: z.enum(['true', 'false']).default('true').transform(v => v === 'true'),
  WORKER_POLL_MS: z.coerce.number().int().min(100).default(2000),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
}).refine(v => v.CHUNK_OVERLAP < v.CHUNK_SIZE, {
  message: 'CHUNK_OVERLAP must be smaller than CHUNK_SIZE', path: ['CHUNK_OVERLAP'],
});

export function readConfig(env: Record<string, unknown> = process.env) {
  const config = schema.parse(env);
  if (config.DOCUMENT_STORAGE === 'supabase') {
    if (!config.SUPABASE_URL || !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(config.SUPABASE_URL)) {
      throw new Error('SUPABASE_URL must be the HTTPS URL of your Supabase project');
    }
    if (!config.SUPABASE_SECRET_KEY?.startsWith('sb_secret_')) {
      throw new Error('SUPABASE_SECRET_KEY must be a server-side Supabase secret key');
    }
  }
  return { ...config, DATA_DIR: path.resolve(config.DATA_DIR) };
}
export type Config = ReturnType<typeof readConfig>;
