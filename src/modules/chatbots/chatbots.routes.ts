import { Router } from 'express';
import type { Dependencies } from '../../common/dependencies.js';
import { id } from '../../common/validation.js';
import { notFound } from '../../common/errors.js';
import { createAccess } from '../../common/access.js';
import { createChatbotSchema, updateChatbotSchema, selectedKnowledgeBases } from './chatbots.schemas.js';
import { knowledgeBaseProjection, validateKnowledgeBases, replaceKnowledgeBases, readChatbot } from './chatbots.service.js';

export function createChatbotsRouter({ db }: Dependencies) {
  const router = Router();
  const { company, bot } = createAccess(db);
  router.get('/companies/:companyId/chatbots', async (req, res) => {
    const co = await company(id(req, 'companyId'), res);
    res.json((await db.query(`SELECT b.*,${knowledgeBaseProjection} FROM chatbots b
      WHERE b.company_id=$1 AND b.organization_id=$2 ORDER BY b.created_at DESC LIMIT 100`, [co.id, co.organization_id])).rows);
  });
  router.post('/companies/:companyId/chatbots', async (req, res) => {
    const co = await company(id(req, 'companyId'), res);
    const body = createChatbotSchema.parse(req.body);
    const ids = selectedKnowledgeBases(body)!;
    const created = await db.transaction(async tx => {
      await validateKnowledgeBases(tx, ids, co.organization_id, co.id);
      const chatbot = (await tx.query(`INSERT INTO chatbots(organization_id,company_id,knowledge_base_id,name,instructions)
        VALUES($1,$2,$3,$4,$5) RETURNING *`, [co.organization_id, co.id, ids[0], body.name, body.instructions])).rows[0];
      await replaceKnowledgeBases(tx, { id: chatbot.id, organization_id: co.organization_id, company_id: co.id }, ids);
      return readChatbot(tx, chatbot.id, co.organization_id);
    });
    res.status(201).json(created);
  });
  router.patch('/chatbots/:chatbotId', async (req, res) => {
    const accessible = await bot(id(req, 'chatbotId'), res);
    const body = updateChatbotSchema.parse(req.body);
    const ids = selectedKnowledgeBases(body);
    const updated = await db.transaction(async tx => {
      const locked = (await tx.query(`SELECT * FROM chatbots WHERE id=$1 AND organization_id=$2 AND status='active' FOR UPDATE`,
        [accessible.id, accessible.organization_id])).rows[0];
      if (!locked) throw notFound();
      if (ids) await validateKnowledgeBases(tx, ids, locked.organization_id, locked.company_id);
      await tx.query(`UPDATE chatbots SET name=COALESCE($1,name),instructions=COALESCE($2,instructions),
        status=COALESCE($3,status),knowledge_base_id=COALESCE($4::uuid,knowledge_base_id)
        WHERE id=$5 AND organization_id=$6`, [body.name, body.instructions, body.status, ids?.[0], locked.id, locked.organization_id]);
      if (ids) await replaceKnowledgeBases(tx, { id: locked.id, organization_id: locked.organization_id, company_id: locked.company_id }, ids);
      return readChatbot(tx, locked.id, locked.organization_id);
    });
    res.json(updated);
  });
  return router;
}

