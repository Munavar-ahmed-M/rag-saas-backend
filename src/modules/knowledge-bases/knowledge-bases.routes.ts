import { Router } from 'express';
import type { Dependencies } from '../../common/dependencies.js';
import { objectName, id } from '../../common/validation.js';
import { createAccess } from '../../common/access.js';

export function createKnowledgeBasesRouter(deps: Dependencies) {
  const router = Router();
  const { db } = deps;
  const { company, kb } = createAccess(db);
  router.get('/companies/:companyId/knowledge-bases', async (req, res) => {
    const co = await company(id(req, 'companyId'), res);
    res.json((await db.query(`SELECT * FROM knowledge_bases WHERE company_id=$1 AND organization_id=$2 ORDER BY created_at DESC LIMIT 100`, [co.id, co.organization_id])).rows);
  });
  router.post('/companies/:companyId/knowledge-bases', async (req, res) => {
    const co = await company(id(req, 'companyId'), res);
    const body = objectName.parse(req.body);
    res.status(201).json((await db.query(`INSERT INTO knowledge_bases(organization_id,company_id,name) VALUES($1,$2,$3) RETURNING *`, [co.organization_id, co.id, body.name])).rows[0]);
  });
  router.patch('/knowledge-bases/:kbId', async (req, res) => {
    const knowledge = await kb(id(req, 'kbId'), res);
    const body = objectName.parse(req.body);
    res.json((await db.query(`UPDATE knowledge_bases SET name=$1 WHERE id=$2 AND organization_id=$3 RETURNING *`, [body.name, knowledge.id, knowledge.organization_id])).rows[0]);
  });
  return router;
}
