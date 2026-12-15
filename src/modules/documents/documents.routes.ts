import { reserveUsage } from '../usage/usage.service.js';
import { user } from '../auth/auth.middleware.js';
import { Router } from "express";
import { z } from "zod";
import type { Dependencies } from "../../common/dependencies.js";
import { name, id } from "../../common/validation.js";
import { createAccess } from "../../common/access.js";
import multer from "multer";
import {
  uploadDocument,
  validateUpload,
  cleanupDeletedFiles,
} from "./document.service.js";

export function createDocumentsRouter(deps: Dependencies) {
  const router = Router();
  const { db, config, logger } = deps;
  const { kb, document } = createAccess(db);
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.MAX_UPLOAD_MB * 1024 * 1024,
      files: 1,
      fields: 2,
      fieldSize: 1024,
    },
  });
  router.get("/knowledge-bases/:kbId/documents", async (req, res) => {
    const knowledge = await kb(id(req, "kbId"), res);
    res.json(
      (
        await db.query(
          `SELECT d.*,v.version_number,v.status AS active_status,
        latest.id AS latest_version_id,latest.status AS latest_status,
        latest.version_number AS latest_version_number,latest.size_bytes AS latest_size_bytes,
        j.id AS latest_job_id,j.state AS latest_job_state,j.stage AS latest_stage,j.error_code AS latest_error_code
      FROM documents d
      LEFT JOIN document_versions v ON v.id=d.active_version_id AND v.organization_id=d.organization_id
      LEFT JOIN LATERAL (SELECT dv.id,dv.status,dv.version_number,dv.size_bytes FROM document_versions dv
        WHERE dv.document_id=d.id AND dv.organization_id=d.organization_id ORDER BY dv.version_number DESC LIMIT 1) latest ON true
      LEFT JOIN ingestion_jobs j ON j.document_version_id=latest.id AND j.organization_id=d.organization_id
      WHERE d.knowledge_base_id=$1 AND d.organization_id=$2
      AND d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 100`,
          [knowledge.id, knowledge.organization_id],
        )
      ).rows,
    );
  });
  router.post(
    "/knowledge-bases/:kbId/documents",
    async (req, res, next) => {
      res.locals.kb = await kb(id(req, "kbId"), res);
      next();
    },
    upload.single("file"),
    async (req, res) => {
      const knowledge = res.locals.kb;
      const body = z
        .object({ title: name.optional() })
        .strict()
        .parse(req.body);
      const { file } = validateUpload(req.file);
      const title = body.title ?? name.parse(file.originalname);
      await reserveUsage(db,config,user(res).id,'upload');
      res
        .status(202)
        .json(
          await uploadDocument(db, config, {
            orgId: knowledge.organization_id,
            kbId: knowledge.id,
            title,
            file,
          }),
        );
    },
  );
  router.get("/documents/:documentId", async (req, res) => {
    const doc = await document(id(req, "documentId"), res);
    const versions = await db.query(
      `SELECT v.id,v.version_number,v.status,v.mime_type,v.size_bytes,v.created_at,
      j.id AS job_id,j.state AS job_state,j.stage,j.error_code FROM document_versions v JOIN ingestion_jobs j ON j.document_version_id=v.id
      WHERE v.document_id=$1 AND v.organization_id=$2 ORDER BY v.version_number DESC LIMIT 100`,
      [doc.id, doc.organization_id],
    );
    res.json({ ...doc, versions: versions.rows });
  });
  router.post(
    "/documents/:documentId/versions",
    async (req, res, next) => {
      res.locals.document = await document(id(req, "documentId"), res);
      next();
    },
    upload.single("file"),
    async (req, res) => {
      z.object({}).strict().parse(req.body);
      const doc = res.locals.document;
      const { file } = validateUpload(req.file);
      await reserveUsage(db,config,user(res).id,'upload');
      res
        .status(202)
        .json(
          await uploadDocument(db, config, {
            orgId: doc.organization_id,
            kbId: doc.knowledge_base_id,
            title: doc.title,
            documentId: doc.id,
            file,
          }),
        );
    },
  );
  router.delete("/documents/:documentId", async (req, res) => {
    const doc = await document(id(req, "documentId"), res);
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE documents SET deleted_at=now(),active_version_id=NULL WHERE id=$1 AND organization_id=$2`,
        [doc.id, doc.organization_id],
      );
      await tx.query(
        `UPDATE ingestion_jobs SET state='cancelled',lease_token=NULL,lease_expires_at=NULL,updated_at=now()
        WHERE document_version_id IN (SELECT id FROM document_versions WHERE document_id=$1 AND organization_id=$2)`,
        [doc.id, doc.organization_id],
      );
      await tx.query(
        `DELETE FROM document_chunks WHERE organization_id=$2 AND document_version_id IN
        (SELECT id FROM document_versions WHERE document_id=$1 AND organization_id=$2)`,
        [doc.id, doc.organization_id],
      );
      await tx.query(
        `UPDATE document_versions SET status='deleted' WHERE document_id=$1 AND organization_id=$2`,
        [doc.id, doc.organization_id],
      );
    });
    try {
      await cleanupDeletedFiles(db, config);
    } catch {
      logger.warn({ documentId: doc.id }, "File cleanup deferred to worker");
    }
    res.status(204).end();
  });
  return router;
}
