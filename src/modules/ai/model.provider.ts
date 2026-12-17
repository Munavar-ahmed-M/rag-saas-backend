import { ChatOllama, OllamaEmbeddings } from '@langchain/ollama';
import { isAIMessage } from '@langchain/core/messages';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import { AppError } from '../../common/errors.js';

export interface ModelProvider {
  embed(texts: string[], purpose?: 'document' | 'query'): Promise<number[][]>;
  answer(system: string, question: string): Promise<{
    answer: string; citations: number[]; inputTokens?: number; outputTokens?: number;
  }>;
}
export const answerSchema = z.object({
  answer: z.string().min(1).max(12000), citations: z.array(z.number().int().positive()).max(12),
});

export function ollamaProvider(config: Config): ModelProvider {
  const embeddings = new OllamaEmbeddings({
    baseUrl: config.OLLAMA_BASE_URL, model: config.EMBEDDING_MODEL,
    truncate: false, maxRetries: 0,
    fetch: (url, init) => fetch(url, {
      ...init,
      signal: init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(config.MODEL_TIMEOUT_MS)])
        : AbortSignal.timeout(config.MODEL_TIMEOUT_MS),
    }),
  });
  const chat = new ChatOllama({
    baseUrl: config.OLLAMA_BASE_URL, model: config.CHAT_MODEL, temperature: 0,
    numCtx: 8192, numPredict: 1200, maxRetries: 0, think: false,
  });
  return {
    async embed(texts) {
      try {
        const vectors = await embeddings.embedDocuments(texts);
        validateVectors(vectors, texts.length, config.EMBEDDING_DIMENSIONS);
        return vectors;
      } catch {
        throw new AppError(503, 'EMBEDDING_UNAVAILABLE', 'Embedding failed. Check Ollama, the embedding model, and input length.');
      }
    },
    async answer(system, question) {
      try {
        const structured = chat.withStructuredOutput(answerSchema, { name: 'grounded_answer', includeRaw: true });
        const response = await structured.invoke([
          { role: 'system', content: system }, { role: 'user', content: question },
        ], { signal: AbortSignal.timeout(config.MODEL_TIMEOUT_MS) });
        const usage = isAIMessage(response.raw) ? response.raw.usage_metadata : undefined;
        return {
          ...answerSchema.parse(response.parsed),
          inputTokens: usage?.input_tokens,
          outputTokens: usage?.output_tokens,
        };
      } catch {
        throw new AppError(503, 'CHAT_MODEL_UNAVAILABLE', 'Answer generation failed. Check Ollama and the chat model.');
      }
    },
  };
}

export function validateVectors(vectors: number[][], count: number, dimensions: number) {
  if (vectors.length !== count || vectors.some(v => v.length !== dimensions || v.some(n => !Number.isFinite(n)) || v.every(n => n === 0))) {
    throw new AppError(503, 'INVALID_EMBEDDING', 'Embedding response has invalid dimensions or values');
  }
}
