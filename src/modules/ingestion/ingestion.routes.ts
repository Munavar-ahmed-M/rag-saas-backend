import { reserveUsage } from '../usage/usage.service.js';
import { Router } from 'express';
import type { Dependencies } from '../../common/dependencies.js';
import { AppError, notFound } from '../../common/errors.js';
import { id } from '../../common/validation.js';
import { user } from '../auth/auth.middleware.js';
import type { Response } from 'express';

export function createIngestionRouter(deps: Dependencies) {
  const router = Router();
  const { db } = deps;
  const jobAccess = async (jobId: string, res: Response) => {
    const result = await db.query(`SELECT j.id,j.organization_id,j.document_version_id,j.state,j.stage,j.attempts,
      j.max_attempts,j.error_code,j.created_at,j.updated_at FROM ingestion_jobs j JOIN organization_members m
      ON m.organization_id=j.organization_id WHERE j.id=$1 AND m.user_id=$2`, [jobId, user(res).id]);
    if (!result.rows.length) throw notFound();
    return result.rows[0];
  };
  router.get('/ingestion-jobs/:jobId', async (req, res) => res.json(await jobAccess(id(req, 'jobId'), res)));
  router.post('/ingestion-jobs/:jobId/retry', async (req, res) => {
    const job = await jobAccess(id(req, 'jobId'), res);
    if (job.state === 'cancelled') throw notFound();
    if (job.state !== 'failed') throw new AppError(409,'NOT_RETRYABLE','Only failed jobs can be retried');
    await reserveUsage(db,deps.config,user(res).id,'upload');
    const result = await db.transaction(async tx => {
      const doc = (await tx.query(`SELECT d.id FROM documents d JOIN document_versions v ON v.document_id=d.id
        AND v.organization_id=d.organization_id WHERE v.id=$1 AND d.organization_id=$2 AND d.deleted_at IS NULL FOR UPDATE OF d`,
      [job.document_version_id, job.organization_id])).rows[0];
      if (!doc) throw notFound();
      const updated = await tx.query(`UPDATE ingestion_jobs SET state='queued',stage='queued',attempts=0,error_code=NULL,
        available_at=now(),updated_at=now() WHERE id=$1 AND organization_id=$2 AND state='failed' RETURNING id,state`, [job.id, job.organization_id]);
      if (!updated.rows.length) throw new AppError(409, 'NOT_RETRYABLE', 'Only failed jobs can be retried');
      await tx.query(`UPDATE document_versions SET status='queued' WHERE id=$1 AND organization_id=$2`, [job.document_version_id, job.organization_id]);
      return updated.rows[0];
    });
    res.status(202).json(result);
  });
  return router;
}
