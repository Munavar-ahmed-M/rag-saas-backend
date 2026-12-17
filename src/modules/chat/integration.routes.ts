import { Router } from 'express';
import { z } from 'zod';
import { createAccess } from '../../common/access.js';
import type { Dependencies } from '../../common/dependencies.js';
import { AppError } from '../../common/errors.js';
import { id } from '../../common/validation.js';
import { user } from '../auth/auth.middleware.js';
import { digest, sessionToken } from '../auth/auth.security.js';
import { knowledgeBaseProjection } from '../chatbots/chatbots.service.js';
import { reserveUsage } from '../usage/usage.service.js';
import { chat } from './chat.service.js';

const keyPath = '/chatbots/:chatbotId/integration-key';
const invalidKey = () => new AppError(401, 'INVALID_CHATBOT_KEY', 'A valid API key for this chatbot is required');

export function createIntegrationKeyRouter({ db }: Dependencies) {
  const router = Router();
  const { bot, requireOrg } = createAccess(db);

  router.put(keyPath, async (req, res) => {
    const chatbot = await bot(id(req, 'chatbotId'), res);
    await requireOrg(chatbot.organization_id, res, true);
    const apiKey = `gw_${sessionToken()}`;
    await db.query(`INSERT INTO chatbot_api_keys(chatbot_id,organization_id,issued_by,token_hash)
      VALUES($1,$2,$3,$4) ON CONFLICT(chatbot_id) DO UPDATE
      SET token_hash=EXCLUDED.token_hash,issued_by=EXCLUDED.issued_by`,
    [chatbot.id, chatbot.organization_id, user(res).id, digest(apiKey)]);
    res.set('Cache-Control', 'no-store').json({ apiKey });
  });

  router.delete(keyPath, async (req, res) => {
    const chatbot = await bot(id(req, 'chatbotId'), res);
    await requireOrg(chatbot.organization_id, res, true);
    await db.query('DELETE FROM chatbot_api_keys WHERE chatbot_id=$1 AND organization_id=$2',
      [chatbot.id, chatbot.organization_id]);
    res.status(204).end();
  });

  return router;
}

export function createIntegrationChatRouter({ db, config, model }: Dependencies) {
  const router = Router();

  router.post('/integrations/chatbots/:chatbotId/ask', async (req, res) => {
    const token = /^Bearer (gw_[A-Za-z0-9_-]{43})$/.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw invalidKey();
    const chatbotId = id(req, 'chatbotId');
    const bot = (await db.query(`SELECT b.id AS chatbot_id,b.organization_id,b.company_id,b.instructions,
        k.issued_by,${knowledgeBaseProjection}
      FROM chatbot_api_keys k JOIN chatbots b ON b.id=k.chatbot_id AND b.organization_id=k.organization_id
      JOIN companies c ON c.id=b.company_id AND c.organization_id=b.organization_id
      JOIN organization_members m ON m.organization_id=k.organization_id AND m.user_id=k.issued_by AND m.role='owner'
      WHERE k.chatbot_id=$1 AND k.token_hash=$2 AND b.status='active' AND c.archived_at IS NULL`,
    [chatbotId, digest(token)])).rows[0];
    if (!bot) throw invalidKey();

    const { question } = z.object({ question: z.string().trim().min(1).max(500) }).strict().parse(req.body);
    const release = await reserveUsage(db, config, bot.issued_by, 'chat');
    try {
      const conversation = (await db.query(`INSERT INTO conversations(organization_id,chatbot_id,created_by)
        VALUES($1,$2,$3) RETURNING id`, [bot.organization_id, bot.chatbot_id, bot.issued_by])).rows[0];
      const { assistantMessage } = await chat(db, config, model, {
        orgId: bot.organization_id, conversationId: conversation.id, question, chatbot: bot,
      });
      const citations = assistantMessage.citations.map(({ title, page, version, section }) => ({ title, page, version, section }));
      res.set('Cache-Control', 'no-store').json({
        answer: assistantMessage.content,
        citations,
        abstained: citations.length === 0,
      });
    } finally {
      await release();
    }
  });

  return router;
}
