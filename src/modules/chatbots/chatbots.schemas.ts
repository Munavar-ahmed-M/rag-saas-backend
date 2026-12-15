import { z } from 'zod';
import { uuid, name } from '../../common/validation.js';

const selectedUuid = uuid.transform(value => value.toLowerCase());
const knowledgeBaseIds = z.array(selectedUuid).min(1, 'Select at least one knowledge base').max(20, 'Select at most 20 knowledge bases')
  .refine(ids => new Set(ids).size === ids.length, 'Knowledge bases must not be repeated');
const selection = { knowledgeBaseIds: knowledgeBaseIds.optional(), knowledgeBaseId: selectedUuid.optional() };
const rejectAmbiguous = (value: { knowledgeBaseIds?: string[]; knowledgeBaseId?: string }, ctx: z.RefinementCtx) => {
  if (value.knowledgeBaseIds !== undefined && value.knowledgeBaseId !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'Use knowledgeBaseIds or the deprecated knowledgeBaseId, not both', path: ['knowledgeBaseIds'] });
  }
};
export const createChatbotSchema = z.object({ name, instructions: z.string().max(2000).default(''), ...selection }).strict()
  .superRefine((value, ctx) => {
    rejectAmbiguous(value, ctx);
    if (value.knowledgeBaseIds === undefined && value.knowledgeBaseId === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Select at least one knowledge base', path: ['knowledgeBaseIds'] });
    }
  });
export const updateChatbotSchema = z.object({
  name: name.optional(), instructions: z.string().max(2000).optional(), status: z.enum(['active', 'archived']).optional(), ...selection,
}).strict().superRefine(rejectAmbiguous);
export const selectedKnowledgeBases = (body: { knowledgeBaseIds?: string[]; knowledgeBaseId?: string }) =>
  body.knowledgeBaseIds ?? (body.knowledgeBaseId ? [body.knowledgeBaseId] : undefined);
