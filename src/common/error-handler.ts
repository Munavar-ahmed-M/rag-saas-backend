import type { Request, Response, NextFunction } from 'express';
import type { Logger } from 'pino';
import { ZodError } from 'zod';
import multer from 'multer';
import { AppError } from './errors.js';

export function createErrorHandler(logger: Logger) {
  return (error: any, _req: Request, res: Response, _next: NextFunction) => {
    let status = 500, code = 'INTERNAL_ERROR', message = 'An unexpected error occurred';
    let details: unknown;
    if (error instanceof AppError) { status = error.status; code = error.code; message = error.message; }
    else if (error instanceof ZodError) {
      status = 400; code = 'VALIDATION_ERROR'; message = 'Request validation failed';
      details = error.issues.map(issue => ({ path: issue.path, message: issue.message }));
    } else if (error instanceof multer.MulterError) {
      status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400; code = error.code; message = 'Upload rejected by configured limits';
    } else if (error.code === '23505') { status = 409; code = 'CONFLICT'; message = 'This resource already exists'; }
    else if (error.code === '23503') { status = 400; code = 'INVALID_REFERENCE'; message = 'Related resource is invalid'; }
    else if (error.type === 'entity.parse.failed') { status = 400; code = 'INVALID_JSON'; message = 'Request body contains invalid JSON'; }
    else if (error.type === 'entity.too.large') { status = 413; code = 'BODY_TOO_LARGE'; message = 'Request body is too large'; }
    if (status >= 500) logger.error({ requestId: res.locals.requestId, code, errorType: error.name }, 'Request failed');
    if (status === 429) res.setHeader('Retry-After', String(error.retryAfter ?? 5));
    res.status(status).json({ error: { code, message, ...(details ? { details } : {}), requestId: res.locals.requestId } });
  };
}
