import { z } from 'zod';
import { email, name } from '../../common/validation.js';

const password = z.string().min(10).max(128);
export const registerSchema = z.object({ email, password, displayName: name }).strict();
export const loginSchema = z.object({ email, password }).strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
