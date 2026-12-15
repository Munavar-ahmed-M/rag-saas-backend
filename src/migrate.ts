import { readConfig } from './config/env.js';
import { createDatabase } from './database/database.js';
import { migrate } from './database/migrations.js';
const config = readConfig();
const db = await createDatabase(config);
try { await migrate(db, config); console.log('Database migrations applied.'); }
finally { await db.close(); }
