import { randomUUID } from 'node:crypto';
import type { Dependencies } from '../../common/dependencies.js';
import { AppError } from '../../common/errors.js';
import { sessionToken, digest, hashPassword, verifyPassword } from './auth.security.js';
import type { RegisterInput, LoginInput } from './auth.schemas.js';

// Perform the same password work for known and unknown accounts.
const dummyHash = hashPassword(randomUUID());

export function createAuthService({ db, config }: Pick<Dependencies, 'db' | 'config'>) {
  async function issueSession(userId: string, authTime?: number) {
    const token = sessionToken();
    const expiresAt = new Date(Date.now() + config.SESSION_DAYS * 86400000);
    await db.query('INSERT INTO auth_sessions(user_id,token_hash,expires_at,firebase_auth_time) VALUES($1,$2,$3,$4)',
      [userId, digest(token), expiresAt, authTime ?? null]);
    return { token, expiresAt: expiresAt.toISOString(), tokenType: 'Bearer' };
  }

  async function register(input: RegisterInput) {
    const passwordHash = await hashPassword(input.password);
    const result = await db.query(`INSERT INTO users(email,password_hash,display_name)
      VALUES($1,$2,$3) RETURNING id,email,display_name`,
    [input.email, passwordHash, input.displayName]);
    const account = result.rows[0];
    return { user: account, ...await issueSession(account.id) };
  }

  async function login(input: LoginInput) {
    const found = (await db.query('SELECT * FROM users WHERE email=$1', [input.email])).rows[0];
    const verified = await verifyPassword(input.password, found?.password_hash ?? await dummyHash);
    if (!found || !verified) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    return {
      user: { id: found.id, email: found.email, display_name: found.display_name },
      ...await issueSession(found.id),
    };
  }

  async function logout(sessionId: string) {
    await db.query('UPDATE auth_sessions SET revoked_at=now() WHERE id=$1', [sessionId]);
  }

  return { register, login, logout, issueSession };
}
