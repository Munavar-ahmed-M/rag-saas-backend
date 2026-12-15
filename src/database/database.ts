import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import pg from 'pg';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config/env.js';

export interface Sql {
  query<T = Record<string, any>>(sql: string, params?: any[]): Promise<{ rows: T[]; rowCount: number }>;
}
export interface Database extends Sql {
  transaction<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Serialize embedded queries so another request cannot enter a transaction midway.
class Mutex {
  private tail = Promise.resolve();
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await fn(); } finally { release(); }
  }
}

export async function createDatabase(config: Config, memory = false): Promise<Database> {
  if (config.DATABASE_MODE === 'postgres') {
    const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });
    const wrap = (client: pg.Pool | pg.PoolClient): Sql => ({
      async query(sql, params = []) {
        const result = await client.query(sql, params);
        return { rows: result.rows, rowCount: result.rowCount ?? 0 };
      },
    });
    return {
      ...wrap(pool),
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(wrap(client));
          await client.query('COMMIT');
          return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
      },
      close: () => pool.end(),
    };
  }
  await mkdir(config.DATA_DIR, { recursive: true });
  const db = new PGlite({ dataDir: memory ? 'memory://' : path.join(config.DATA_DIR, 'postgres'), extensions: { vector } });
  await db.waitReady;
  const mutex = new Mutex();
  const wrap = (client: Pick<PGlite, 'query'>): Sql => ({
    async query<T>(sql: string, params: any[] = []) {
      const result = await client.query<T>(sql, params);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    },
  });
  return {
    query: (sql, params) => mutex.run(() => wrap(db).query(sql, params)),
    transaction: fn => mutex.run(() => db.transaction(tx => fn(wrap(tx)))),
    close: () => mutex.run(() => db.close()),
  };
}
