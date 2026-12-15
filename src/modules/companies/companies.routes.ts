import { Router } from 'express';
import { z } from 'zod';
import type { Dependencies } from '../../common/dependencies.js';
import { name, id } from '../../common/validation.js';
import { createAccess } from '../../common/access.js';

export function createCompaniesRouter(deps: Dependencies) {
  const router = Router();
  const { db } = deps;
  const { requireOrg, company } = createAccess(db);
  router.get('/organizations/:orgId/companies', async (req, res) => {
    const org = await requireOrg(id(req, 'orgId'), res);
    res.json((await db.query('SELECT * FROM companies WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100', [org.id])).rows);
  });
  router.post('/organizations/:orgId/companies', async (req, res) => {
    const org = await requireOrg(id(req, 'orgId'), res);
    const body = z.object({ name, description: z.string().max(2000).default('') }).strict().parse(req.body);
    res.status(201).json((await db.query(`INSERT INTO companies(organization_id,name,description) VALUES($1,$2,$3) RETURNING *`, [org.id, body.name, body.description])).rows[0]);
  });
  router.patch('/companies/:companyId', async (req, res) => {
    const co = await company(id(req, 'companyId'), res, true);
    const body = z.object({ name: name.optional(), description: z.string().max(2000).optional(), archived: z.boolean().optional() }).strict().parse(req.body);
    res.json((await db.query(`UPDATE companies SET name=COALESCE($1,name),description=COALESCE($2,description),
      archived_at=CASE WHEN $3::boolean IS NULL THEN archived_at WHEN $3 THEN now() ELSE NULL END
      WHERE id=$4 AND organization_id=$5 RETURNING *`, [body.name, body.description, body.archived, co.id, co.organization_id])).rows[0]);
  });
  return router;
}
