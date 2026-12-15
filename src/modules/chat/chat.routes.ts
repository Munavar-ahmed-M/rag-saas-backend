import { reserveUsage } from '../usage/usage.service.js';
import { Router } from 'express';
import { z } from 'zod';
import type { Dependencies } from '../../common/dependencies.js';
import { id } from '../../common/validation.js';
import { user } from '../auth/auth.middleware.js';
import { createAccess } from '../../common/access.js';
import { chat } from './chat.service.js';

export function createChatRouter(deps: Dependencies) {
  const router = Router();
  const { db, config, model } = deps;
  const { bot, conversation } = createAccess(db);
  router.post('/chatbots/:chatbotId/conversations', async (req, res) => {
    const chatbot = await bot(id(req, 'chatbotId'), res);
    res.status(201).json((await db.query(`INSERT INTO conversations(organization_id,chatbot_id,created_by) VALUES($1,$2,$3) RETURNING id,organization_id,chatbot_id,title,created_at`,
      [chatbot.organization_id, chatbot.id, user(res).id])).rows[0]);
  });
  router.get('/chatbots/:chatbotId/conversations', async (req, res) => {
    const chatbot = await bot(id(req, 'chatbotId'), res);
    res.json((await db.query(`SELECT id,chatbot_id,title,created_by,created_at FROM conversations WHERE chatbot_id=$1 AND organization_id=$2 ORDER BY created_at DESC LIMIT 100`, [chatbot.id, chatbot.organization_id])).rows);
  });
  router.get('/conversations/:conversationId/messages', async (req, res) => {
    const cv = await conversation(id(req, 'conversationId'), res);
    const result = await db.query(`SELECT m.*,COALESCE((SELECT jsonb_agg(jsonb_build_object('source',ct.ordinal,'chunkId',ct.chunk_id,'sourceInfo',ct.source) ORDER BY ct.ordinal)
      FROM message_citations ct WHERE ct.message_id=m.id AND ct.organization_id=m.organization_id),'[]'::jsonb) AS citations
      FROM messages m WHERE m.conversation_id=$1 AND m.organization_id=$2
      ORDER BY m.created_at,m.role DESC,m.id LIMIT 100`, [cv.id, cv.organization_id]);
    res.json(result.rows);
  });
  router.post('/conversations/:conversationId/messages', async (req, res) => {
    const cv = await conversation(id(req, 'conversationId'), res);
    const body = z.object({ content: z.string().trim().min(1).max(500) }).strict().parse(req.body);
    const release = await reserveUsage(db,config,user(res).id,'chat');
    try { res.status(201).json(await chat(db, config, model, { orgId: cv.organization_id, conversationId: cv.id, question: body.content, chatbot: cv })); } finally { await release(); }
  });
  return router;
}
