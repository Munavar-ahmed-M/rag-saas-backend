import { pino } from 'pino';
import { readConfig } from './config/env.js';
import { createDatabase } from './database/database.js';
import { migrate } from './database/migrations.js';
import { createModelProvider } from './modules/ai/create-model-provider.js';
import { createApp } from './app.js';
import { startWorker } from './modules/ingestion/ingestion.worker.js';
import { createServer } from 'node:http';

const config = readConfig();
const logger = pino({ level: config.LOG_LEVEL });
const db = await createDatabase(config);
await migrate(db, config);
const model = createModelProvider(config);
const app = createApp({ db, config, model, logger });
const server = createServer(app);
try {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.PORT, config.HOST, () => { server.off('error', reject); resolve(); });
  });
} catch (error) {
  await db.close();
  logger.error({ code: (error as NodeJS.ErrnoException).code, port: config.PORT }, 'Could not start server; check PORT and HOST');
  process.exit(1);
}
logger.info({ url: `http://${config.HOST}:${config.PORT}`, database: config.DATABASE_MODE }, 'RAG backend listening');
const stopWorker = config.WORKER_ENABLED ? startWorker(db, config, model, logger) : async () => {};
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('Shutting down');
  const closed = new Promise<void>(resolve => server.close(() => resolve()));
  await Promise.all([closed, stopWorker()]);
  await db.close();
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
