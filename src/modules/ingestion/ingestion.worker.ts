import type { Logger } from 'pino';
import type { Database } from '../../database/database.js';
import type { Config } from '../../config/env.js';
import type { ModelProvider } from '../ai/model.provider.js';
import { runNextJob, cleanupDeletedFiles } from '../documents/document.service.js';

export function startWorker(db: Database, config: Config, model: ModelProvider, logger: Logger) {
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  const done = (async () => {
    while (!stopping) {
      try {
        await cleanupDeletedFiles(db, config);
        if (await runNextJob(db, config, model)) continue;
      } catch (error) { logger.error({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Worker iteration failed'); }
      await new Promise<void>(resolve => { wake = resolve; timer = setTimeout(resolve, config.WORKER_POLL_MS); });
    }
  })();
  return async () => { stopping = true; if (timer) clearTimeout(timer); wake?.(); await done; };
}
