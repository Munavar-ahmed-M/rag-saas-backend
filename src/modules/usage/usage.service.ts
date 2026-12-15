import { randomUUID } from 'node:crypto';
import type { Database, Sql } from '../../database/database.js';
import type { Config } from '../../config/env.js';
import { AppError } from '../../common/errors.js';
type Action = 'chat' | 'upload';
export async function takeCounter(tx: Sql, key: string, period: 'day' | 'minute', limit: number, amount=1) {
  const result = await tx.query(`INSERT INTO api_usage_counters(counter_key,period,used)
    SELECT $1,to_char(now() AT TIME ZONE 'UTC',$2),$4::integer WHERE $4<=$3
    ON CONFLICT(counter_key,period) DO UPDATE SET used=api_usage_counters.used+$4
    WHERE api_usage_counters.used<=$3-$4 RETURNING used`, [key, period === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH24:MI', limit, amount]);
  if (!result.rows.length) {
    const now = Date.now();
    const retryAfter = period === 'day' ? Math.ceil((Date.parse(new Date(now).toISOString().slice(0,10)+'T00:00:00Z')+86400000-now)/1000) : 60;
    throw Object.assign(new AppError(429,'USAGE_LIMIT_EXCEEDED',`Usage limit reached. ${period === 'day' ? 'Daily limits reset at midnight UTC.' : 'Try again in one minute.'}`),{retryAfter});
  }
}
export async function reserveUsage(db: Database, config: Config, userId: string, action: Action) {
  const token = randomUUID();
  await db.transaction(async tx => {
    if (action === 'chat') {
      const lease = await tx.query(`INSERT INTO api_chat_leases(user_id,token,expires_at) VALUES($1,$2,now()+($3*interval '1 millisecond'))
        ON CONFLICT(user_id) DO UPDATE SET token=EXCLUDED.token,expires_at=EXCLUDED.expires_at
        WHERE api_chat_leases.expires_at<now() RETURNING token`, [userId, token, config.MODEL_TIMEOUT_MS * 2 + 120000]);
      if (!lease.rows.length) throw new AppError(429, 'USER_CHAT_BUSY', 'You already have a response being generated. Wait for it to finish.');
    }
    // Fixed lock order, shared across replicas: global, user/day, user/minute.
    await takeCounter(tx, `global:${action}`, 'day', action === 'chat' ? config.GLOBAL_CHAT_DAILY_LIMIT : config.GLOBAL_UPLOAD_DAILY_LIMIT);
    await takeCounter(tx, `user:${userId}:${action}`, 'day', action === 'chat' ? config.USER_CHAT_DAILY_LIMIT : config.USER_UPLOAD_DAILY_LIMIT);
    await takeCounter(tx, `minute:${userId}:${action}`, 'minute', action === 'chat' ? config.USER_CHAT_PER_MINUTE : config.USER_UPLOAD_PER_MINUTE);
  });
  return async () => { if (action === 'chat') await db.query('DELETE FROM api_chat_leases WHERE user_id=$1 AND token=$2', [userId, token]); };
}
export async function usageSummary(db: Database, config: Config, userId: string) {
  const rows = (await db.query(`SELECT counter_key,used FROM api_usage_counters WHERE period=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD') AND counter_key=ANY($1::text[])`, [[`user:${userId}:chat`, `user:${userId}:upload`]])).rows;
  const used = (action: Action) => rows.find(r => r.counter_key === `user:${userId}:${action}`)?.used ?? 0;
  return { resetsAt: new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate()+1)).toISOString(),
    chat: {used: used('chat'),limit:config.USER_CHAT_DAILY_LIMIT}, uploads:{used:used('upload'),limit:config.USER_UPLOAD_DAILY_LIMIT}, maxUploadMb:config.MAX_UPLOAD_MB };
}
