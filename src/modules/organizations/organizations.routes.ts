import { Router } from 'express';
import { z } from 'zod';
import type { Dependencies } from '../../common/dependencies.js';
import { AppError, notFound } from '../../common/errors.js';
import { email, objectName, id } from '../../common/validation.js';
import { user } from '../auth/auth.middleware.js';
import { createAccess } from '../../common/access.js';

export function createOrganizationsRouter(deps: Dependencies) {
  const router = Router();
  const { db } = deps;
  const { requireOrg } = createAccess(db);
  router.post('/organizations', async (req, res) => {
    const body = objectName.parse(req.body);
    const org = await db.transaction(async tx => {
      const row = (await tx.query('INSERT INTO organizations(name) VALUES($1) RETURNING *', [body.name])).rows[0];
      await tx.query(`INSERT INTO organization_members(organization_id,user_id,role) VALUES($1,$2,'owner')`, [row.id, user(res).id]);
      return row;
    });
    res.status(201).json(org);
  });
  router.get('/organizations', async (_req, res) => res.json((await db.query(`SELECT o.*,m.role FROM organizations o
    JOIN organization_members m ON m.organization_id=o.id WHERE m.user_id=$1 ORDER BY o.created_at DESC LIMIT 100`, [user(res).id])).rows));
  router.get('/organizations/:orgId/members', async (req, res) => {
    const org = await requireOrg(id(req, 'orgId'), res);
    res.json((await db.query(`SELECT u.id,u.email,u.display_name,m.role FROM organization_members m JOIN users u ON u.id=m.user_id
      WHERE m.organization_id=$1 ORDER BY u.email LIMIT 100`, [org.id])).rows);
  });
  router.post('/organizations/:orgId/members', async (req, res) => {
    const org = await requireOrg(id(req, 'orgId'), res, true);
    const body = z.object({ email }).strict().parse(req.body);
    const member = (await db.query('SELECT id FROM users WHERE email=$1', [body.email])).rows[0];
    if (!member) throw new AppError(404, 'USER_NOT_FOUND', 'The user must register before being added');
    await db.query(`INSERT INTO organization_members(organization_id,user_id,role) VALUES($1,$2,'member')`, [org.id, member.id]);
    res.status(201).json({ userId: member.id, role: 'member' });
  });
  router.delete('/organizations/:orgId/members/:userId', async (req, res) => {
    const org = await requireOrg(id(req, 'orgId'), res, true);
    const memberId = id(req, 'userId');
    if (memberId === user(res).id) throw new AppError(409, 'OWNER_REMOVAL', 'The owner cannot remove themselves');
    const result = await db.query(`DELETE FROM organization_members WHERE organization_id=$1 AND user_id=$2 AND role='member' RETURNING user_id`, [org.id, memberId]);
    if (!result.rows.length) throw notFound();
    res.status(204).end();
  });
  router.get('/organizations/:orgId/usage', async (req, res) => {
    const org = await requireOrg(id(req, 'orgId'), res);
    const result = await db.query(`SELECT count(*)::int AS responses,COALESCE(sum((metadata->>'latencyMs')::numeric),0) AS total_latency_ms,
      count(*) FILTER(WHERE metadata->>'abstained'='true')::int AS abstentions,
      COALESCE(sum((metadata->>'inputTokens')::numeric),0) AS reported_input_tokens,
      COALESCE(sum((metadata->>'outputTokens')::numeric),0) AS reported_output_tokens
      FROM messages WHERE organization_id=$1 AND role='assistant'`, [org.id]);
    res.json({ ...result.rows[0], tokenUsageMayBeUnavailable: true });
  });
  return router;
}
