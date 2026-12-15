import { knowledgeBaseProjection } from '../modules/chatbots/chatbots.service.js';
import type { Response } from 'express';
import type { Database } from '../database/database.js';
import { AppError, notFound } from './errors.js';
import { user } from '../modules/auth/auth.middleware.js';

/** Every lookup enforces membership before exposing tenant-owned resources. */
export function createAccess(db: Database) {
  async function requireOrg(orgId: string, res: Response, owner = false) {
    const result = await db.query(`SELECT o.*,m.role FROM organizations o JOIN organization_members m
      ON m.organization_id=o.id WHERE o.id=$1 AND m.user_id=$2`, [orgId, user(res).id]);
    if (!result.rows.length) throw notFound();
    if (owner && result.rows[0].role !== 'owner') throw new AppError(403, 'OWNER_REQUIRED', 'Organization owner access required');
    return result.rows[0];
  }
  async function company(companyId: string, res: Response, includeArchived = false) {
    const result = await db.query(`SELECT c.* FROM companies c JOIN organization_members m ON m.organization_id=c.organization_id
      WHERE c.id=$1 AND m.user_id=$2 ${includeArchived ? '' : 'AND c.archived_at IS NULL'}`, [companyId, user(res).id]);
    if (!result.rows.length) throw notFound();
    return result.rows[0];
  }
  async function kb(kbId: string, res: Response) {
    const result = await db.query(`SELECT kb.* FROM knowledge_bases kb JOIN companies c ON c.id=kb.company_id
      AND c.organization_id=kb.organization_id JOIN organization_members m ON m.organization_id=kb.organization_id
      WHERE kb.id=$1 AND m.user_id=$2 AND c.archived_at IS NULL`, [kbId, user(res).id]);
    if (!result.rows.length) throw notFound();
    return result.rows[0];
  }
  async function document(docId: string, res: Response) {
    const result = await db.query(`SELECT d.* FROM documents d JOIN knowledge_bases kb ON kb.id=d.knowledge_base_id
      AND kb.organization_id=d.organization_id JOIN companies c ON c.id=kb.company_id AND c.organization_id=kb.organization_id
      JOIN organization_members m ON m.organization_id=d.organization_id
      WHERE d.id=$1 AND m.user_id=$2 AND d.deleted_at IS NULL AND c.archived_at IS NULL`, [docId, user(res).id]);
    if (!result.rows.length) throw notFound();
    return result.rows[0];
  }
  async function bot(botId: string, res: Response) {
    const result = await db.query(`SELECT b.*,${knowledgeBaseProjection} FROM chatbots b JOIN companies c ON c.id=b.company_id
      AND c.organization_id=b.organization_id JOIN organization_members m ON m.organization_id=b.organization_id
      WHERE b.id=$1 AND m.user_id=$2 AND c.archived_at IS NULL AND b.status='active'`, [botId, user(res).id]);
    if (!result.rows.length) throw notFound();
    return result.rows[0];
  }
  async function conversation(conversationId: string, res: Response) {
    const result = await db.query(`SELECT cv.*,b.knowledge_base_id,b.company_id,b.instructions,${knowledgeBaseProjection} FROM conversations cv
      JOIN chatbots b ON b.id=cv.chatbot_id AND b.organization_id=cv.organization_id
      JOIN companies c ON c.id=b.company_id AND c.organization_id=b.organization_id
      JOIN organization_members m ON m.organization_id=cv.organization_id
      WHERE cv.id=$1 AND m.user_id=$2 AND c.archived_at IS NULL AND b.status='active'`, [conversationId, user(res).id]);
    if (!result.rows.length) throw notFound();
    return result.rows[0];
  }
  return { requireOrg, company, kb, document, bot, conversation };
}
