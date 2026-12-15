import type { Request } from 'express';
import { z } from 'zod';

export const uuid = z.uuid();
export const name = z.string().trim().min(1).max(160);
export const email = z.email().max(254).transform(value => value.toLowerCase());
export const objectName = z.object({ name }).strict();
export const id = (req: Request, key: string) => uuid.parse(req.params[key]);
