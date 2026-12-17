import { pino } from 'pino';
import { readConfig } from './config/env.js';
import { createDatabase } from './database/database.js';
import { migrate } from './database/migrations.js';
import { createModelProvider } from './modules/ai/create-model-provider.js';
import { startWorker } from './modules/ingestion/ingestion.worker.js';
const config = readConfig();
if (config.DATABASE_MODE !== 'postgres') throw new Error('A standalone worker requires DATABASE_MODE=postgres. Embedded mode runs its worker inside the API process.');
const logger = pino({ level: config.LOG_LEVEL });
const db = await createDatabase(config);
await migrate(db, config);
const stop = startWorker(db, config, createModelProvider(config), logger);
let stopping = false;
async function shutdown() { if (stopping) return; stopping = true; await stop(); await db.close(); }
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
