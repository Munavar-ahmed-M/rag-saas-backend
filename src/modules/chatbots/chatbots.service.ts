import type { Sql } from '../../database/database.js';
import { AppError, notFound } from '../../common/errors.js';

/** The legacy singular column mirrors the first selection; retrieval uses only links. */
export const knowledgeBaseProjection = `ARRAY(SELECT link.knowledge_base_id FROM chatbot_knowledge_bases link
  WHERE link.chatbot_id=b.id AND link.organization_id=b.organization_id
  ORDER BY link.position,link.knowledge_base_id) AS knowledge_base_ids`;

export async function validateKnowledgeBases(tx: Sql, ids: string[], orgId: string, companyId: string) {
  const result = await tx.query(`SELECT id,company_id FROM knowledge_bases
    WHERE id=ANY($1::uuid[]) AND organization_id=$2`, [ids, orgId]);
  if (result.rows.length !== ids.length) throw notFound();
  if (result.rows.some(row => row.company_id !== companyId)) {
    throw new AppError(400, 'KNOWLEDGE_BASE_MISMATCH', 'Every knowledge base must belong to this chatbot’s company');
  }
}

export async function replaceKnowledgeBases(tx: Sql, input: { id: string; organization_id: string; company_id: string }, ids: string[]) {
  await tx.query('DELETE FROM chatbot_knowledge_bases WHERE chatbot_id=$1 AND organization_id=$2', [input.id, input.organization_id]);
  for (const [position, kbId] of ids.entries()) {
    await tx.query(`INSERT INTO chatbot_knowledge_bases(chatbot_id,organization_id,company_id,knowledge_base_id,position)
      VALUES($1,$2,$3,$4,$5)`, [input.id, input.organization_id, input.company_id, kbId, position]);
  }
}

export async function readChatbot(tx: Sql, id: string, orgId: string) {
  const result = await tx.query(`SELECT b.*,${knowledgeBaseProjection} FROM chatbots b WHERE b.id=$1 AND b.organization_id=$2`, [id, orgId]);
  if (!result.rows.length) throw notFound();
  return result.rows[0];
}
