import type { Logger } from 'pino';
import type { Config } from '../config/env.js';
import type { Database } from '../database/database.js';
import type { ModelProvider } from '../modules/ai/model.provider.js';

/** Explicit dependencies make feature routers independently testable. */
export interface Dependencies {
  firebase?: import('../modules/auth/firebase-auth.js').FirebaseVerifier;
  db: Database;
  config: Config;
  model: ModelProvider;
  logger: Logger;
}
