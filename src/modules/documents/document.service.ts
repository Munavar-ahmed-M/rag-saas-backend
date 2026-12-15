import { takeCounter } from '../usage/usage.service.js';
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { PDFParse } from "pdf-parse";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import type { Database } from "../../database/database.js";
import type { Config } from "../../config/env.js";
import type { ModelProvider } from "../ai/model.provider.js";
import { validateVectors } from "../ai/model.provider.js";
import { AppError, notFound } from "../../common/errors.js";
import { digest } from "../auth/auth.security.js";

export function filePath(config: Config, key: string) {
  if (!/^[a-f0-9-]{36}\.(txt|pdf)$/.test(key))
    throw new Error("Invalid internal storage key");
  return path.join(config.DATA_DIR, "uploads", key);
}

export function validateUpload(file: Express.Multer.File | undefined) {
  if (!file)
    throw new AppError(400, "FILE_REQUIRED", "Upload a file in the file field");
  const extension = path.extname(file.originalname).toLowerCase();
  if (![".pdf", ".txt"].includes(extension))
    throw new AppError(
      415,
      "UNSUPPORTED_FILE",
      "Only PDF and TXT files are supported",
    );
  if (file.buffer.length === 0)
    throw new AppError(400, "EMPTY_FILE", "The file is empty");
  if (
    extension === ".pdf" &&
    file.buffer.subarray(0, 5).toString() !== "%PDF-"
  ) {
    throw new AppError(415, "INVALID_PDF", "File is not a valid PDF");
  }
  if (extension === ".txt" && file.buffer.includes(0))
    throw new AppError(
      415,
      "INVALID_TEXT",
      "TXT uploads must contain UTF-8 text",
    );
  if (extension === ".txt") {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(file.buffer);
    } catch {
      throw new AppError(
        415,
        "INVALID_TEXT",
        "TXT uploads must contain UTF-8 text",
      );
    }
  }
  return {
    file,
    extension,
    mime: extension === ".pdf" ? "application/pdf" : "text/plain",
  };
}

export async function uploadDocument(
  db: Database,
  config: Config,
  input: {
    orgId: string;
    kbId: string;
    title: string;
    file: Express.Multer.File;
    documentId?: string;
  },
) {
  const { extension, mime } = validateUpload(input.file);
  const key = `${randomUUID()}${extension}`;
  await mkdir(path.join(config.DATA_DIR, "uploads"), { recursive: true });
  await writeFile(filePath(config, key), input.file.buffer, { flag: "wx" });
  try {
    return await db.transaction(async (tx) => {
      let document;
      if (input.documentId) {
        const result = await tx.query(
          `SELECT * FROM documents WHERE id=$1 AND organization_id=$2
          AND deleted_at IS NULL FOR UPDATE`,
          [input.documentId, input.orgId],
        );
        document = result.rows[0];
        if (!document) throw notFound();
      } else {
        document = (
          await tx.query(
            `INSERT INTO documents(organization_id,knowledge_base_id,title)
          VALUES($1,$2,$3) RETURNING *`,
            [input.orgId, input.kbId, input.title],
          )
        ).rows[0];
      }
      const number = (
        await tx.query(
          `SELECT COALESCE(MAX(version_number),0)+1 AS number
        FROM document_versions WHERE document_id=$1`,
          [document.id],
        )
      ).rows[0].number;
      const version = (
        await tx.query(
          `INSERT INTO document_versions
        (organization_id,document_id,version_number,storage_key,checksum,mime_type,size_bytes,rag_configuration_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,1) RETURNING id,version_number,status`,
          [
            input.orgId,
            document.id,
            number,
            key,
            digest(input.file.buffer),
            mime,
            input.file.size,
          ],
        )
      ).rows[0];
      const job = (
        await tx.query(
          `INSERT INTO ingestion_jobs(organization_id,document_version_id)
        VALUES($1,$2) RETURNING id,state`,
          [input.orgId, version.id],
        )
      ).rows[0];
      return { document, version, job };
    });
  } catch (error) {
    await rm(filePath(config, key), { force: true });
    throw error;
  }
}

export async function extractPages(
  buffer: Buffer,
  mime: string,
  maxChars: number,
) {
  let pages: { page: number | null; text: string }[];
  if (mime === "text/plain")
    pages = [
      {
        page: null,
        text: new TextDecoder("utf-8", { fatal: true }).decode(buffer),
      },
    ];
  else {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      pages = result.pages.map((p) => ({ page: p.num, text: p.text }));
    } finally {
      await parser.destroy();
    }
  }
  const total = pages.reduce((sum, page) => sum + page.text.length, 0);
  if (total > maxChars)
    throw new AppError(
      422,
      "DOCUMENT_TOO_LARGE",
      "Extracted document exceeds the text limit",
    );
  if (!pages.some((p) => p.text.trim()))
    throw new AppError(
      422,
      "NO_EXTRACTABLE_TEXT",
      "No text found; scanned PDFs need OCR, which is outside this MVP",
    );
  return pages;
}

export async function runNextJob(
  db: Database,
  config: Config,
  model: ModelProvider,
): Promise<boolean> {
  const token = randomUUID();
  const job = await db.transaction(async (tx) => {
    // A final-attempt crash must become a visible failure instead of hanging forever.
    const expired =
      await tx.query(`UPDATE ingestion_jobs SET state='failed',error_code='LEASE_EXPIRED',
      lease_token=NULL,lease_expires_at=NULL,updated_at=now()
      WHERE state='processing' AND lease_expires_at<now() AND attempts>=max_attempts RETURNING document_version_id`);
    for (const row of expired.rows)
      await tx.query(
        `UPDATE document_versions SET status='failed' WHERE id=$1 AND status<>'deleted'`,
        [row.document_version_id],
      );
    return (
      await tx.query(
        `UPDATE ingestion_jobs SET state='processing',stage='extracting',attempts=attempts+1,
      lease_token=$1,lease_expires_at=now()+interval '10 minutes',updated_at=now(),error_code=NULL
      WHERE id=(SELECT id FROM ingestion_jobs WHERE attempts<max_attempts AND
        ((state='queued' AND available_at<=now()) OR (state='processing' AND lease_expires_at<now()))
        ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
        [token],
      )
    ).rows[0];
  });
  if (!job) return false;
  const heartbeat = async (stage: string) => {
    const result = await db.query(
      `UPDATE ingestion_jobs SET stage=$1,lease_expires_at=now()+interval '10 minutes',
      updated_at=now() WHERE id=$2 AND lease_token=$3 AND state='processing' RETURNING id`,
      [stage, job.id, token],
    );
    if (!result.rows.length)
      throw new AppError(
        409,
        "LEASE_LOST",
        "Ingestion job was cancelled or reclaimed",
      );
  };
  try {
    const version = (
      await db.query(
        `SELECT v.*,d.deleted_at FROM document_versions v JOIN documents d
      ON d.id=v.document_id AND d.organization_id=v.organization_id WHERE v.id=$1 AND v.organization_id=$2`,
        [job.document_version_id, job.organization_id],
      )
    ).rows[0];
    if (!version || version.deleted_at)
      throw new AppError(409, "DOCUMENT_DELETED", "Document was deleted");
    await db.query(
      `UPDATE document_versions SET status='processing' WHERE id=$1 AND status<>'deleted'`,
      [version.id],
    );
    const pages = await extractPages(
      await readFile(filePath(config, version.storage_key)),
      version.mime_type,
      config.MAX_EXTRACTED_CHARS,
    );
    await heartbeat("chunking");
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: config.CHUNK_SIZE,
      chunkOverlap: config.CHUNK_OVERLAP,
    });
    const chunks: { page: number | null; content: string }[] = [];
    for (const page of pages) {
      for (const content of await splitter.splitText(
        page.text.replace(/\u0000/g, ""),
      )) {
        if (content.trim()) chunks.push({ page: page.page, content });
      }
    }
    if (!chunks.length)
      throw new AppError(422, "NO_EXTRACTABLE_TEXT", "No usable chunks found");
    if (chunks.length > config.MAX_EMBEDDING_CHUNKS_PER_DOCUMENT) throw new AppError(422,'DOCUMENT_CHUNK_LIMIT','Document exceeds the configured embedding chunk limit');
    const embeddings: number[][] = [];
    for (let index = 0; index < chunks.length; index += 16) {
      await heartbeat("embedding");
      const batch = chunks.slice(index, index + 16);
      await takeCounter(db,'global:embedding-vectors','day',config.GLOBAL_EMBEDDING_VECTORS_DAILY_LIMIT,batch.length);
      const vectors = await model.embed(batch.map((c) => c.content));
      validateVectors(vectors, batch.length, config.EMBEDDING_DIMENSIONS);
      embeddings.push(...vectors);
    }
    await heartbeat("publishing");
    await db.transaction(async (tx) => {
      // Take the document lock before the job lock, matching deletion lock order.
      const doc = (
        await tx.query(
          `SELECT d.*,v.version_number AS active_number FROM documents d
        LEFT JOIN document_versions v ON v.id=d.active_version_id
        WHERE d.id=$1 AND d.organization_id=$2 FOR UPDATE OF d`,
          [version.document_id, job.organization_id],
        )
      ).rows[0];
      const current = (
        await tx.query(
          `SELECT id FROM ingestion_jobs WHERE id=$1 AND lease_token=$2
        AND state='processing' FOR UPDATE`,
          [job.id, token],
        )
      ).rows[0];
      if (!current || !doc || doc.deleted_at)
        throw new AppError(
          409,
          "LEASE_LOST",
          "Document was deleted or job reclaimed",
        );
      await tx.query(
        "DELETE FROM document_chunks WHERE document_version_id=$1 AND organization_id=$2",
        [version.id, job.organization_id],
      );
      for (let index = 0; index < chunks.length; index++) {
        const chunk = (
          await tx.query(
            `INSERT INTO document_chunks
          (organization_id,document_version_id,ordinal,content,page) VALUES($1,$2,$3,$4,$5) RETURNING id`,
            [
              job.organization_id,
              version.id,
              index,
              chunks[index].content,
              chunks[index].page,
            ],
          )
        ).rows[0];
        await tx.query(
          `INSERT INTO chunk_embeddings(chunk_id,organization_id,embedding) VALUES($1,$2,$3::vector)`,
          [chunk.id, job.organization_id, JSON.stringify(embeddings[index])],
        );
      }
      await tx.query(
        `UPDATE document_versions SET status='ready' WHERE id=$1`,
        [version.id],
      );
      if (
        !doc.active_number ||
        Number(doc.active_number) < Number(version.version_number)
      ) {
        await tx.query(
          `UPDATE documents SET active_version_id=$1 WHERE id=$2 AND organization_id=$3`,
          [version.id, doc.id, job.organization_id],
        );
      }
      await tx.query(
        `UPDATE ingestion_jobs SET state='succeeded',stage='complete',lease_token=NULL,
        lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2`,
        [job.id, token],
      );
    });
  } catch (error) {
    const code = error instanceof AppError ? error.code : "PROCESSING_FAILED";
    const retryable = error instanceof AppError && error.status === 503;
    await db.transaction(async (tx) => {
      const result = await tx.query(
        `UPDATE ingestion_jobs SET state=$1,stage='failed',error_code=$2,
        lease_token=NULL,lease_expires_at=NULL,available_at=now()+interval '15 seconds',updated_at=now()
        WHERE id=$3 AND lease_token=$4 AND state='processing' RETURNING document_version_id`,
        [
          retryable && job.attempts < job.max_attempts ? "queued" : "failed",
          code,
          job.id,
          token,
        ],
      );
      if (result.rows.length)
        await tx.query(
          `UPDATE document_versions SET status=$1 WHERE id=$2 AND status<>'deleted'`,
          [
            retryable && job.attempts < job.max_attempts ? "queued" : "failed",
            job.document_version_id,
          ],
        );
    });
  }
  return true;
}

export async function cleanupDeletedFiles(db: Database, config: Config) {
  const versions = await db.query(
    `SELECT id,storage_key FROM document_versions WHERE status='deleted' AND storage_key<>'' LIMIT 20`,
  );
  for (const version of versions.rows) {
    await rm(filePath(config, version.storage_key), { force: true });
    await db.query(
      `UPDATE document_versions SET storage_key='' WHERE id=$1 AND status='deleted'`,
      [version.id],
    );
  }
}
